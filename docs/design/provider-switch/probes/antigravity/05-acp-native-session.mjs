// Step 0 / Antigravity over ACP on the User's own sign-in, launched as AccordAgents launches it
// (`agy acp --dangerously-skip-permissions --add-dir <ws>`, session/new, set_mode, set_model), plus only
// `--cloud_code_endpoint` = the local pass-through proxy (cloudCodeProxy.mjs, started by the caller) so the
// model requests are recorded. A short synthetic session with real model turns: APP block + user text,
// two parallel read_file calls (one file missing), agy's ask_question answered by the next prompt, an
// image prompt block, agy's `/usage` and `/context`, its `/compact`, and one turn after it.
// Env: MODEL (default claude-sonnet-5-5-low), CCPA (proxy URL), ONLY_FIRST=1 (one turn only).
import { mkdirSync, appendFileSync, writeFileSync, readFileSync } from "node:fs";
import { startAcp, initialize } from "./acpClient.mjs";

const label = process.env.LABEL ?? "acp-native";
const work = `/tmp/provider-switch-step0/antigravity/ws-${label}`;
const logPath = `/tmp/provider-switch-step0/antigravity/${label}.jsonl`;
const model = process.env.MODEL ?? "claude-sonnet-5-5-low";
mkdirSync(work, { recursive: true });
writeFileSync(`${work}/alpha-M-ARG-1-T5N6.txt`, "alpha contents line one. Marker M-RESULT-1-C6L4\n");
const image = readFileSync(new URL("../probe-image.png", import.meta.url)).toString("base64");
const endpoint = process.env.CCPA ? [`--cloud_code_endpoint=${process.env.CCPA}`] : [];
const acp = startAcp({
  args: [...endpoint, "--dangerously-skip-permissions", "--add-dir", work],
  cwd: work,
  log: (entry) => appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`),
  onRequest: (message) => {
    const options = message.params?.options ?? [];
    const allow = options.find((option) => /allow/i.test(option.kind ?? option.optionId ?? "")) ?? options[0];
    return allow ? { outcome: { outcome: "selected", optionId: allow.optionId } } : { outcome: { outcome: "cancelled" } };
  }
});

const texts = [];
acp.onNotification((message) => {
  const update = message.params?.update;
  if (update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") texts.push(update.content.text);
});

async function prompt(sessionId, blocks, name) {
  texts.length = 0;
  const result = await acp.request("session/prompt", { sessionId, prompt: blocks }, 600000);
  const usage = acp.notifications.filter((message) => message.params?.update?.sessionUpdate === "usage_update").at(-1)?.params?.update;
  console.log(JSON.stringify({ turn: name, stop: result?.stopReason, usage: usage ? { size: usage.size, used: usage.used } : undefined, text: texts.join("").slice(0, 400) }));
  return result;
}

try {
  await initialize(acp);
  const session = await acp.request("session/new", { cwd: work, mcpServers: [] });
  const sessionId = session.sessionId;
  appendFileSync("/tmp/provider-switch-step0/antigravity/created-sessions.txt", `${sessionId} ${label} (user store)\n`);
  console.log(JSON.stringify({ sessionId }));
  await acp.request("session/set_mode", { sessionId, modeId: "default" });
  await acp.request("session/set_model", { sessionId, modelId: model });
  await prompt(sessionId, [{ type: "text", text: [
    "<<<APP 1a2b3c4d>>>", "App note seen by the member. Marker M-APP-1-Q7X2", "<<<END APP 1a2b3c4d>>>",
    "Please look at two files and tell me what is in them. Marker M-USER-1-K9F3",
    `Call read_file on both files in ONE response, in parallel: ${work}/alpha-M-ARG-1-T5N6.txt and ${work}/beta-M-ARG-2-J8R1.txt (the second one does not exist).`,
    "After you get both results, call ask_question once with the question \"Which file should I open next? Marker M-QUESTION-1-H2B7\" and the options \"gamma M-OPTION-1-R3E5\" and \"delta M-OPTION-2-V8M1\". Do nothing else."
  ].join("\n") }], "files+question");
  if (process.env.ONLY_FIRST !== "1") {
    await prompt(sessionId, [{ type: "text", text: "delta. Marker M-ANSWER-1-Y5K8. Now reply in one short sentence what alpha contains and that beta is missing, and include the marker M-ASSIST-2-N1Q6." }], "answer");
    await prompt(sessionId, [
      { type: "text", text: "Here is a picture too. Marker M-USER-2-D4S3. Say its color in one short sentence and include the marker M-ASSIST-3-G9U2." },
      { type: "image", mimeType: "image/png", data: image }
    ], "image");
    await prompt(sessionId, [{ type: "text", text: "/usage" }], "usage-before-compact");
    await prompt(sessionId, [{ type: "text", text: "/context" }], "context-before-compact");
    await prompt(sessionId, [{ type: "text", text: "/compact" }], "compact");
    await prompt(sessionId, [{ type: "text", text: "/usage" }], "usage-after-compact");
    await prompt(sessionId, [{ type: "text", text: "Reply with one word: done. Marker M-USER-4-C5K1" }], "after-compact");
  }
} finally {
  await acp.close();
}
