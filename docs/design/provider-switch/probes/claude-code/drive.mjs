#!/usr/bin/env node
// Drives one child Claude Code process in the stream-json mode AccordAgents
// uses for a warm member (`-p --input-format stream-json --output-format
// stream-json`), sends the scripted user messages one turn at a time, answers
// permission prompts as the SDK host (`--permission-prompt-tool stdio`):
// AskUserQuestion with the scripted answer, everything else allowed; and
// after each turn optionally asks `get_context_usage`. Every stdout line is
// written to <out>.events.jsonl (synthetic sessions only).
// Usage: node drive.mjs <script.json> <out-prefix>
// script.json: { port, cwd, args: [...], turns: [ {text, images?: [path], raw?: {...}, fillerLines?: N} ],
//                answer?: "delta", contextUsage?: true, env?: {...} }
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = JSON.parse(readFileSync(process.argv[2], "utf8"));
const out = process.argv[3];
writeFileSync(`${out}.events.jsonl`, "");

const args = [String(script.port ?? 0), script.cwd, "-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json",
  "--permission-prompt-tool", "stdio", ...(script.args ?? [])];
const child = spawn(path.join(here, "run-claude.sh"), args, { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...(script.env ?? {}) } });
child.stderr.on("data", (chunk) => appendFileSync(`${out}.stderr.txt`, chunk));

const send = (record) => child.stdin.write(`${JSON.stringify(record)}\n`);
const turns = [...script.turns];
let sessionId;
let pendingUsage;

function userMessage(turn) {
  if (turn.raw) return turn.raw;
  const filler = Array.from({ length: turn.fillerLines ?? 0 }, (_, n) => `\nFiller line ${String(n).padStart(4, "0")}: the quick brown fox jumps over the lazy dog near the riverbank today.`).join("");
  const content = [{ type: "text", text: turn.text + filler }];
  for (const image of turn.images ?? []) {
    content.push({ type: "image", source: { type: "base64", media_type: "image/png", data: readFileSync(image).toString("base64") } });
  }
  return { type: "user", uuid: randomUUID(), message: { role: "user", content }, parent_tool_use_id: null };
}

function nextTurn() {
  const turn = turns.shift();
  if (!turn) {
    child.stdin.end();
    return;
  }
  send(userMessage(turn));
}

let buffer = "";
child.stdout.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    appendFileSync(`${out}.events.jsonl`, `${line}\n`);
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.session_id) sessionId = event.session_id;
    if (event.type === "control_request" && event.request?.subtype === "can_use_tool") {
      const input = event.request.input ?? {};
      const updatedInput = event.request.tool_name === "AskUserQuestion"
        ? { ...input, answers: Object.fromEntries((input.questions ?? []).map((q) => [q.question, script.answer ?? "delta"])) }
        : input;
      send({ type: "control_response", response: { subtype: "success", request_id: event.request_id, response: { behavior: "allow", updatedInput } } });
    } else if (event.type === "control_response" && pendingUsage && event.response?.request_id === pendingUsage) {
      pendingUsage = undefined;
      writeFileSync(`${out}.context-usage.json`, JSON.stringify(event.response, null, 1));
      nextTurn();
    } else if (event.type === "result") {
      if (script.contextUsage) {
        pendingUsage = `usage_${randomUUID()}`;
        send({ type: "control_request", request_id: pendingUsage, request: { subtype: "get_context_usage" } });
      } else {
        nextTurn();
      }
    }
  }
});
child.on("exit", (code) => {
  writeFileSync(`${out}.summary.json`, JSON.stringify({ exitCode: code, sessionId }, null, 1));
  process.stdout.write(`exit ${code} session ${sessionId}\n`);
});
if (script.usageFirst) {
  // `get_context_usage` before any user message: the CLI's count of the
  // loaded session (count_tokens calls only, no model turn).
  pendingUsage = `usage_${randomUUID()}`;
  send({ type: "control_request", request_id: pendingUsage, request: { subtype: "get_context_usage" } });
} else {
  nextTurn();
}
