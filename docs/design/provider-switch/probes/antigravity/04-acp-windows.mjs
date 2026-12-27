// Step 0 / Antigravity over ACP on the User's own sign-in, as AccordAgents launches it (`agy acp`), with
// only `--cloud_code_endpoint` pointed at the local pass-through proxy (cloudCodeProxy.mjs, started by the
// caller). No model call: session/new, then for each model agy offers session/set_model and agy's own
// `/usage` (agy 1.5.31+: "live session context usage ... without making a model call"); records the
// window agy reports in usage_update.size. Prints the session id so the caller can delete it.
import { mkdirSync, appendFileSync } from "node:fs";
import { startAcp, initialize } from "./acpClient.mjs";

const work = "/tmp/provider-switch-step0/antigravity/ws-acp-windows";
const logPath = "/tmp/provider-switch-step0/antigravity/acp-windows.jsonl";
mkdirSync(work, { recursive: true });
const endpoint = process.env.CCPA ? [`--cloud_code_endpoint=${process.env.CCPA}`] : [];
const acp = startAcp({ args: [...endpoint, "--add-dir", work], cwd: work, log: (entry) => appendFileSync(logPath, `${JSON.stringify(entry)}\n`) });
const sizes = [];
acp.onNotification((message) => {
  const update = message.params?.update;
  if (update?.sessionUpdate === "usage_update") sizes.push({ size: update.size, used: update.used });
});
try {
  await initialize(acp);
  const session = await acp.request("session/new", { cwd: work, mcpServers: [] });
  console.log(JSON.stringify({ sessionId: session.sessionId, currentModelId: session.models?.currentModelId }));
  const models = session.models?.availableModels ?? [];
  for (const model of models) {
    try {
      await acp.request("session/set_model", { sessionId: session.sessionId, modelId: model.modelId });
      sizes.length = 0;
      const texts = [];
      const listener = (message) => {
        const update = message.params?.update;
        if (update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") texts.push(update.content.text);
      };
      acp.onNotification(listener);
      const result = await acp.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: "/usage" }] }, 60000);
      console.log(JSON.stringify({ model: model.modelId, name: model.name, stop: result?.stopReason, usage: sizes.at(-1), usageText: texts.join("").replace(/\s+/g, " ").slice(0, 600) }));
    } catch (error) {
      console.log(JSON.stringify({ model: model.modelId, error: String(error.message) }));
    }
  }
} finally {
  await acp.close();
}
