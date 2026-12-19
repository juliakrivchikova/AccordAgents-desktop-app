// Is a reasoning item WITHOUT encrypted_content (another provider's reasoning, carried as a
// reasoning summary) counted as model input by the API? Indirect evidence only: two threads
// in one process, same folder, same warm-up; one gets a ~1.5k-token reasoning summary injected.
// The captured request bodies must differ only by that item; then the difference in the
// API-reported input_tokens shows whether the server took it in.
import fs from "node:fs";
import path from "node:path";
import { startAppServer, initialize, accordThreadStartParams, accordTurnStartParams, runTurn, probeConfigArgs } from "./appserver.mjs";
import { startProxy, workDir, rememberThread, capturedRequests, USER_MCP_SERVERS } from "./harness.mjs";
import { canonical, withoutCodexAdded } from "./compare.mjs";

const run = workDir(`reasoning-visibility-${Date.now()}`);
const cwd = workDir(path.join(path.basename(run), "ws"));
const proxy = await startProxy({ outDir: path.join(run, "capture") });
const server = startAppServer({ configArgs: probeConfigArgs({ baseUrl: proxy.baseUrl, mcpServers: USER_MCP_SERVERS }), cwd, onStderr: (text) => fs.appendFileSync(path.join(run, "codex-stderr.log"), text) });
const words = Array.from({ length: 1200 }, (_, index) => `step${index} considers option ${(index * 7919) % 1000}`).join("; ");
const reasoning = { type: "reasoning", summary: [{ type: "summary_text", text: `Earlier reasoning by another provider. Marker M-REASON-VIS-1. ${words}` }], encrypted_content: null };
const report = { run, reasoningBytes: Buffer.byteLength(reasoning.summary[0].text) };

function lastResponseUsage(name) {
  const file = fs.readdirSync(proxy.outDir).find((entry) => entry.startsWith(name.slice(0, 3)) && entry.includes("response-"));
  const body = fs.readFileSync(path.join(proxy.outDir, file), "utf8");
  const completed = body.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6))).find((event) => event.type === "response.completed");
  return completed?.response?.usage ?? null;
}

try {
  await initialize(server);
  const threads = [];
  for (const withReasoning of [true, false]) {
    const started = await server.request("thread/start", accordThreadStartParams({ cwd }));
    rememberThread(started.thread.id, "reasoning-visibility");
    threads.push({ withReasoning, threadId: started.thread.id, model: started.model });
  }
  for (const thread of threads) {
    await server.request("thread/inject_items", { threadId: thread.threadId, items: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "Earlier question from the user. Marker M-VIS-USER-1" }] },
      ...(thread.withReasoning ? [reasoning] : []),
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Earlier answer. Marker M-VIS-ASSIST-1" }] }
    ] });
  }
  for (const thread of threads) {
    const before = capturedRequests(proxy.outDir).length;
    const { completed } = await runTurn(server, accordTurnStartParams({ threadId: thread.threadId, model: thread.model, effort: "low", text: "Reply with the single word OK. Marker M-VIS-USER-2" }));
    const sent = capturedRequests(proxy.outDir).slice(before)[0];
    thread.status = completed.turn.status;
    thread.request = sent.name;
    thread.input = sent.body.input;
    thread.usage = lastResponseUsage(sent.name);
  }
  const [withItem, withoutItem] = threads;
  const a = withoutCodexAdded(withItem.input).map(canonical);
  const b = withoutCodexAdded(withoutItem.input).map(canonical);
  const onlyInA = a.filter((item) => !b.includes(item));
  const onlyInB = b.filter((item) => !a.includes(item));
  report.requestDifference = { onlyWithReasoning: onlyInA.map((item) => JSON.parse(item).type), onlyWithout: onlyInB.map((item) => JSON.parse(item).type), onlyWithoutPreview: onlyInB.map((item) => item.slice(0, 160)) };
  report.threads = threads.map(({ input: _input, ...rest }) => rest);
  report.inputTokenDifference = (withItem.usage?.input_tokens ?? 0) - (withoutItem.usage?.input_tokens ?? 0);
  fs.writeFileSync(path.join(run, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await server.close();
  proxy.close();
}
