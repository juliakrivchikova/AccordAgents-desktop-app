// Local pass-through proxy for `agy acp --cloud_code_endpoint=http://127.0.0.1:<PORT>` (agy's own sign-in
// route). Forwards every request unchanged (headers included, in memory only) to the real endpoint and
// records ONLY: method, path, request body (JSON when it parses; a gzip body is inflated for the record)
// and, for generate calls, the response body text. No header, token or cookie is ever written.
//
// Env: PORT (default 8795), UPSTREAM (default https://daily-cloudcode-pa.googleapis.com), LOG (jsonl path).
import { createServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { appendFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const port = Number(process.env.PORT ?? 8795);
const upstream = new URL(process.env.UPSTREAM ?? "https://daily-cloudcode-pa.googleapis.com");
const logPath = process.env.LOG ?? "/tmp/provider-switch-step0/antigravity/ccpa-requests.jsonl";
let sequence = 0;

function bodyRecord(buffer, encoding) {
  let raw = buffer;
  try { if (/gzip/i.test(encoding ?? "")) raw = gunzipSync(buffer); } catch { return { undecoded: buffer.length }; }
  const text = raw.toString("utf8");
  try { return text ? JSON.parse(text) : null; } catch { return { text: text.slice(0, 200000) }; }
}

createServer((incoming, outgoing) => {
  const chunks = [];
  incoming.on("data", (chunk) => chunks.push(chunk));
  incoming.on("end", () => {
    const seq = ++sequence;
    const body = Buffer.concat(chunks);
    const path = incoming.url ?? "/";
    const isGenerate = /:(stream)?[gG]enerateContent|generateChat|:countTokens/.test(path);
    const headers = { ...incoming.headers, host: upstream.host };
    delete headers["accept-encoding"];
    const record = { seq, at: new Date().toISOString(), method: incoming.method, path, bodyBytes: body.length };
    if (isGenerate || process.env.LOG_ALL === "1") record.body = bodyRecord(body, incoming.headers["content-encoding"]);
    const forward = httpsRequest({ protocol: upstream.protocol, hostname: upstream.hostname, port: upstream.port || 443, method: incoming.method, path, headers }, (response) => {
      outgoing.writeHead(response.statusCode ?? 502, response.headers);
      const responseChunks = [];
      response.on("data", (chunk) => { outgoing.write(chunk); if (isGenerate) responseChunks.push(chunk); });
      response.on("end", () => {
        outgoing.end();
        record.status = response.statusCode;
        if (isGenerate) record.response = Buffer.concat(responseChunks).toString("utf8").slice(0, 400000);
        appendFileSync(logPath, `${JSON.stringify(record)}\n`);
      });
    });
    forward.on("error", (error) => {
      record.error = String(error.message);
      appendFileSync(logPath, `${JSON.stringify(record)}\n`);
      if (!outgoing.headersSent) outgoing.writeHead(502);
      outgoing.end();
    });
    forward.end(body);
  });
}).listen(port, "127.0.0.1", () => process.stdout.write(`cloud code proxy on 127.0.0.1:${port} -> ${upstream.origin}\n`));
