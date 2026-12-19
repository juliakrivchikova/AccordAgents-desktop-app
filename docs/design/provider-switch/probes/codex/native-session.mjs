// Export probe on a NATIVE Codex session (real model, the User's ChatGPT sign-in,
// requests captured by the local proxy in forward mode).
//
//   node native-session.mjs
//
// Turn 1: two file reads at once, one of them fails. Turn 2 (Plan mode): Codex's own
// question tool, answered by this client. Turn 3: a picture. Then thread/compact/start
// (Codex's own compaction) and turn 4. After every step the rollout is exported and
// compared with the `input` of the next request Codex actually sent.
import fs from "node:fs";
import path from "node:path";
import { startAppServer, initialize, accordThreadStartParams, accordThreadResumeParams, accordTurnStartParams, runTurn, probeConfigArgs } from "./appserver.mjs";
import { startProxy, workDir, rememberThread, capturedRequests, FIXTURE_DIR, USER_MCP_SERVERS } from "./harness.mjs";
import { exportModelHistory, neutralView, readRolloutLines } from "./export-rollout.mjs";
import { prefixMatch, sha256, typeSummary, markerCounts, asSent } from "./compare.mjs";

const run = workDir(`native-${Date.now()}`);
const cwd = workDir(path.join(path.basename(run), "ws"));
fs.writeFileSync(path.join(cwd, "alpha-M-NAT-ARG-1.txt"), "alpha says hello. Marker M-NAT-RESULT-1\n");
const image = path.join(FIXTURE_DIR, "probe-image.png");
const proxy = await startProxy({ outDir: path.join(run, "capture") });
const configArgs = probeConfigArgs({ baseUrl: proxy.baseUrl, mcpServers: USER_MCP_SERVERS });
const log = (text) => fs.appendFileSync(path.join(run, "codex-stderr.log"), text);
const summary = { run, steps: [] };
let server = startAppServer({ configArgs, cwd, onStderr: log });
server.onRequest("item/tool/requestUserInput", (params) => {
  summary.question = { count: params.questions.length, options: params.questions.map((question) => (question.options ?? []).map((option) => option.label)) };
  return {
    answers: Object.fromEntries(params.questions.map((question) => {
      const labels = (question.options ?? []).map((option) => option.label);
      return [question.id, { answers: [labels.find((label) => /delta/i.test(label)) ?? labels[0] ?? "delta"] }];
    }))
  };
});

let threadId;
let rolloutPath;
let model;
let effort;

function exportNow(label) {
  const exported = exportModelHistory(fs.existsSync(rolloutPath) ? readRolloutLines(rolloutPath) : []);
  fs.writeFileSync(path.join(run, `export-${label}.json`), JSON.stringify(exported, null, 2));
  fs.writeFileSync(path.join(run, `export-${label}.neutral.json`), JSON.stringify(neutralView(exported.items), null, 2));
  return exported;
}

function requestsSince(count) {
  return capturedRequests(proxy.outDir).slice(count);
}

async function step(label, action) {
  const before = capturedRequests(proxy.outDir).length;
  const exported = exportNow(`before-${label}`);
  const result = await action();
  const sent = requestsSince(before);
  const first = sent[0];
  const record = {
    label,
    result,
    requests: sent.map((request) => request.name),
    exportBefore: { count: exported.items.length, fromCompaction: exported.fromCompaction, unsupported: exported.unsupported, sha256: sha256(exported.items) },
    exportVsFirstRequest: first ? prefixMatch(asSent(exported.items), first.body.input ?? []) : "no request"
  };
  summary.steps.push(record);
  fs.writeFileSync(path.join(run, "summary.json"), JSON.stringify(summary, null, 2));
  return record;
}

try {
  await initialize(server);
  const started = await server.request("thread/start", accordThreadStartParams({ cwd }));
  threadId = started.thread.id;
  rolloutPath = started.thread.path;
  model = started.model;
  effort = started.reasoningEffort;
  rememberThread(threadId, "native-session");
  summary.thread = { threadId, model, effort, rollout: rolloutPath };

  await step("turn1-parallel-reads", async () => {
    const { completed } = await runTurn(server, accordTurnStartParams({ threadId, model, effort, text: "In the current folder read the files alpha-M-NAT-ARG-1.txt and beta-M-NAT-ARG-2.txt at the same time (in parallel, not one after another), then tell me in one sentence what is in each. Marker M-NAT-USER-1" }));
    return { status: completed.turn.status, error: completed.turn.error ?? null };
  });
  await step("turn2-plan-question", async () => {
    const { completed } = await runTurn(server, accordTurnStartParams({ threadId, model, effort, mode: "plan", text: "Before anything else, use your question tool to ask me which file to open next, offering exactly two options: gamma and delta. Then stop. Marker M-NAT-USER-2" }));
    return { status: completed.turn.status, error: completed.turn.error ?? null };
  });
  await step("turn3-image", async () => {
    const { completed } = await runTurn(server, accordTurnStartParams({ threadId, model, effort, text: "What colour is this square? One word. Marker M-NAT-USER-3", images: [image] }));
    return { status: completed.turn.status, error: completed.turn.error ?? null };
  });
  await step("compact", async () => {
    const known = new Set(server.notifications.filter((message) => message.method === "turn/started").map((message) => message.params.turn.id));
    await server.request("thread/compact/start", { threadId });
    const startedTurn = await server.waitFor((message) => message.method === "turn/started" && !known.has(message.params.turn.id), 300_000);
    const completed = await server.waitFor((message) => message.method === "turn/completed" && message.params.turn.id === startedTurn.params.turn.id, 600_000);
    return { status: completed.params.turn.status, error: completed.params.turn.error ?? null };
  });
  await step("turn4-after-compaction", async () => {
    const { completed } = await runTurn(server, accordTurnStartParams({ threadId, model, effort, text: "Which file did I choose earlier? One word, no tools. Marker M-NAT-USER-4" }));
    return { status: completed.turn.status, error: completed.turn.error ?? null };
  });

  // Restart: a fresh app-server process resumes the thread as AccordAgents does.
  await server.close();
  server = startAppServer({ configArgs, cwd, onStderr: log });
  await initialize(server);
  await step("resume-turn5", async () => {
    const resumed = await server.request("thread/resume", accordThreadResumeParams({ threadId, cwd }));
    const { completed } = await runTurn(server, accordTurnStartParams({ threadId: resumed.thread.id, model, effort, text: "Reply with the single word DONE. Marker M-NAT-USER-5" }));
    return { status: completed.turn.status, error: completed.turn.error ?? null };
  });
  const final = exportNow("final");
  summary.final = {
    count: final.items.length,
    types: typeSummary(final.items),
    markers: markerCounts(final.items, ["M-NAT-USER-1", "M-NAT-USER-2", "M-NAT-USER-3", "M-NAT-USER-4", "M-NAT-USER-5", "M-NAT-RESULT-1", "M-NAT-ARG-2"])
  };
  summary.lineTypes = readRolloutLines(rolloutPath).reduce((counts, line) => {
    const key = line.type === "event_msg" || line.type === "response_item" ? `${line.type}:${line.payload?.type}` : line.type;
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});
  fs.writeFileSync(path.join(run, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await server.close();
  proxy.close();
}
