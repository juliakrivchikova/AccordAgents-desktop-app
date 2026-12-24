/**
 * A member's CLI approval answered on the phone, end to end: the built PWA in
 * a browser, paired with a real server, and the desktop's own chat (its card
 * link, its approval executor, its Codex/Grok/Antigravity approval code) on
 * the other side. The member's CLI is played by the test: it asks in exactly
 * the shapes Codex's app-server (`item/commandExecution/requestApproval`),
 * Grok (`session/request_permission`, `_x.ai/exit_plan_mode`) and agy
 * (`session/request_permission`) send, and what it gets back is what is
 * checked.
 *
 * Each choice the CLI offers is on the phone's card in its own words, and a
 * tap on it reaches the CLI as the same choice on the desktop's card would.
 *
 * A browser check, not the installed phone: it runs the files the phone runs,
 * under the same origin headers.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { attachApp, launchChrome, openChat, pairPage, serveMobileShell, sleep, startMobileHub, tempProfile } from "./mobile-hub-fixture.mjs";

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(import.meta.dirname, "..");
const dist = (relative) => path.join(repoRoot, "dist/main", relative);
const SITE_PORT = 8173;
const CDP_PORT = 9363;
const CONVERSATION = "conv-cli-approvals";
const AT = new Date(Date.UTC(2026, 11, 1, 9, 0)).toISOString();

const { chatService, appliers, save } = require(dist("main/services/chat/test/cardFixtures.js"));
const { chatParts } = require(dist("main/services/chat/test/chatParts.js"));
const { toolPermissionActor } = require(dist("main/services/chat/test/permissionFixtures.js"));
const { StorageService } = require(dist("main/services/storage.js"));
const { ServerChatLink } = require(dist("main/services/serverChatLink.js"));
const { prepareCodexApproval } = require(dist("main/services/codexApprovals.js"));
const { memberApprovalChoices } = require(dist("shared/memberApprovalChoices.js"));
const { defaultChatAgentPermissions, normalizeChatAgentPermissions } = require(dist("shared/agentPermissions.js"));

const member = (id, handle, kind) => ({
  id, handle, kind, roleConfigId: "software-engineer", permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
});
const CODEX = member("33333333-3333-4333-8333-333333333333", "codex", "codex-cli");
const GROK = member("44444444-4444-4444-8444-444444444444", "grok", "grok-cli");
const AGY = member("55555555-5555-4555-8555-555555555555", "agy", "gemini-cli");
const CLAUDE = member("66666666-6666-4666-8666-666666666666", "claude", "claude-code");

/** What each CLI asks, as it sends it. */
const codexCommand = () => ({
  method: "item/commandExecution/requestApproval",
  params: {
    threadId: "codex-thread", turnId: "turn-1", itemId: "item-1", startedAtMs: 1, environmentId: null,
    command: "git push origin main", cwd: "/tmp/scratch", availableDecisions: ["accept", "acceptForSession", "decline", "cancel"]
  }
});
const grokPermission = () => ({
  method: "grok/session/request_permission",
  params: {
    sessionId: "s",
    toolCall: { toolCallId: "c1", kind: "execute", title: "Execute `npm test`", rawInput: { command: "npm test" } },
    options: [
      { optionId: "allow-always", name: "always allow", kind: "allow_always" },
      { optionId: "allow-once", name: "allow once", kind: "allow_once" },
      { optionId: "reject-once", name: "reject once", kind: "reject_once" }
    ]
  }
});
const grokPlan = () => ({
  method: "grok/exit_plan_mode",
  params: { sessionId: "s", toolCallId: "c2", planContent: "# Plan\n1. Write hello.txt" }
});
const agyPermission = () => ({
  method: "antigravity/session/request_permission",
  params: {
    sessionId: "s",
    toolCall: {
      sessionUpdate: "tool_call", toolCallId: "call_1", status: "pending", name: "run_command", kind: "execute", title: "ls -la",
      rawInput: { CommandLine: "ls -la", Cwd: "/w", toolSummary: "List directory contents" }
    },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }]
  }
});

const ASKS = [
  { participant: CODEX, ask: codexCommand },
  { participant: GROK, ask: grokPermission },
  { participant: GROK, ask: grokPlan },
  { participant: AGY, ask: agyPermission }
];

/** What Claude Code asks through its permission prompt, and what the phone's
 *  card shows of it. */
const CLAUDE_ASKS = [
  {
    tool: "Bash",
    input: { description: "Clean the cache", command: "cd /tmp/scratch &&\n  rm -rf ./build", timeout: 120000 },
    shown: "cd /tmp/scratch &&\n  rm -rf ./build\ndescription: Clean the cache\ntimeout: 120000"
  },
  {
    // Longer than a request keeps: the card says that there is more.
    tool: "Write",
    input: { file_path: "/tmp/scratch/a.txt", content: "x".repeat(2_500) },
    shown: `file_path: /tmp/scratch/a.txt\ncontent: ${"x".repeat(2_000)}...\n[Cut here. The rest is not shown, but it is part of the request.]`
  },
  {
    tool: "Edit",
    input: { file_path: "/tmp/scratch/a.ts", old_string: "a", new_string: "b", replace_all: true },
    shown: "file_path: /tmp/scratch/a.ts\nold_string: a\nnew_string: b\nreplace_all: true"
  },
  {
    tool: "mcp__mail__send",
    input: { to: ["a@example.com"], body: "Hi" },
    shown: "to: [\n  \"a@example.com\"\n]\nbody: Hi"
  }
];

function session(participant) {
  return {
    participantId: participant.id, sessionId: `${participant.handle}-session`, roleConfigId: "software-engineer", roleConfigVersion: 1,
    roleLabel: "Software engineer", roleInstructions: "", roleAppToolCapabilities: [], participantKind: participant.kind,
    participantAgentMode: "default", participantPermissions: participant.permissions, updatedAt: AT
  };
}

async function within(promise, ms, what) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: no answer in ${ms} ms`)), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

test("a CLI's approval on the phone shows what it asks for, and each choice reaches Codex, Grok, Antigravity and Claude Code as the desktop's would", { timeout: 300_000 }, async () => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ port: SITE_PORT, hubOrigins: [hub.base] });
  const profile = await tempProfile("aa-mobile-cli-approval-");
  const dir = await mkdtemp(path.join(tmpdir(), "aa-cli-approval-desktop-"));
  const storage = new StorageService({ dbPath: path.join(dir, "desktop.sqlite3") });
  const turns = [];
  // Closes Claude Code's calls still waiting, so a failed check ends the test.
  const claudeCalls = new AbortController();
  const chat = chatService(storage, turns, "desktop");
  const desktopAppliers = appliers(storage, chat, hub.owner.originId, "desktop");
  chat.setCardAppliers(async () => desktopAppliers);
  const link = new ServerChatLink({
    storage, chat, identity: async () => hub.owner, hubConfig: async () => ({ url: hub.base }), machineNames: async () => [], movesChats: true, log: () => undefined
  });
  const chrome = launchChrome({ port: CDP_PORT, profile, url: `${site.origin}/`, width: 430, height: 860 });
  let app;
  try {
    await save(chat, {
      id: CONVERSATION, title: "CLI approvals", kind: "chat", createdAt: AT, updatedAt: AT, findings: [],
      messages: [
        { id: "start", role: "system", content: "Chat started.", createdAt: AT, status: "done" },
        { id: "ask", role: "user", content: "@codex @grok @agy go", createdAt: AT, status: "done" }
      ],
      metadata: { participants: [CODEX, GROK, AGY, CLAUDE], participantSessions: [], running: false, warnings: [] }
    });
    await link.start();
    app = await attachApp({ port: CDP_PORT });
    await pairPage(app, { hub, siteOrigin: site.origin });
    await openChat(app, CONVERSATION);

    // Every choice of every card, one card per choice.
    const cases = [];
    for (const { participant, ask } of ASKS) {
      const sample = ask();
      const offered = prepareCodexApproval({ id: 1, ...sample }).request.options;
      for (const option of offered) cases.push({ participant, ask, optionId: option.id, label: option.label });
    }
    let requestId = 100;
    for (const item of cases) {
      const { method, params } = item.ask();
      const id = requestId += 1;
      const conversation = await storage.getConversation(CONVERSATION);
      const decision = chatParts(chat).codexApprovals.requestCodexApprovalFromCli(conversation, item.participant, session(item.participant), `run-${id}`, "ask", {
        id, method, params, signal: new AbortController().signal, responseDelivered: Promise.resolve({ turnActive: true })
      });
      void decision.catch(() => undefined);
      let approval;
      for (let i = 0; i < 100 && !approval; i += 1) {
        const stored = await storage.getConversation(CONVERSATION);
        approval = (stored.metadata.pendingAppToolApprovals ?? []).find((entry) => entry.request?.requestId === id);
        if (!approval) await sleep(100);
      }
      assert.ok(approval, `${method}: the desktop raised no card`);
      const what = `${item.participant.handle} ${method} "${item.label}"`;
      const choices = memberApprovalChoices(approval);
      // The option's words; what it allows beyond this once is its second line.
      const buttons = `[...document.querySelectorAll('[data-card-id="${approval.id}"] .control-card-option')].map((button) => button.firstChild.textContent)`;
      await app.waitFor(`${buttons}.length > 0`, `${what}: the card on the phone`, 30_000);
      // The CLI's own choices, in its words and order.
      assert.deepEqual(await app.evaluate(buttons), choices.map((choice) => choice.label), `${what}: the phone offers the CLI's choices`);
      // What it asks for, as the desktop card lists it: Grok's plan, Codex's
      // working directory.
      const details = await app.evaluate(`document.querySelector('[data-card-id="${approval.id}"] .control-card-details')?.textContent ?? null`);
      if (method === "grok/exit_plan_mode") assert.equal(details, "# Plan\n1. Write hello.txt", `${what}: the plan is shown`);
      if (method === "item/commandExecution/requestApproval") assert.equal(details, "Working directory: /tmp/scratch", `${what}: its facts are shown`);

      await app.evaluate(`[...document.querySelectorAll('[data-card-id="${approval.id}"] .control-card-option')].find((button) => button.firstChild.textContent === ${JSON.stringify(item.label)}).click()`);
      const expected = prepareCodexApproval({ id, method, params }).responseByOptionId.get(item.optionId);
      assert.deepEqual(await within(decision, 20_000, what), expected, `${what}: the CLI gets the answer the desktop's card gives`);
      const answered = (await storage.getConversation(CONVERSATION)).metadata.pendingAppToolApprovals.find((entry) => entry.id === approval.id);
      const outcome = approval.request.options.find((option) => option.id === item.optionId).outcome;
      assert.equal(answered.status, outcome === "approve" ? "approved" : outcome === "cancel" ? "cancelled" : "denied", `${what}: recorded on the desktop`);
    }
    // Claude Code's permission: its card's words name only the tool, so what
    // it would run is on the card, whole, before it is allowed (2026-12-24).
    for (const { tool, input, shown } of CLAUDE_ASKS) {
      const actor = toolPermissionActor(CLAUDE, await storage.getConversation(CONVERSATION), `run-claude-${tool}`);
      const decision = chat.requestToolPermissionFromTool(actor, { tool_name: tool, input, tool_use_id: `toolu_${tool}` }, claudeCalls.signal);
      void decision.catch(() => undefined);
      const card = `[...document.querySelectorAll('.control-card')].find((node) => node.querySelector(".control-card-title")?.textContent === ${JSON.stringify(`Use ${tool}`)} && node.querySelector(".control-card-option"))`;
      await app.waitFor(`Boolean(${card})`, `${tool}: the card on the phone`, 30_000);
      const drawn = await app.evaluate(`(() => { const card = ${card};
        return { details: card.querySelector(".control-card-details")?.textContent ?? null, words: card.innerText.split(${JSON.stringify(`Use ${tool}`)}).length - 1 }; })()`);
      assert.deepEqual(drawn, { details: shown, words: 1 }, `${tool}: what it asks for is shown, its tool named once`);
      await app.evaluate(`${card}.querySelector('[data-option-id="allow"]').click()`);
      assert.deepEqual(await within(decision, 20_000, tool), { behavior: "allow", updatedInput: input }, `${tool}: the CLI gets its own input back`);
    }
    // A tapped notification: a CLI's approval is read with what it asks for
    // before it is answered, so the tap opens its chat on the whole card.
    {
      const { method, params } = codexCommand();
      const id = requestId += 1;
      const decision = chatParts(chat).codexApprovals.requestCodexApprovalFromCli(await storage.getConversation(CONVERSATION), CODEX, session(CODEX), `run-${id}`, "ask", {
        id, method, params, signal: new AbortController().signal, responseDelivered: Promise.resolve({ turnActive: true })
      });
      void decision.catch(() => undefined);
      let approval;
      for (let i = 0; i < 100 && !approval; i += 1) {
        approval = ((await storage.getConversation(CONVERSATION)).metadata.pendingAppToolApprovals ?? []).find((entry) => entry.request?.requestId === id);
        if (!approval) await sleep(100);
      }
      await app.waitFor(`Boolean(document.querySelector('[data-card-id="${approval.id}"]'))`, "the card in the chat", 30_000);
      await app.evaluate(`document.getElementById("back-to-chats").click()`);
      await app.waitFor(`!document.getElementById("timeline-screen").classList.contains("is-active")`, "back home", 20_000);
      await app.evaluate(`globalThis.AccordAgentsMobile.openChatFromNotification({ conversationId: ${JSON.stringify(CONVERSATION)} })`);
      await app.waitFor(`(document.querySelector('#timeline-screen.is-active [data-card-id="${approval.id}"].control-card')?.innerText || "").includes("Working directory: /tmp/scratch")`,
        "the tap opens the whole card in its chat", 20_000);
    }
    // In Codex's own protocol, and in ACP's.
    assert.deepEqual(prepareCodexApproval({ id: 1, ...codexCommand() }).responseByOptionId.get("acceptForSession"), { decision: "acceptForSession" });
    assert.deepEqual(prepareCodexApproval({ id: 1, ...agyPermission() }).responseByOptionId.get("deny"), { outcome: { outcome: "selected", optionId: "deny" } });
  } finally {
    claudeCalls.abort();
    app?.close();
    chrome.kill("SIGKILL");
    await link.stop();
    await chat.settleChatSaves();
    await site.close();
    await hub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
