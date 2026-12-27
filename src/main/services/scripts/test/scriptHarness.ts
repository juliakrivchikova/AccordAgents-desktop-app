import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type test from "node:test";
import { AppMcpService } from "../../appMcp";
import { ScriptService, type ScriptChatGateway, type ScriptServiceOptions } from "../../scripts";
import { ChatScripts } from "../../scriptHosts";
import { ScriptSecretStore, ScriptStore } from "../../scriptStore";
import type { ChatScriptChangeRequest } from "../../../../shared/scripts";

// The scheduled scripts' test harness: a service on a temporary folder with a
// real script API, the chat it posts to, and helpers to approve and wait.

export interface Posted {
  followUpOf?: { requestMessageId: string; participantId: string };
  conversationId: string;
  scriptName: string;
  content: string;
  participantIds: string[];
}

export const plainCipher = {
  isEncryptionAvailable: () => false,
  encryptString: (plain: string) => Buffer.from(plain, "utf8"),
  decryptString: (cipher: Buffer) => cipher.toString("utf8")
};

export async function harness(t: test.TestContext, extra: Partial<ScriptServiceOptions> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "accord-scripts-"));
  const appMcp = new AppMcpService();
  await appMcp.start();
  const posted: Posted[] = [];
  const participants: Array<{ id: string; handle: string; runsHere?: boolean }> = [{ id: "p-taylor", handle: "taylor" }, { id: "p-drew", handle: "drew", runsHere: false }];
  const chat: ScriptChatGateway = {
    describeChat: async (chatId) => chatId === "chat-1"
      ? { id: "chat-1", title: "Alerts", archived: false, participants: participants.map((item) => ({ ...item })) }
      : undefined,
    postScriptMessage: async (input) => {
      posted.push({ conversationId: input.conversationId, scriptName: input.scriptName, content: input.content, participantIds: input.participantIds,
        ...(input.followUpOf ? { followUpOf: input.followUpOf } : {}) });
      return { messageId: `m-${posted.length}` };
    }
  };
  const store = new ScriptStore(path.join(root, "scripts"));
  const secrets = new ScriptSecretStore(path.join(root, "script-secrets.json"), plainCipher);
  const service = new ScriptService({
    store,
    secrets,
    hostId: "desktop",
    hostLabel: "This Mac",
    hostPhrase: "this Mac",
    platform: "darwin",
    tokens: appMcp,
    chat,
    node: { command: process.execPath, env: {} },
    tickMs: 60_000,
    ...extra
  });
  appMcp.setScriptApiHandler((context, _route, body) => service.postFromScript(context, body));
  t.after(async () => {
    await service.stop();
    await appMcp.stop();
    await rm(root, { recursive: true, force: true });
  });
  /** The chat's tasks as its members work with them; nothing on other computers. */
  const chatScripts = new ChatScripts(service, async () => ({ scripts: [], unread: [] }));
  return { root, appMcp, posted, store, secrets, service, participants, chatScripts };
}

export const POSTER = `
const res = await fetch(process.env.ACCORD_API_URL + "/messages", {
  method: "POST",
  headers: { Authorization: "Bearer " + process.env.ACCORD_SCRIPT_TOKEN, "Content-Type": "application/json" },
  body: JSON.stringify({ chatId: "chat-1", text: "@taylor alert " + (process.env.ALERT_KEY ?? "none"), mentions: ["@taylor"], idempotencyKey: process.env.IDEMPOTENCY ?? undefined })
});
const body = await res.json();
console.log("status", body.status ?? body.error);
console.log("env", Object.keys(process.env).sort().join(","));
console.log("secret is", process.env.ALERT_KEY);
console.log("key length", (process.env.ALERT_KEY ?? "").length);
if (!body.ok) process.exit(3);
`;

export async function approvedScript(
  h: Awaited<ReturnType<typeof harness>>,
  overrides: Record<string, unknown> = {},
  secrets: Record<string, string> = { ALERT_KEY: "sekret-value-123" }
): Promise<ChatScriptChangeRequest> {
  const proposal = await h.service.proposeChange({
    conversationId: "chat-1",
    requesterParticipantId: "p-taylor",
    requesterLabel: "@taylor",
    request: {
      op: "create",
      name: "Alert watcher",
      description: "Posts alerts.",
      runtime: "node",
      files: [{ path: "watch.mjs", content: POSTER }],
      schedule: { kind: "interval", everySeconds: 3600 },
      secretNames: Object.keys(secrets),
      members: ["@taylor"],
      maxWakeupsPerHour: 6,
      ...overrides
    }
  });
  assert.equal(proposal.kind, "approval");
  if (proposal.kind !== "approval") throw new Error("unreachable");
  for (const [name, value] of Object.entries(secrets)) {
    await h.service.setSecret(proposal.request.scriptId, name, value);
  }
  await h.service.applyApproved(proposal.request);
  return proposal.request;
}

export async function waitFor<T>(probe: () => Promise<T | undefined>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export async function finishedRuns(h: Awaited<ReturnType<typeof harness>>, scriptId: string, count = 1) {
  return waitFor(async () => {
    const runs = await h.service.runs(scriptId);
    const done = runs.filter((row) => row.status !== "skipped" && row.status !== "missed");
    const total = done.reduce((sum, row) => sum + row.count, 0);
    return total >= count && !(await h.service.summary(scriptId)).running ? runs : undefined;
  });
}
