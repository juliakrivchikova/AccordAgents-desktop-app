// Step 0 / Antigravity over ACP (User's own sign-in, as AccordAgents launches it, plus the recording
// proxy via CCPA): `session/load` of a session, recording what agy replays (its supported way to read a
// session's history), then optionally one real prompt (PROMPT) on MODEL. Prints a summary of the replay:
// each update kind in order with the markers M-... it carries.
// Env: SESSION (required), LABEL, CCPA, MODEL, PROMPT, METHOD (session/load | session/resume).
import { mkdirSync, appendFileSync } from "node:fs";
import { startAcp, initialize } from "./acpClient.mjs";

const sessionId = process.env.SESSION;
const label = process.env.LABEL ?? "acp-load";
const work = process.env.WORK ?? `/tmp/provider-switch-step0/antigravity/ws-${label}`;
const logPath = `/tmp/provider-switch-step0/antigravity/${label}.jsonl`;
const marker = /M-[A-Z]+-\d+-[A-Z0-9]{4}/g;
mkdirSync(work, { recursive: true });
const endpoint = process.env.CCPA ? [`--cloud_code_endpoint=${process.env.CCPA}`] : [];
const acp = startAcp({
  args: [...endpoint, "--dangerously-skip-permissions", "--add-dir", work],
  cwd: work,
  log: (entry) => appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
});

function summarize(updates) {
  return updates.map((update) => {
    const kind = update.sessionUpdate;
    const text = JSON.stringify(update);
    const markers = [...new Set(text.match(marker) ?? [])];
    const extra = kind === "tool_call" || kind === "tool_call_update"
      ? ` ${update.name ?? update.title ?? ""} id=${update.toolCallId} status=${update.status ?? ""}`
      : kind?.endsWith("_chunk") ? ` ${update.content?.type}` : "";
    return `${kind}${extra} ${markers.join(",")}`;
  });
}

try {
  await initialize(acp);
  const before = acp.notifications.length;
  const method = process.env.METHOD ?? "session/load";
  const loaded = await acp.request(method, { sessionId, cwd: work, mcpServers: [] }, 120000);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const replay = acp.notifications.slice(before).map((message) => message.params?.update).filter(Boolean);
  console.log(JSON.stringify({ method, loaded: Object.keys(loaded ?? {}), replayed: replay.length }));
  for (const line of summarize(replay)) console.log(`  ${line}`);
  if (process.env.MODEL) await acp.request("session/set_model", { sessionId, modelId: process.env.MODEL });
  if (process.env.PROMPT) {
    const start = acp.notifications.length;
    const result = await acp.request("session/prompt", { sessionId, prompt: [{ type: "text", text: process.env.PROMPT }] }, 600000);
    const updates = acp.notifications.slice(start).map((message) => message.params?.update).filter(Boolean);
    const text = updates.filter((update) => update.sessionUpdate === "agent_message_chunk").map((update) => update.content?.text ?? "").join("");
    console.log(JSON.stringify({ prompt: "sent", stop: result?.stopReason, answer: text.slice(0, 600) }));
  }
} catch (error) {
  console.log(JSON.stringify({ error: String(error.message), code: error.code, data: error.data }));
} finally {
  await acp.close();
}
