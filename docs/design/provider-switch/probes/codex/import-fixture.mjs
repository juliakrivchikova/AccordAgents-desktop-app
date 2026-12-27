// Import probe: the fixture as raw Responses items through `thread/inject_items` into a
// NEW thread, with no turn. Then a turn, whose request body the proxy captures.
//
//   node import-fixture.mjs --variant <name> --mode mock|forward [--resume]
//
// Variants:
//   plaintext-reasoning  fixture as is; its reasoning as a reasoning item with no encrypted_content
//   summary-reasoning    the reasoning text as a reasoning summary, no encrypted_content
//   no-reasoning         the reasoning item left out
//   after-turn           a mock turn first, then the fixture (no-reasoning)
//   big-output           no-reasoning plus one extra call whose result is ~60 KB (in-memory truncation)
// mock: the proxy answers the turn itself (no model call); forward: one real short turn.
// --resume: after the turn, a NEW app-server process resumes the thread, the rollout is
// exported again, and one mock-or-real turn shows what Codex sends after the resume.
import fs from "node:fs";
import path from "node:path";
import { startAppServer, initialize, accordThreadStartParams, accordThreadResumeParams, accordTurnStartParams, runTurn, probeConfigArgs } from "./appserver.mjs";
import { startProxy, workDir, rememberThread, capturedRequests, USER_MCP_SERVERS } from "./harness.mjs";
import { exportModelHistory, neutralView, readRolloutLines } from "./export-rollout.mjs";
import { prefixMatch, markerCounts, typeSummary, sha256, canonical, withoutCodexAdded, asSent } from "./compare.mjs";
import { fixtureResponseItems, FIXTURE_MARKERS } from "./fixture-items.mjs";

const argument = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : fallback;
};
const variant = argument("variant", "plaintext-reasoning");
const mode = argument("mode", "mock");
const resume = process.argv.includes("--resume");
const run = workDir(`import-${variant}-${mode}-${Date.now()}`);
const cwd = workDir(path.join(path.basename(run), "ws"));
const proxy = await startProxy({ outDir: path.join(run, "capture"), mode, mockText: "MOCK-REPLY" });
const configArgs = probeConfigArgs({ baseUrl: proxy.baseUrl, mcpServers: USER_MCP_SERVERS });
const log = (text) => fs.appendFileSync(path.join(run, "codex-stderr.log"), text);
const report = { variant, mode, run };
const save = () => fs.writeFileSync(path.join(run, "report.json"), JSON.stringify(report, null, 2));

function itemsForVariant() {
  if (variant === "plaintext-reasoning") return fixtureResponseItems({ reasoning: "plaintext" });
  if (variant === "summary-reasoning") return fixtureResponseItems({ reasoning: "summary" });
  if (variant === "big-output") {
    const big = `BIG-START ${"0123456789abcdef ".repeat(3600)}BIG-END M-BIG-TAIL`;
    return [
      ...fixtureResponseItems({ reasoning: "drop" }),
      { type: "function_call", name: "Read", arguments: JSON.stringify({ file_path: "/tmp/big.txt" }), call_id: "call_big_04" },
      { type: "function_call_output", call_id: "call_big_04", output: big }
    ];
  }
  return fixtureResponseItems({ reasoning: "drop" });
}

const injected = itemsForVariant();
const markers = [...FIXTURE_MARKERS, "M-BIG-TAIL", "M-CONTINUE-1", "M-CONTINUE-2"];
let server = startAppServer({ configArgs, cwd, onStderr: log });
try {
  await initialize(server);
  const started = await server.request("thread/start", accordThreadStartParams({ cwd }));
  const threadId = started.thread.id;
  const rolloutPath = started.thread.path;
  const model = started.model;
  const effort = started.reasoningEffort;
  rememberThread(threadId, `import-${variant}-${mode}`);
  report.thread = { threadId, model, effort };

  if (variant === "after-turn") {
    const turnProxy = mode;
    if (turnProxy !== "mock") throw new Error("after-turn runs in mock mode only");
    await runTurn(server, accordTurnStartParams({ threadId, model, effort, text: "Reply OK. Marker M-PRE-TURN-1" }));
  }

  const turnsBefore = server.notifications.filter((message) => message.method === "turn/started").length;
  try {
    report.inject = { accepted: true, result: await server.request("thread/inject_items", { threadId, items: injected }) };
  } catch (error) {
    report.inject = { accepted: false, error: error.message, rpc: error.rpc ?? null };
    save();
    throw error;
  }
  await new Promise((resolve) => setTimeout(resolve, 1500));
  report.inject.turnStartedByInject = server.notifications.filter((message) => message.method === "turn/started").length - turnsBefore;
  report.inject.requestsByInject = capturedRequests(proxy.outDir).length;

  const lines = fs.existsSync(rolloutPath) ? readRolloutLines(rolloutPath) : [];
  const afterInject = exportModelHistory(lines);
  report.rolloutAfterInject = {
    exists: fs.existsSync(rolloutPath),
    responseItems: afterInject.items.length,
    types: typeSummary(afterInject.items),
    injectedStoredVerbatimExceptIdAndMeta: canonical(withoutCodexAdded(afterInject.items.slice(-injected.length))) === canonical(injected),
    storedDiff: withoutCodexAdded(afterInject.items.slice(-injected.length)).map((item, index) => canonical(item) === canonical(injected[index]) ? null : { index, stored: canonical(item).slice(0, 300), injected: canonical(injected[index]).slice(0, 300) }).filter(Boolean)
  };
  fs.writeFileSync(path.join(run, "export-after-inject.json"), JSON.stringify(afterInject, null, 2));
  fs.writeFileSync(path.join(run, "export-after-inject.neutral.json"), JSON.stringify(neutralView(afterInject.items), null, 2));

  const before = capturedRequests(proxy.outDir).length;
  const { completed } = await runTurn(server, accordTurnStartParams({
    threadId, model, effort,
    text: "Without using any tool, reply with the single word SEEN. Marker M-CONTINUE-1"
  }));
  report.turn = { status: completed.turn.status, error: completed.turn.error ?? null };
  const sent = capturedRequests(proxy.outDir).slice(before);
  report.turn.requests = sent.map((request) => request.name);
  const first = sent[0]?.body;
  if (first) {
    report.turn.input = typeSummary(first.input);
    report.turn.markersInInput = markerCounts(first.input, markers);
    report.turn.exportAfterInjectVsRequest = prefixMatch(asSent(afterInject.items), first.input);
    const sentPlain = withoutCodexAdded(first.input);
    const start = sentPlain.findIndex((item) => canonical(item) === canonical(asSent(injected)[0]));
    report.turn.injectedFoundAt = start;
    report.turn.injectedSentVerbatimExceptIdAndMeta = start >= 0 && canonical(sentPlain.slice(start, start + injected.length)) === canonical(asSent(injected));
    report.turn.injectedVsSent = asSent(injected).map((item, index) => {
      const sentItem = sentPlain[start + index];
      if (canonical(sentItem) === canonical(item)) return "same";
      return { index, injected: canonical(item).slice(0, 200), sentType: sentItem?.type, sentLength: canonical(sentItem ?? null).length, injectedLength: canonical(item).length, sentHead: canonical(sentItem ?? null).slice(0, 200), sentTail: canonical(sentItem ?? null).slice(-300) };
    });
  }
  const response = sent.length ? fs.readdirSync(proxy.outDir).filter((name) => name.startsWith(sent[0].name.slice(0, 3)) && name.includes("response")) : [];
  report.turn.responseFiles = response;
  const afterTurn = exportModelHistory(readRolloutLines(rolloutPath));
  fs.writeFileSync(path.join(run, "export-after-turn.json"), JSON.stringify(afterTurn, null, 2));
  report.afterTurn = { count: afterTurn.items.length, markers: markerCounts(afterTurn.items, markers), sha256: sha256(afterTurn.items) };
  save();

  if (resume) {
    await server.close();
    server = startAppServer({ configArgs, cwd, onStderr: log });
    await initialize(server);
    const resumed = await server.request("thread/resume", accordThreadResumeParams({ threadId, cwd }));
    const afterResume = exportModelHistory(readRolloutLines(rolloutPath));
    report.resume = {
      threadId: resumed.thread.id,
      exportUnchangedByResume: canonical(afterResume.items) === canonical(afterTurn.items),
      count: afterResume.items.length
    };
    const beforeSecond = capturedRequests(proxy.outDir).length;
    const second = await runTurn(server, accordTurnStartParams({ threadId, model, effort, text: "Reply with the single word AGAIN. Marker M-CONTINUE-2" }));
    const secondSent = capturedRequests(proxy.outDir).slice(beforeSecond)[0]?.body;
    report.resume.turn = {
      status: second.completed.turn.status,
      error: second.completed.turn.error ?? null,
      exportVsRequest: secondSent ? prefixMatch(asSent(afterResume.items), secondSent.input) : "no request",
      markersInInput: secondSent ? markerCounts(secondSent.input, markers) : null
    };
    const final = exportModelHistory(readRolloutLines(rolloutPath));
    fs.writeFileSync(path.join(run, "export-final.json"), JSON.stringify(final, null, 2));
    fs.writeFileSync(path.join(run, "export-final.neutral.json"), JSON.stringify(neutralView(final.items), null, 2));
    report.final = { count: final.items.length, markers: markerCounts(final.items, markers) };
  }
  save();
  console.log(JSON.stringify(report, null, 2));
} finally {
  save();
  await server.close();
  proxy.close();
}
