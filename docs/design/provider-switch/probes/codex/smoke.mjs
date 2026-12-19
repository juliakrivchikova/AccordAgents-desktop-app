// Smoke check: Codex with the User's ChatGPT sign-in reaches the local proxy over
// HTTPS-fallback POST and its request body is captured. Mock mode: no model call.
import { startAppServer, initialize, accordThreadStartParams, accordTurnStartParams, runTurn, probeConfigArgs } from "./appserver.mjs";
import { startProxy, workDir, rememberThread, capturedRequests, USER_MCP_SERVERS } from "./harness.mjs";

const dir = workDir(`smoke-${Date.now()}`);
const cwd = workDir("empty-cwd");
const proxy = await startProxy({ outDir: `${dir}/capture`, mode: process.argv[2] ?? "mock" });
const server = startAppServer({ configArgs: probeConfigArgs({ baseUrl: proxy.baseUrl, mcpServers: USER_MCP_SERVERS }), cwd, onStderr: (text) => process.stderr.write(`[codex] ${text}`) });
try {
  await initialize(server);
  const started = await server.request("thread/start", accordThreadStartParams({ cwd }));
  const threadId = started.thread.id;
  rememberThread(threadId, "smoke");
  console.log("thread", threadId, "model", started.model, "effort", started.reasoningEffort, "path", started.thread.path);
  const { completed } = await runTurn(server, accordTurnStartParams({ threadId, text: "Reply with the single word OK. Marker M-SMOKE-1", model: started.model, effort: started.reasoningEffort }));
  console.log("turn status", completed.turn.status, completed.turn.error ?? "");
  for (const request of capturedRequests(proxy.outDir)) {
    console.log(request.name, "input items:", request.body.input?.length, "types:", request.body.input?.map((item) => item.type + (item.role ? `:${item.role}` : "")).join(","));
    console.log("keys:", Object.keys(request.body).join(","));
  }
} finally {
  await server.close();
  proxy.close();
}
