// Local pass-through proxy for Grok's model endpoint (step 0, provider switch).
// Grok is pointed at it with `grok agent --cli-chat-proxy-base-url http://127.0.0.1:<port>/v1`.
// It forwards every request to UPSTREAM unchanged (headers stay in memory, only
// accept-encoding is dropped so the answer comes back readable) and writes ONLY
// method, path, status and the request/response BODIES to LOG_DIR.
// Headers and credentials are never written anywhere.
//
//   node body-proxy.mjs <port> <logDir> [upstream=https://cli-chat-proxy.grok.com]
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const port = Number(process.argv[2] ?? 18765);
const logDir = process.argv[3] ?? "/tmp/provider-switch-step0/grok/proxy-log";
const upstream = new URL(process.argv[4] ?? "https://cli-chat-proxy.grok.com");
mkdirSync(logDir, { recursive: true });
let seq = 0;

function decode(buffer, encoding) {
  if (!encoding || buffer.length === 0) return buffer;
  if (encoding === "gzip") return zlib.gunzipSync(buffer);
  if (encoding === "br") return zlib.brotliDecompressSync(buffer);
  if (encoding === "deflate") return zlib.inflateSync(buffer);
  if (encoding === "zstd" && zlib.zstdDecompressSync) return zlib.zstdDecompressSync(buffer);
  return buffer;
}

function parsed(buffer) {
  const text = buffer.toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const server = http.createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const id = String(++seq).padStart(3, "0");
    const raw = Buffer.concat(chunks);
    const headers = { ...request.headers };
    delete headers.host;
    delete headers["accept-encoding"];
    const target = new URL(request.url, upstream);
    const started = Date.now();
    const outgoing = https.request(target, { method: request.method, headers: { ...headers, host: target.host } }, (answer) => {
      const responseHeaders = { ...answer.headers };
      response.writeHead(answer.statusCode ?? 502, responseHeaders);
      const answerChunks = [];
      answer.on("data", (chunk) => {
        answerChunks.push(chunk);
        response.write(chunk);
      });
      answer.on("end", () => {
        response.end();
        let body;
        try {
          body = decode(Buffer.concat(answerChunks), answer.headers["content-encoding"]).toString("utf8");
        } catch (error) {
          body = `<undecodable: ${error.message}>`;
        }
        let requestBody;
        try {
          requestBody = parsed(decode(raw, request.headers["content-encoding"]));
        } catch (error) {
          requestBody = `<undecodable: ${error.message}>`;
        }
        writeFileSync(path.join(logDir, `${id}.json`), JSON.stringify({
          seq: Number(id),
          method: request.method,
          path: target.pathname + target.search,
          status: answer.statusCode,
          ms: Date.now() - started,
          requestBody,
          responseBody: body
        }, null, 1));
      });
    });
    outgoing.on("error", (error) => {
      writeFileSync(path.join(logDir, `${id}.error.json`), JSON.stringify({ seq: Number(id), path: target.pathname, error: error.message }));
      response.writeHead(502);
      response.end();
    });
    outgoing.end(raw);
  });
});

server.listen(port, "127.0.0.1", () => process.stdout.write(`proxy on ${port} -> ${upstream.origin}, bodies to ${logDir}\n`));
