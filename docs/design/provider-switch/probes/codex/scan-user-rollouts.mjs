// Structure-only scan of the User's existing Codex rollouts (~/.codex/sessions).
// Prints aggregate counters only: no text, no ids, no paths of her threads.
// Threads created by the probes (created-threads.json) are left out.
//
//   node scan-user-rollouts.mjs [--out FILE]
import fs from "node:fs";
import path from "node:path";
import { codexHome, readRolloutLines, exportModelHistory } from "./export-rollout.mjs";
import { CREATED_THREADS_FILE } from "./harness.mjs";

// The current catalog's tool-output limit for gpt-6.3-astra (models_cache.json:
// truncation_policy tokens 10000); Codex estimates 4 bytes per token.
const TRUNCATION_TOKENS = 10_000;
const BYTES_PER_TOKEN = 4;

const probeThreads = fs.existsSync(CREATED_THREADS_FILE) ? JSON.parse(fs.readFileSync(CREATED_THREADS_FILE, "utf8")).map((entry) => entry.threadId) : [];
const files = [];
const stack = [path.join(codexHome(), "sessions")];
while (stack.length) {
  const dir = stack.pop();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) stack.push(full);
    else if (/\.jsonl(\.zst)?$/.test(entry.name) && !probeThreads.some((id) => entry.name.includes(id))) files.push(full);
  }
}

const totals = {
  files: files.length,
  compressedFiles: files.filter((file) => file.endsWith(".zst")).length,
  unreadableFiles: 0,
  withCompacted: 0,
  compactedRecords: 0,
  compactedWithoutReplacementHistory: 0,
  compactedWithEmptyReplacementHistory: 0,
  compactedWithEncryptedCompactionItem: 0,
  compactedWithSummaryMessageText: 0,
  threadsWhoseCurrentContextHasEncryptedCompaction: 0,
  threadsWhoseNewestCompactionHasNoReplacementHistory: 0,
  threadsWithEncryptedReasoningInCurrentContext: 0,
  threadsWithPlaintextReasoningInCurrentContext: 0,
  threadsWithToolResultOverTruncationLimitInCurrentContext: 0,
  toolResultsOverTruncationLimitInCurrentContext: 0,
  threadsWithRollback: 0,
  threadsWithInterAgentCommunication: 0,
  threadsWithImagesInCurrentContext: 0,
  sessionSources: {},
  lineTypes: {},
  currentContextItemTypes: {}
};

const bump = (record, key, by = 1) => { record[key] = (record[key] ?? 0) + by; };

for (const file of files) {
  let lines;
  try {
    lines = readRolloutLines(file);
  } catch {
    totals.unreadableFiles += 1;
    continue;
  }
  let compacted = 0;
  let newestCompaction;
  for (const line of lines) {
    bump(totals.lineTypes, line.type);
    if (line.type === "session_meta") {
      const source = line.payload?.source;
      bump(totals.sessionSources, typeof source === "string" ? source : source && typeof source === "object" ? Object.keys(source)[0] : "none");
    }
    if (line.type === "compacted") {
      compacted += 1;
      newestCompaction = line.payload;
      const history = line.payload?.replacement_history;
      if (!Array.isArray(history)) totals.compactedWithoutReplacementHistory += 1;
      else if (history.length === 0) totals.compactedWithEmptyReplacementHistory += 1;
      if (Array.isArray(history) && history.some((item) => (item?.type ?? item?.item?.type) === "compaction" || (item?.type ?? item?.item?.type) === "context_compaction")) totals.compactedWithEncryptedCompactionItem += 1;
      if (typeof line.payload?.message === "string" && line.payload.message.trim()) totals.compactedWithSummaryMessageText += 1;
    }
  }
  totals.compactedRecords += compacted;
  if (compacted) totals.withCompacted += 1;
  if (newestCompaction && !Array.isArray(newestCompaction.replacement_history)) totals.threadsWhoseNewestCompactionHasNoReplacementHistory += 1;
  const exported = exportModelHistory(lines);
  if (exported.unsupported.some((entry) => entry.kind === "rollback")) totals.threadsWithRollback += 1;
  if (exported.unsupported.some((entry) => entry.kind === "inter-agent-communication")) totals.threadsWithInterAgentCommunication += 1;
  let encryptedReasoning = false;
  let plaintextReasoning = false;
  let encryptedCompaction = false;
  let images = false;
  let overLimit = 0;
  for (const item of exported.items) {
    bump(totals.currentContextItemTypes, item?.type ?? "unknown");
    if (item?.type === "reasoning") {
      if (item.encrypted_content) encryptedReasoning = true;
      if ((Array.isArray(item.content) && item.content.length) || (Array.isArray(item.summary) && item.summary.length)) plaintextReasoning = true;
    }
    if (item?.type === "compaction" || item?.type === "context_compaction") encryptedCompaction = true;
    if (JSON.stringify(item?.content ?? item?.output ?? "").includes("\"input_image\"")) images = true;
    if (item?.type === "function_call_output" || item?.type === "custom_tool_call_output") {
      const size = Buffer.byteLength(typeof item.output === "string" ? item.output : JSON.stringify(item.output ?? ""));
      if (size / BYTES_PER_TOKEN > TRUNCATION_TOKENS) overLimit += 1;
    }
  }
  if (encryptedReasoning) totals.threadsWithEncryptedReasoningInCurrentContext += 1;
  if (plaintextReasoning) totals.threadsWithPlaintextReasoningInCurrentContext += 1;
  if (encryptedCompaction) totals.threadsWhoseCurrentContextHasEncryptedCompaction += 1;
  if (images) totals.threadsWithImagesInCurrentContext += 1;
  if (overLimit) totals.threadsWithToolResultOverTruncationLimitInCurrentContext += 1;
  totals.toolResultsOverTruncationLimitInCurrentContext += overLimit;
}

const text = JSON.stringify(totals, null, 2);
const outIndex = process.argv.indexOf("--out");
if (outIndex > 0) fs.writeFileSync(process.argv[outIndex + 1], text);
console.log(text);
