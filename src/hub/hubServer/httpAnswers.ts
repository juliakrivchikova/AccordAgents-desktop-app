import type { IncomingMessage, ServerResponse } from "node:http";
import { promisify } from "node:util";
import { brotliCompress, constants, gunzip, gzip } from "node:zlib";
import type { LiveSocket } from "./types";

/** A request the hub refuses, with the status it answers. */
export class HubRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function sendJson(socket: LiveSocket, value: unknown): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(value));
}

export function cors(response: ServerResponse): void {
  // Requests are authorized by their signature, never by cookies: any origin
  // may ask, as the phone's app does from its own site.
  response.setHeader("access-control-allow-origin", "*");
  response.setHeader("access-control-allow-methods", "GET, POST, PUT, OPTIONS");
  response.setHeader("access-control-allow-headers", "authorization, content-type");
  response.setHeader("access-control-max-age", "600");
}

export function json(response: ServerResponse, status: number, value: unknown): void {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, { "content-type": "application/json", "content-length": body.length, "cache-control": "no-store" });
  response.end(body);
}

/** An answer shorter than this goes as it is: packed it would hardly arrive sooner. */
const PACKED_FROM_BYTES = 8 * 1024;

/** The same, packed for a device that says it reads that (fetch does): a far server's long answer takes a round trip
 *  for each few tens of kilobytes, and a paper whole is a few hundred. */
export async function packedJson(request: IncomingMessage, response: ServerResponse, status: number, value: unknown): Promise<void> {
  const body = Buffer.from(JSON.stringify(value));
  const read = String(request.headers["accept-encoding"] ?? "").split(/[\s,;]+/);
  const encoding = body.length < PACKED_FROM_BYTES ? undefined : ["br", "gzip"].find((name) => read.includes(name));
  const packed = encoding === "br" ? await promisify(brotliCompress)(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
    : encoding === "gzip" ? await promisify(gzip)(body) : body;
  response.writeHead(status, { "content-type": "application/json", "content-length": packed.length, "cache-control": "no-store", vary: "accept-encoding",
    ...(encoding ? { "content-encoding": encoding } : {}) });
  response.end(packed);
}

/** A request's body as its device wrote it, before it was packed for the way. */
export async function unpackedBody(request: IncomingMessage, body: Buffer, limit: number): Promise<Buffer> {
  if (request.headers["content-encoding"] !== "gzip") return body;
  return promisify(gunzip)(body, { maxOutputLength: limit }).catch(() => { throw new HubRequestError(400, "The request body could not be unpacked."); });
}

export function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HubRequestError(413, "The request is too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

export function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new HubRequestError(400, "The request body is not JSON.");
  }
}
