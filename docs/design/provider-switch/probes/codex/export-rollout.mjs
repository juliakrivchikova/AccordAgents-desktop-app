// Export: a Codex rollout (`.jsonl` or cold-compressed `.jsonl.zst`) -> the model-visible
// Responses items as Codex 0.177.4 replays them, plus a neutral view in the fixture's terms.
//
//   node export-rollout.mjs <rollout path | thread id> [--neutral] [--out FILE]
//
// Replay rule, simplified from codex-rs/core/src/session/rollout_reconstruction.rs:
// the newest `compacted` record that has `replacement_history` is the base; every
// `response_item` after it is appended in file order. A rollback event
// (`event_msg` thread_rolled_back) and a `compacted` record without
// `replacement_history` are reported in `unsupported` instead of being guessed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

export function codexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
}

export function findRollout(threadId) {
  const root = path.join(codexHome(), "sessions");
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name.includes(threadId) && /\.jsonl(\.zst)?$/.test(entry.name)) return full;
    }
  }
  throw new Error(`no rollout for ${threadId}`);
}

export function readRolloutLines(file) {
  const raw = fs.readFileSync(file);
  const text = (file.endsWith(".zst") ? zlib.zstdDecompressSync(raw) : raw).toString("utf8");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function unwrapEnvelope(entry) {
  if (entry && typeof entry === "object" && typeof entry.type === "string") return entry;
  if (entry && typeof entry === "object" && entry.item && typeof entry.item.type === "string") return entry.item;
  return entry;
}

export function exportModelHistory(lines) {
  const unsupported = [];
  let baseIndex = -1;
  let base = [];
  lines.forEach((line, index) => {
    if (line.type !== "compacted") return;
    const history = line.payload?.replacement_history;
    if (Array.isArray(history)) {
      baseIndex = index;
      base = history.map(unwrapEnvelope);
    } else {
      unsupported.push({ kind: "compacted-without-replacement-history", line: index });
    }
  });
  const items = [...base];
  const sequences = [];
  lines.forEach((line, index) => {
    if (index <= baseIndex) return;
    if (line.type === "response_item") {
      items.push(line.payload);
      sequences.push(line.metadata?.history_sequence ?? null);
    }
    if (line.type === "event_msg" && line.payload?.type === "thread_rolled_back") {
      unsupported.push({ kind: "rollback", line: index });
    }
    if (line.type === "inter_agent_communication") {
      unsupported.push({ kind: "inter-agent-communication", line: index });
    }
  });
  return { items, baseLine: baseIndex, fromCompaction: baseIndex >= 0, sequences, unsupported };
}

function partText(part) {
  return part.text ?? "";
}

// The fixture's neutral terms. Codex's own developer/context items stay visible as
// `provider_context` so nothing is dropped silently.
export function neutralView(items) {
  const callNames = new Map();
  return items.map((item) => {
    switch (item.type) {
      case "message": {
        const parts = (item.content ?? []).map((part) => part.type === "input_image"
          ? { type: "image", url: part.image_url?.slice(0, 40) ?? part.file_id }
          : { type: "text", text: partText(part) });
        const isContext = item.role === "developer" || item.role === "system" ||
          (item.role === "user" && parts.every((part) => part.type === "text" && /^\s*(<environment_context>|# AGENTS\.md instructions|<user_instructions>|<turn_aborted>|<skill>)/.test(part.text)));
        return isContext ? { type: "provider_context", role: item.role, parts } : { type: "message", role: item.role, parts };
      }
      case "reasoning":
        return {
          type: "reasoning",
          encrypted: Boolean(item.encrypted_content),
          summary: (item.summary ?? []).map(partText).join("\n"),
          text: (item.content ?? []).map(partText).join("\n")
        };
      case "function_call":
        callNames.set(item.call_id, item.name);
        return { type: "tool_call", id: item.call_id, name: item.namespace ? `${item.namespace}.${item.name}` : item.name, arguments: safeJson(item.arguments) };
      case "custom_tool_call":
        callNames.set(item.call_id, item.name);
        return { type: "tool_call", id: item.call_id, name: item.name, input: item.input };
      case "function_call_output":
      case "custom_tool_call_output":
        return { type: "tool_result", callId: item.call_id, name: callNames.get(item.call_id), content: outputParts(item.output) };
      case "compaction":
      case "context_compaction":
        return { type: "compaction", encrypted: Boolean(item.encrypted_content) };
      case "additional_tools":
        return { type: "provider_context", role: item.role, tools: (item.tools ?? []).length };
      default:
        return { type: `codex:${item.type}` };
    }
  });
}

function outputParts(output) {
  if (typeof output === "string") return [{ type: "text", text: output }];
  if (Array.isArray(output)) return output.map((part) => part.type === "input_image" ? { type: "image" } : { type: "text", text: part.text ?? "" });
  if (output && typeof output === "object" && "content" in output) return outputParts(output.content);
  return [{ type: "text", text: JSON.stringify(output) }];
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const target = process.argv[2];
  const file = fs.existsSync(target) ? target : findRollout(target);
  const exported = exportModelHistory(readRolloutLines(file));
  const result = process.argv.includes("--neutral") ? { ...exported, items: neutralView(exported.items) } : exported;
  const outIndex = process.argv.indexOf("--out");
  const text = JSON.stringify(result, null, 2);
  if (outIndex > 0) fs.writeFileSync(process.argv[outIndex + 1], text);
  else process.stdout.write(`${text}\n`);
}
