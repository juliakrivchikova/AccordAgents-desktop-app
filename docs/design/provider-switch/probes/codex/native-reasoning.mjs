// Does Codex's model leave reasoning in the history, and in what form?
// Two real turns at high effort; the rollout is exported after the first and compared
// with the second turn's request (forward mode, captured by the proxy).
import fs from "node:fs";
import path from "node:path";
import { startAppServer, initialize, accordThreadStartParams, accordTurnStartParams, runTurn, probeConfigArgs } from "./appserver.mjs";
import { startProxy, workDir, rememberThread, capturedRequests, USER_MCP_SERVERS } from "./harness.mjs";
import { exportModelHistory, readRolloutLines } from "./export-rollout.mjs";
import { prefixMatch, asSent } from "./compare.mjs";

const effort = process.argv[2] ?? "high";
const run = workDir(`native-reasoning-${effort}-${Date.now()}`);
const cwd = workDir(path.join(path.basename(run), "ws"));
const proxy = await startProxy({ outDir: path.join(run, "capture") });
const server = startAppServer({ configArgs: probeConfigArgs({ baseUrl: proxy.baseUrl, mcpServers: USER_MCP_SERVERS }), cwd, onStderr: (text) => fs.appendFileSync(path.join(run, "codex-stderr.log"), text) });
const report = { effort, run };
try {
  await initialize(server);
  const started = await server.request("thread/start", accordThreadStartParams({ cwd }));
  const threadId = started.thread.id;
  rememberThread(threadId, `native-reasoning-${effort}`);
  const first = await runTurn(server, accordTurnStartParams({ threadId, model: started.model, effort, text: "A train leaves at 09:47 and the trip takes 3 h 38 min; a second train leaves 25 min later and is 12 min faster. When does the second one arrive? Think it through, then answer with the time only. Marker M-NAT-REASON-1" }));
  const exported = exportModelHistory(readRolloutLines(started.thread.path));
  report.afterFirst = {
    status: first.completed.turn.status,
    reasoningItems: exported.items.filter((item) => item.type === "reasoning").map((item) => ({
      encryptedLength: item.encrypted_content?.length ?? 0,
      summaryParts: (item.summary ?? []).length,
      contentParts: Array.isArray(item.content) ? item.content.length : null
    }))
  };
  const before = capturedRequests(proxy.outDir).length;
  const second = await runTurn(server, accordTurnStartParams({ threadId, model: started.model, effort: "low", text: "Reply with the single word OK. Marker M-NAT-REASON-2" }));
  const sent = capturedRequests(proxy.outDir).slice(before)[0]?.body;
  report.second = { status: second.completed.turn.status, exportVsRequest: sent ? prefixMatch(asSent(exported.items), sent.input) : "no request" };
  report.reasoningInSecondRequest = sent ? sent.input.filter((item) => item.type === "reasoning").length : null;
  fs.writeFileSync(path.join(run, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await server.close();
  proxy.close();
}
