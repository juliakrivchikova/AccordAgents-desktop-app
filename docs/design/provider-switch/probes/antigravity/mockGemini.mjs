// Local stand-in for the Gemini API (generativelanguage.googleapis.com) for step-0 probes of agy's
// Gemini API key route (`--settings '{"modelProvider":"gemini"}'`, GEMINI_API_KEY, GOOGLE_GEMINI_BASE_URL).
// It records ONLY method, path (query without key) and the JSON request body; headers and keys are never
// stored. Answers come from a scenario file: steps consumed in order, each optionally gated by a substring
// of the LAST `contents` entry (matchLast) or of the whole body (matchAny); anything else gets a short text.
//
// Env: PORT (default 8787), LOG (jsonl path), SCENARIO (json path, optional).
import { createServer } from "node:http";
import { appendFileSync, readFileSync } from "node:fs";

const port = Number(process.env.PORT ?? 8787);
const logPath = process.env.LOG ?? "/tmp/provider-switch-step0/antigravity/mock-requests.jsonl";
const scenario = process.env.SCENARIO ? JSON.parse(readFileSync(process.env.SCENARIO, "utf8")) : { steps: [] };
const used = new Set();
let sequence = 0;

function pickStep(body) {
  const contents = Array.isArray(body?.contents) ? body.contents : [];
  const last = JSON.stringify(contents[contents.length - 1] ?? {});
  const whole = JSON.stringify(body ?? {});
  // The user's newest message when the model has not answered it yet (agy may add system notes after it).
  let lastModel = -1;
  contents.forEach((content, index) => { if (content?.role === "model") lastModel = index; });
  const openTurn = contents.slice(lastModel + 1).map((content) => JSON.stringify(content)).join("\n");
  for (let index = 0; index < scenario.steps.length; index += 1) {
    if (used.has(index)) continue;
    const step = scenario.steps[index];
    if (step.matchTurn && !openTurn.includes(step.matchTurn)) continue;
    if (step.matchLast && !last.includes(step.matchLast)) continue;
    if (step.matchAny && !whole.includes(step.matchAny)) continue;
    if (step.requireTools && !Array.isArray(body?.tools)) continue;
    used.add(index);
    return { index, step };
  }
  return undefined;
}

function answer(parts, finishReason, body) {
  // USAGE_SCALE lets a probe make the reported prompt size large enough for agy's compaction threshold.
  const promptTokens = Math.ceil((JSON.stringify(body ?? {}).length / 4) * Number(process.env.USAGE_SCALE ?? 1));
  return {
    candidates: [{ content: { role: "model", parts }, finishReason: finishReason ?? "STOP", index: 0 }],
    usageMetadata: { promptTokenCount: promptTokens, candidatesTokenCount: 20, totalTokenCount: promptTokens + 20 },
    modelVersion: "mock-gemini"
  };
}

createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    let body;
    try { body = raw ? JSON.parse(raw) : undefined; } catch { body = { unparsed: raw.slice(0, 2000) }; }
    const url = new URL(request.url ?? "/", "http://mock");
    url.searchParams.delete("key");
    const seq = ++sequence;
    const isCount = url.pathname.endsWith(":countTokens");
    const isStream = url.pathname.endsWith(":streamGenerateContent");
    const isGenerate = isStream || url.pathname.endsWith(":generateContent");
    const picked = isGenerate && Array.isArray(body?.tools) ? pickStep(body) : undefined;
    const parts = picked?.step.parts ?? [{ text: isGenerate ? `Probe default reply seq ${sequence}` : "" }];
    appendFileSync(logPath, `${JSON.stringify({ seq, at: new Date().toISOString(), method: request.method, path: url.pathname + (url.search || ""), step: picked?.index ?? null, body })}\n`);
    if (isCount) {
      const total = Math.ceil(raw.length / 4);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ totalTokens: total }));
      return;
    }
    if (!isGenerate) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { code: 404, message: "mock: not handled", status: "NOT_FOUND" } }));
      return;
    }
    if (picked?.step.httpError) {
      response.writeHead(picked.step.httpError.code, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: picked.step.httpError }));
      return;
    }
    const payload = answer(parts, picked?.step.finishReason, body);
    if (isStream) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(`data: ${JSON.stringify(payload)}\r\n\r\n`);
    } else {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    }
  });
}).listen(port, "127.0.0.1", () => {
  process.stdout.write(`mock gemini on 127.0.0.1:${port}\n`);
});
