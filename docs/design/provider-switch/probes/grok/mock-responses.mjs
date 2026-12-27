// A scripted stand-in for xAI's Responses endpoint (step 0, provider switch).
// Grok runs from a temporary GROK_HOME whose config.toml points its built-in
// model at this server with a dummy api_key, so no credential of the User is
// sent and no model is billed. Everything Grok sends is real Grok behaviour;
// only the model's replies are scripted. Every request BODY is written to
// LOG_DIR (headers are not written).
//
//   node mock-responses.mjs <port> <logDir> <replies.json>
//
// replies.json: [{ "match": "substring", "items": [item, ...] }, ...]
// A request to /responses with the agent's tools takes the first unused reply
// whose `match` occurs in the JSON of its last four input items (no `match`:
// next unused reply); helper requests (title, summary) and requests with no
// reply left get a plain message "MOCK-FALLBACK-<n>".
// item: { "type": "message", "text": "..." }
//     | { "type": "function_call", "call_id": "...", "name": "...", "arguments": {...} }
//     | { "type": "reasoning", "summary": "...", "encrypted_content": "..." }
import http from "node:http";
import zlib from "node:zlib";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const port = Number(process.argv[2] ?? 18766);
const logDir = process.argv[3] ?? "/tmp/provider-switch-step0/grok/mock-log";
const replies = JSON.parse(readFileSync(process.argv[4], "utf8"));
mkdirSync(logDir, { recursive: true });
const used = new Set();
let seq = 0;
let fallback = 0;

const MODEL = { id: "grok-4.7", object: "model", owned_by: "xai" };

function decode(buffer, encoding) {
  if (!encoding || buffer.length === 0) return buffer;
  if (encoding === "gzip") return zlib.gunzipSync(buffer);
  if (encoding === "br") return zlib.brotliDecompressSync(buffer);
  if (encoding === "deflate") return zlib.inflateSync(buffer);
  if (encoding === "zstd" && zlib.zstdDecompressSync) return zlib.zstdDecompressSync(buffer);
  return buffer;
}

function pickReply(body) {
  const input = Array.isArray(body.input) ? body.input : [];
  const last = JSON.stringify(input.slice(-4));
  const agentRequest = Array.isArray(body.tools) && body.tools.length > 1;
  const index = agentRequest ? replies.findIndex((reply, at) => !used.has(at) && (!reply.match || last.includes(reply.match))) : -1;
  if (index < 0) return { label: `fallback-${++fallback}`, items: [{ type: "message", text: `MOCK-FALLBACK-${fallback}` }] };
  used.add(index);
  return { label: `reply-${index}`, items: replies[index].items };
}

function outputItem(item, index) {
  if (item.type === "message") {
    return { type: "message", id: `msg_mock_${seq}_${index}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: item.text, annotations: [] }] };
  }
  if (item.type === "function_call") {
    return { type: "function_call", id: `fc_mock_${seq}_${index}`, call_id: item.call_id, name: item.name, arguments: JSON.stringify(item.arguments ?? {}), status: "completed" };
  }
  if (item.type === "reasoning") {
    return { type: "reasoning", id: `rs_mock_${seq}_${index}`, status: "completed", summary: item.summary ? [{ type: "summary_text", text: item.summary }] : [], ...(item.encrypted_content ? { encrypted_content: item.encrypted_content } : {}) };
  }
  throw new Error(`unknown item ${item.type}`);
}

function usage(body) {
  const inputTokens = Math.ceil(JSON.stringify(body.input ?? "").length / 4);
  return { input_tokens: inputTokens, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: inputTokens + 10 };
}

function streamResponse(response, body, items) {
  const id = `resp_mock_${seq}`;
  const base = { id, object: "response", created_at: Math.floor(Date.now() / 1000), model: body.model ?? MODEL.id };
  const events = [];
  const emit = (type, data) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: events.length, ...data })}\n\n`);
  emit("response.created", { response: { ...base, status: "in_progress", output: [] } });
  emit("response.in_progress", { response: { ...base, status: "in_progress", output: [] } });
  const output = items.map(outputItem);
  output.forEach((item, index) => {
    if (item.type === "message") {
      emit("response.output_item.added", { output_index: index, item: { ...item, status: "in_progress", content: [] } });
      emit("response.content_part.added", { item_id: item.id, output_index: index, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
      emit("response.output_text.delta", { item_id: item.id, output_index: index, content_index: 0, delta: item.content[0].text });
      emit("response.output_text.done", { item_id: item.id, output_index: index, content_index: 0, text: item.content[0].text });
      emit("response.content_part.done", { item_id: item.id, output_index: index, content_index: 0, part: item.content[0] });
    } else if (item.type === "function_call") {
      emit("response.output_item.added", { output_index: index, item: { ...item, status: "in_progress", arguments: "" } });
      emit("response.function_call_arguments.delta", { item_id: item.id, output_index: index, delta: item.arguments });
      emit("response.function_call_arguments.done", { item_id: item.id, output_index: index, arguments: item.arguments });
    } else if (item.type === "reasoning") {
      emit("response.output_item.added", { output_index: index, item: { ...item, status: "in_progress", summary: [] } });
      item.summary.forEach((part, summaryIndex) => {
        emit("response.reasoning_summary_part.added", { item_id: item.id, output_index: index, summary_index: summaryIndex, part: { type: "summary_text", text: "" } });
        emit("response.reasoning_summary_text.delta", { item_id: item.id, output_index: index, summary_index: summaryIndex, delta: part.text });
        emit("response.reasoning_summary_text.done", { item_id: item.id, output_index: index, summary_index: summaryIndex, text: part.text });
        emit("response.reasoning_summary_part.done", { item_id: item.id, output_index: index, summary_index: summaryIndex, part });
      });
    }
    emit("response.output_item.done", { output_index: index, item });
  });
  emit("response.completed", { response: { ...base, status: "completed", output, usage: usage(body) } });
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  response.end(events.join(""));
}

const server = http.createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const id = String(++seq).padStart(3, "0");
    const url = new URL(request.url, "http://localhost");
    let body;
    try {
      const text = decode(Buffer.concat(chunks), request.headers["content-encoding"]).toString("utf8");
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = `<${chunks.reduce((sum, chunk) => sum + chunk.length, 0)} bytes, not JSON>`;
    }
    const entry = { seq: Number(id), method: request.method, path: url.pathname };
    if (url.pathname.endsWith("/models") && request.method === "GET") {
      entry.answer = "models";
      writeFileSync(path.join(logDir, `${id}.json`), JSON.stringify(entry, null, 1));
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(JSON.stringify({ object: "list", data: [MODEL] }));
    }
    if (url.pathname.endsWith("/responses") && request.method === "POST" && body && typeof body === "object") {
      const reply = pickReply(body);
      entry.answer = reply.label;
      entry.requestBody = body;
      writeFileSync(path.join(logDir, `${id}.json`), JSON.stringify(entry, null, 1));
      if (body.stream === false) {
        response.writeHead(200, { "content-type": "application/json" });
        return response.end(JSON.stringify({ id: `resp_mock_${seq}`, object: "response", status: "completed", model: body.model, output: reply.items.map(outputItem), usage: usage(body) }));
      }
      return streamResponse(response, body, reply.items);
    }
    entry.answer = "404";
    entry.requestBody = body;
    writeFileSync(path.join(logDir, `${id}.json`), JSON.stringify(entry, null, 1));
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "not served by the probe mock" }));
  });
});

server.listen(port, "127.0.0.1", () => process.stdout.write(`mock on ${port}, bodies to ${logDir}\n`));
