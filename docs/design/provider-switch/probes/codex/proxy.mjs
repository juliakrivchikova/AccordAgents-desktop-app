// Local capture proxy for the Codex Responses endpoint.
//
//   node proxy.mjs --out DIR [--mode forward|mock] [--mock-text TEXT]
//
// Codex is pointed here with `-c openai_base_url="http://127.0.0.1:PORT/backend-api/codex"`
// (a flag for the child process only). The proxy:
//   - refuses the WebSocket upgrade with 426, so Codex falls back to HTTPS POST
//     (codex-rs/core/src/client.rs: UPGRADE_REQUIRED -> try_switch_fallback_transport),
//     where every request carries the whole `input`;
//   - forward mode: passes every request to https://chatgpt.com unchanged (headers
//     included, in memory only) and streams the answer back;
//   - mock mode: answers POST .../responses itself with a one-message SSE stream and never
//     reaches the network for it (other paths, e.g. the model catalog, are still forwarded);
//   - writes ONLY request bodies of POST .../responses and .../responses/compact (zstd
//     decoded) and the matching response bodies into DIR. Headers are never written.
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) => {
  if (value.startsWith("--")) pairs.push([value.slice(2), all[index + 1]]);
  return pairs;
}, []));
const outDir = args.out;
const mode = args.mode ?? "forward";
const mockText = args["mock-text"] ?? "MOCK-REPLY";
if (!outDir) throw new Error("--out is required");
fs.mkdirSync(outDir, { recursive: true });
let counter = 0;

function capturedPath(index, kind) {
  return path.join(outDir, `${String(index).padStart(3, "0")}-${kind}`);
}

function decodeBody(buffer, encoding) {
  if (!buffer.length) return buffer;
  if (encoding === "zstd") return zlib.zstdDecompressSync(buffer);
  if (encoding === "gzip") return zlib.gunzipSync(buffer);
  if (encoding === "br") return zlib.brotliDecompressSync(buffer);
  if (encoding === "deflate") return zlib.inflateSync(buffer);
  return buffer;
}

function mockSse(requestBody) {
  const id = `resp_mock_${Date.now()}`;
  const inputTokens = Math.ceil(Buffer.byteLength(JSON.stringify(requestBody.input ?? [])) / 4);
  const item = { id: `msg_mock_${Date.now()}`, type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: mockText, annotations: [] }], phase: "final_answer" };
  const events = [
    { type: "response.created", response: { id } },
    { type: "response.output_item.added", item: { ...item, content: [] } },
    { type: "response.output_text.delta", delta: mockText },
    { type: "response.output_item.done", item },
    { type: "response.completed", response: { id, usage: { input_tokens: inputTokens, input_tokens_details: { cached_tokens: 0 }, output_tokens: 2, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: inputTokens + 2 } } }
  ];
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

const server = http.createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks);
    const isResponses = request.method === "POST" && /\/responses(\/compact)?(\?|$)/.test(request.url);
    const index = isResponses ? ++counter : 0;
    let parsed;
    if (isResponses) {
      try {
        const decoded = decodeBody(body, request.headers["content-encoding"]);
        fs.writeFileSync(capturedPath(index, `request${request.url.includes("/compact") ? "-compact" : ""}.json`), decoded);
        parsed = JSON.parse(decoded.toString("utf8"));
      } catch (error) {
        fs.writeFileSync(capturedPath(index, "request-undecodable.txt"), String(error));
      }
    }
    if (isResponses && mode === "mock" && !request.url.includes("/compact")) {
      const sse = mockSse(parsed ?? {});
      fs.writeFileSync(capturedPath(index, "response.sse"), sse);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(sse);
      return;
    }
    const headers = { ...request.headers, host: "chatgpt.com" };
    delete headers["accept-encoding"];
    delete headers.connection;
    const upstream = https.request({ host: "chatgpt.com", port: 443, method: request.method, path: request.url, headers }, (upstreamResponse) => {
      const responseHeaders = { ...upstreamResponse.headers };
      response.writeHead(upstreamResponse.statusCode ?? 502, responseHeaders);
      const sink = isResponses ? fs.createWriteStream(capturedPath(index, `response-${upstreamResponse.statusCode}.body`)) : undefined;
      upstreamResponse.on("data", (chunk) => {
        sink?.write(chunk);
        response.write(chunk);
      });
      upstreamResponse.on("end", () => {
        sink?.end();
        response.end();
      });
    });
    upstream.on("error", (error) => {
      if (isResponses) fs.writeFileSync(capturedPath(index, "upstream-error.txt"), String(error.message));
      response.writeHead(502);
      response.end();
    });
    upstream.end(body);
  });
});

server.on("upgrade", (_request, socket) => {
  socket.end("HTTP/1.1 426 Upgrade Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
});

server.listen(Number(args.port ?? 0), "127.0.0.1", () => {
  process.stdout.write(`PORT=${server.address().port}\n`);
});
