/**
 * CARD-3: what a member's CLI asks, answered on the phone. On the other side
 * is the desktop's own chat (its link to the server, its approval executor,
 * its Codex, Grok and Antigravity approval code). Only the CLI is played: it
 * asks in the shapes Codex's app-server, Grok and agy send, and what it gets
 * back is what is checked.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { homeScreen } from "./phone-driver/lockScreen.mjs";
import { asked, eventually, minutesAgo, stays, withPhone } from "./phone-suite.mjs";

const require = createRequire(import.meta.url);
const dist = (file) => require(path.resolve(import.meta.dirname, "../dist/main", file));
const { chatService, appliers, save } = dist("main/services/chat/test/cardFixtures.js");
const { chatParts } = dist("main/services/chat/test/chatParts.js");
const { toolPermissionActor } = dist("main/services/chat/test/permissionFixtures.js");
const { StorageService } = dist("main/services/storage.js");
const { ServerChatLink } = dist("main/services/serverChatLink.js");
const { prepareCodexApproval } = dist("main/services/codexApprovals.js");
const { MEMBER_CLI_CODEX_APPROVAL_TOOL, memberApprovalChoices } = dist("shared/memberApprovalChoices.js");
const { defaultChatAgentPermissions, normalizeChatAgentPermissions } = dist("shared/agentPermissions.js");

const CHAT = "conv-cli-approvals";
const member = (digit, handle, kind) => ({
  id: "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replaceAll("x", digit), handle, kind, roleConfigId: "software-engineer",
  permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions())
});
const CODEX = member("3", "codex", "codex-cli");
const GROK = member("4", "grok", "grok-cli");
const AGY = member("5", "agy", "gemini-cli");
const CLAUDE = member("6", "claude", "claude-code");

/** What each CLI sends, about something named `what`, and what its card must show besides the choices. */
const CLI_ASKS = [
  { from: CODEX, shows: (what) => `git push origin ${what}\nWorking directory: /tmp/scratch`, ask: (what) => ({ method: "item/commandExecution/requestApproval", params: {
    threadId: "codex-thread", turnId: "turn-1", itemId: "item-1", startedAtMs: 1, environmentId: null,
    command: `git push origin ${what}`, cwd: "/tmp/scratch", availableDecisions: ["accept", "acceptForSession", "decline", "cancel"]
  } }) },
  { from: GROK, ask: (what) => ({ method: "grok/session/request_permission", params: {
    sessionId: "s", toolCall: { toolCallId: "c1", kind: "execute", title: `Execute \`npm test ${what}\``, rawInput: { command: `npm test ${what}` } },
    options: [
      { optionId: "allow-always", name: "always allow", kind: "allow_always" },
      { optionId: "allow-once", name: "allow once", kind: "allow_once" },
      { optionId: "reject-once", name: "reject once", kind: "reject_once" }
    ]
  } }) },
  { from: GROK, shows: (what) => `# Plan\n1. Write ${what}.txt`, ask: (what) => ({ method: "grok/exit_plan_mode", params: { sessionId: "s", toolCallId: "c2", planContent: `# Plan\n1. Write ${what}.txt` } }) },
  { from: AGY, ask: (what) => ({ method: "antigravity/session/request_permission", params: {
    sessionId: "s",
    toolCall: {
      sessionUpdate: "tool_call", toolCallId: "call_1", status: "pending", name: "run_command", kind: "execute", title: `ls ${what}`,
      rawInput: { CommandLine: `ls ${what}`, Cwd: "/w", toolSummary: "List directory contents" }
    },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }]
  } }) }
];

/** Her computer, linked to the server, with the chat the members ask in. `codex` and `claude` put a CLI's question and give what the CLI gets back. */
async function startDesktop(hub, dir) {
  const storage = new StorageService({ dbPath: path.join(dir, "desktop.sqlite3") });
  const chat = chatService(storage, [], "desktop");
  const applies = appliers(storage, chat, hub.owner.originId, "desktop");
  chat.setCardAppliers(async () => applies);
  const link = new ServerChatLink({
    storage, chat, identity: async () => hub.owner, hubConfig: async () => ({ url: hub.base }), machineNames: async () => [], movesChats: true, log: () => undefined
  });
  const asking = new AbortController();
  const at = minutesAgo(5);
  await save(chat, {
    id: CHAT, title: "CLI approvals", kind: "chat", createdAt: at, updatedAt: at, findings: [],
    messages: [{ id: "ask", role: "user", content: "@codex @grok @agy go", createdAt: at, status: "done" }],
    metadata: { participants: [CODEX, GROK, AGY, CLAUDE], participantSessions: [], running: false, warnings: [] }
  });
  await link.start();
  let stopped;
  let requests = 100;
  return {
    async asksAsCodex(from, { method, params }) {
      const id = requests += 1;
      const session = {
        participantId: from.id, sessionId: `${from.handle}-session`, roleConfigId: from.roleConfigId, roleConfigVersion: 1, roleLabel: "Software engineer", roleInstructions: "",
        roleAppToolCapabilities: [], participantKind: from.kind, participantAgentMode: "default", participantPermissions: from.permissions, updatedAt: at
      };
      const answer = chatParts(chat).codexApprovals.requestCodexApprovalFromCli(await storage.getConversation(CHAT), from, session, `run-${id}`, "ask", {
        id, method, params, signal: asking.signal, responseDelivered: Promise.resolve({ turnActive: true })
      });
      answer.catch(() => undefined);
      return {
        answer,
        recorded: async () => (await storage.getConversation(CHAT)).metadata.pendingAppToolApprovals.find((entry) => entry.request?.requestId === id).status
      };
    },
    async asksAsClaude(tool, input, id) {
      const answer = chat.requestToolPermissionFromTool(toolPermissionActor(CLAUDE, await storage.getConversation(CHAT), `run-${id}`), { tool_name: tool, input, tool_use_id: `toolu_${id}` }, asking.signal);
      answer.catch(() => undefined);
      return answer;
    },
    stop: () => (stopped ??= (async () => {
      asking.abort();
      await link.stop();
      await chat.settleChatSaves();
    })())
  };
}

async function withDesktop(scenario) {
  const dir = await mkdtemp(path.join(tmpdir(), "aa-phone-cli-approvals-"));
  let desktop;
  try {
    await withPhone({
      ...homeScreen(),
      async seed(hub) {
        desktop = await startDesktop(hub, dir);
        await eventually(async () => assert.equal((await hub.storage.listConversations()).length, 1, "her computer has not brought the chat to the server yet"));
      }
    }, async (all) => {
      try {
        await all.phone.openChat("CLI approvals");
        await scenario({ ...all, desktop });
      } finally {
        await desktop.stop();
      }
    });
  } finally {
    await desktop?.stop();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

/** The CLI's own answer, or a failure that says what it waited for. */
async function answered(answer, what) {
  let timer;
  try {
    return await Promise.race([answer, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: the CLI got no answer`)), 20_000); })]);
  } finally {
    clearTimeout(timer);
  }
}

test("CARD-3: a question of Codex, Grok or Antigravity offers the CLI's own choices, and each of them reaches the CLI as from the desktop", () => withDesktop(async ({ phone, desktop }) => {
  let count = 0;
  for (const { from, ask, shows } of CLI_ASKS) {
    const { options } = prepareCodexApproval({ id: 1, ...ask("sample") }).request;
    for (const option of options) {
      const what = `case-${String(count += 1).padStart(2, "0")}`;
      const about = `${from.handle}, ${option.label}`;
      const question = ask(what);
      const prepared = prepareCodexApproval({ id: 1, ...question });
      const { answer, recorded } = await desktop.asksAsCodex(from, question);

      const card = await eventually(() => phone.cards.read(what));
      assert.deepEqual(card.answers.map((one) => [one.label, one.about]),
        memberApprovalChoices({ toolName: MEMBER_CLI_CODEX_APPROVAL_TOOL, request: prepared.request }).map((choice) => [choice.label, choice.detail]), `${about}: the CLI's choices, in its words and order`);
      if (shows) assert.equal(await phone.requests.read(what), shows(what), `${about}: what it asks for can be read first`);
      await phone.cards.pick(what, option.label);

      assert.deepEqual(await answered(answer, about), prepared.responseByOptionId.get(option.id), `${about}: the CLI gets what the desktop's card gives`);
      assert.equal(await recorded(), { approve: "approved", cancel: "cancelled", deny: "denied" }[option.outcome], about);
    }
  }
  // What reaches the CLI is spelled out once in Codex's own protocol and once in ACP's.
  const [codex, , , agy] = CLI_ASKS.map(({ ask }) => prepareCodexApproval({ id: 1, ...ask("sample") }).responseByOptionId);
  assert.deepEqual(codex.get("acceptForSession"), { decision: "acceptForSession" });
  assert.deepEqual(agy.get("deny"), { outcome: { outcome: "selected", optionId: "deny" } });
}));

test("CARD-3: a permission of Claude Code shows the whole request before it is allowed, and a tapped notification opens it and answers nothing", () => withDesktop(async ({ phone, hub, desktop }) => {
  const asks = [
    { tool: "Bash", input: { description: "Clean the cache", command: "cd /tmp/scratch &&\n  rm -rf ./build", timeout: 120000 }, shows: "cd /tmp/scratch &&\n  rm -rf ./build\ndescription: Clean the cache\ntimeout: 120000" },
    // Longer than a request keeps: the card says that there is more.
    { tool: "Write", input: { file_path: "/tmp/scratch/a.txt", content: "x".repeat(2_500) }, shows: `file_path: /tmp/scratch/a.txt\ncontent: ${"x".repeat(2_000)}...\n${"Cut here. The rest is not shown, but it is part of the request."}` },
    { tool: "Edit", input: { file_path: "/tmp/scratch/a.ts", old_string: "a", new_string: "b", replace_all: true }, shows: "file_path: /tmp/scratch/a.ts\nold_string: a\nnew_string: b\nreplace_all: true" },
    { tool: "mcp__mail__send", input: { to: ["a@example.com"], body: "Hi" }, shows: "to: [\n  \"a@example.com\"\n]\nbody: Hi" }
  ];
  for (const { tool, input, shows } of asks) {
    const answer = desktop.asksAsClaude(tool, input, tool);
    const use = `use ${tool}`;
    const card = await eventually(() => phone.cards.read(use));
    assert.equal(await phone.requests.read(use), shows, `${tool}: what it asks for is on the card`);
    assert.equal(card.says.split(use).length, 2, `${tool}: named once`);
    await phone.cards.pick(use, "Allow");
    assert.deepEqual(await answered(answer, tool), { behavior: "allow", updatedInput: input }, `${tool}: the CLI gets its own input back`);
  }

  await phone.goToChats();
  await phone.putAway();
  const refused = desktop.asksAsClaude("Bash", { command: "git push --force" }, "refused");
  await eventually(async () => assert.ok((await hub.storage.hubOps().openCards(CHAT)).some(({ state, card }) => state === "pending" && JSON.stringify(card).includes("git push --force")), "the question is not on the server yet"));
  const before = asked(hub, "card.answer").length;
  await phone.lockScreen.ring();
  await phone.lockScreen.tap("Approval needed in CLI approvals");
  await phone.shows("chat");
  await eventually(async () => assert.match((await phone.cards.opened())?.says ?? "", /git push --force/, "the tap opens the request"));
  assert.equal(await phone.requests.read("git push --force"), "git push --force");
  await stays(700, "an answer the tap itself gave would still be on its way", () => assert.equal(asked(hub, "card.answer").length, before));
  await phone.cards.pick("git push --force", "Deny");
  assert.equal((await answered(refused, "Deny")).behavior, "deny");
}));
