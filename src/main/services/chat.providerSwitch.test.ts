import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { DEFAULT_CHAT_PROMPT_CONTEXT } from "../../shared/chatPromptContext";
import {
  SESSION_SNAPSHOT_FORMAT,
  type ChatParticipant,
  type ChatParticipantSession,
  type ChatProviderKind,
  type ChatRoleConfig,
  type Conversation,
  type SessionInsertsMode,
  type SessionInsertsSummary,
  type SessionUnknownKind,
  type SessionSnapshot,
  type SessionSnapshotItem
} from "../../shared/types";
import { isChatMessageHiddenFromTimeline } from "../../shared/chatTimelineVisibility";
import { appSentence, setActiveLocale, t as translate } from "../../shared/i18n";
import { memberProviderAt } from "../../shared/providerSwitch";
import { sessionsViewNames, sessionsViewText } from "../../shared/sessionsViewText";
import { ChatService } from "./chat";
import { chatParticipants, syncParticipantFromSavedConfig } from "./chat/members/identity";
import { importNoticeText } from "./chat/conversations/chatImports";
import { providerRestoreLine, providerSwitchLine } from "./chat/members/providerSwitch";
import { providerSwitchedNote } from "./chat/sessions/forkNotes";
import { chatParts } from "./chat/test/chatParts";
import { oldChat, REVIEWER, sessionRecord, sessionsOf, testService, waitFor } from "./chat/test/forkFixtures";
import type { TranscriptAdapter, TranscriptExportInput, TranscriptImportInput, TranscriptLocation } from "./cliAgents/transcripts/types";

const NOW = "2026-12-18T08:00:00.000Z";
const ROLE: ChatRoleConfig = { id: "engineer", label: "Engineer", instructions: "Answer directly.", version: 1, updatedAt: NOW };
const CLAUDE_VERSION = "2.1.337";
const OTHER_CLI_VERSION = "0.177.4";

const SESSION: SessionSnapshotItem[] = [
  { type: "message", role: "user", parts: [{ type: "text", text: "remember PELICAN-42" }] },
  { type: "reasoning", provider: "codex-cli", native: { encrypted_content: "opaque" } },
  { type: "tool_call", id: "call_1", name: "shell", arguments: "{\"cmd\":\"ls\"}" },
  { type: "tool_result", callId: "call_1", content: [{ type: "text", text: "a.ts" }] },
  { type: "message", role: "assistant", parts: [{ type: "text", text: "OK" }] }
];

test("a member's session moves whole to another provider: the member stays itself, its old provider is kept for its earlier replies", async () => {
  const fixture = switchFixture();
  const { service, storage, adapters, closed } = fixture;
  const before = storage.current.metadata.participants[0] as ChatParticipant;

  const check = await service.providerSwitches.check({ conversationId: "chat-switch", participantId: before.id, targets: [
    { kind: "claude-code", model: "opus" }, { kind: "claude-code", model: "claude-sonnet-4-5" }, { kind: "claude-code", model: "no-such-model" }
  ] });
  assert.equal(check.generation, 0);
  assert.equal(check.source, undefined);
  assert.deepEqual(check.verdicts.map((item) => item.verdict.available), [true, true, false]);
  assert.equal(check.verdicts[2].verdict.reason, "limit-unknown", "a window not known: not offered");

  const connection = `chat-switch:${before.id}`;
  chatParts(service).appMcpGrants.appMcpConnections.set(connection, { url: "http://127.0.0.1:1", token: "of-codex" });
  const operationId = "op-1";
  const request = { conversationId: "chat-switch", participantId: before.id, operationId, expectedGeneration: 0, target: { kind: "claude-code" as const, model: "opus" } };
  const [first, again] = await Promise.all([service.providerSwitches.switchProvider(request), service.providerSwitches.switchProvider(request)]);
  assert.equal(first, again, "a repeated request gets the first one's outcome");
  assert.equal(adapters["claude-code"].imports.length, 1, "and is not done twice");

  const given = adapters["claude-code"].imports[0];
  assert.deepEqual(given.snapshot.items, SESSION.filter((item) => item.type !== "reasoning"), "the whole session, without Codex's reasoning");
  assert.equal(given.model, "opus");
  assert.ok(given.env.PATH, "the import runs in the environment the member's turns run in: its CLI is found on that PATH");

  const member = storage.current.metadata.participants[0] as ChatParticipant;
  assert.equal(member.id, before.id);
  assert.equal(member.handle, "admin");
  assert.equal(member.kind, "claude-code");
  assert.equal(member.model, "opus");
  assert.equal(member.providerGeneration, 1);
  assert.equal(member.permissions?.codexPlanMode, undefined, "Codex's own Plan mode stays with Codex");
  assert.deepEqual(member.providerHistory?.map((span) => ({ kind: span.kind, model: span.model })), [{ kind: "codex-cli", model: "gpt-6.3-astra" }]);

  const session = (storage.current.metadata.participantSessions as ChatParticipantSession[]).find((item) => item.participantId === member.id)!;
  assert.equal(session.sessionId, "claude-new-1");
  assert.equal(session.participantKind, "claude-code");
  assert.equal(session.importIntroPending, true, "its first turn there is told it in full");
  assert.deepEqual({ kind: session.providerSwitchedFrom?.kind, model: session.providerSwitchedFrom?.model }, { kind: "codex-cli", model: "gpt-6.3-astra" });
  assert.equal(session.lastSyncedMessageId, "m-9", "it goes on from where the chat reached it");
  assert.equal(storage.current.messages.at(-1)?.content, "@admin: Codex (gpt-6.3-astra) → Claude Code (opus), moved ~1k tokens");
  assert.equal(isChatMessageHiddenFromTimeline(storage.current.messages.at(-1)!), false, "the User sees the line");
  assert.deepEqual(storage.current.messages.at(-1)?.metadata?.providerSwitch, { participantId: before.id }, "and in the sessions view, in that member's session");
  const line = storage.current.messages.at(-1)!.content;
  assert.equal(sessionsViewText(line, sessionsViewNames("admin", [])), "Codex (gpt-6.3-astra) → Claude Code (opus), moved ~1k tokens", "the sessions view names the main session by nothing");
  assert.equal(sessionsViewText(line, sessionsViewNames("lead", [["admin", "Check the server logs"]])), "“Check the server logs”: Codex (gpt-6.3-astra) → Claude Code (opus), moved ~1k tokens");
  assert.deepEqual(closed, [{ conversationId: "chat-switch", participantId: before.id }], "its old process would answer from the old session");
  assert.equal(chatParts(service).appMcpGrants.appMcpConnections.has(connection), false, "nor does its new process get the old one's app tool connection");
  assert.deepEqual(adapters["claude-code"].discarded, []);

  await assert.rejects(service.providerSwitches.switchProvider({ ...request, operationId: "op-2" }), /@admin changed meanwhile/, "a menu opened before the switch is stale");
});

test("a message the chat got while the session was being moved stays", async () => {
  const fixture = switchFixture();
  fixture.adapters["claude-code"].duringImport = () => {
    fixture.storage.current.messages.push({ id: "during", role: "user", content: "Meanwhile.", createdAt: NOW, status: "done" });
  };
  await fixture.service.providerSwitches.switchProvider(fixture.request());
  assert.ok(fixture.storage.current.messages.some((message: { id: string }) => message.id === "during"));
  assert.equal((fixture.storage.current.metadata.participants[0] as ChatParticipant).kind, "claude-code");
});

test("a new session that does not read back the same is thrown away, and the member is not changed", async () => {
  const fixture = switchFixture();
  fixture.adapters["claude-code"].readBack = (snapshot) => ({ ...snapshot, items: snapshot.items.slice(0, -1) });
  await assert.rejects(fixture.service.providerSwitches.switchProvider(fixture.request()), /did not match the old one \(item 4\)\. Nothing was changed\./);
  assert.deepEqual(fixture.adapters["claude-code"].discarded, ["claude-new-1"]);
  const member = fixture.storage.current.metadata.participants[0] as ChatParticipant;
  assert.equal(member.kind, "codex-cli");
  assert.equal(member.providerGeneration, undefined);
  assert.equal((fixture.storage.current.metadata.participantSessions as ChatParticipantSession[])[0].sessionId, "codex-1");
});

test("not switched, and nothing written: a busy member, a stale menu, the same provider, a session too large, a CLI version not checked", async () => {
  const busy = switchFixture();
  busy.storage.current.messages.push({ id: "pending", role: "participant", participantId: "codex-admin", content: "", createdAt: NOW, status: "pending", metadata: { runId: "run" } });
  busy.storage.current.metadata = { ...busy.storage.current.metadata, running: true, runId: "run", activeRunIds: ["run"] };
  chatParts(busy.service).activeRuns.rememberActiveChatRun("chat-switch", "run");
  await assert.rejects(busy.service.providerSwitches.switchProvider(busy.request()), /@admin is busy\. Switch its provider when it is done\./);
  const busyOffer = await busy.service.providerSwitches.check({ conversationId: "chat-switch", participantId: "codex-admin", targets: [{ kind: "claude-code", model: "opus" }] });
  assert.deepEqual(busyOffer.source, { code: "busy" }, "its CLI may still be writing the session: not read now");

  const tasks = switchFixture();
  chatParts(tasks.service).backgroundTasks.memberBackgroundTasks.set("chat-switch", new Map([["codex-admin", { source: "local", tasks: [{ label: "npm run dev" }] }]]));
  await assert.rejects(tasks.service.providerSwitches.switchProvider(tasks.request()), /has background tasks running/);

  const stale = switchFixture();
  await assert.rejects(stale.service.providerSwitches.switchProvider({ ...stale.request(), expectedGeneration: 3 }), /changed meanwhile/);

  const same = switchFixture();
  await assert.rejects(same.service.providerSwitches.switchProvider({ ...same.request(), target: { kind: "codex-cli", model: "gpt-6.3" } }), /already runs on this provider/);

  const large = switchFixture([{ type: "message", role: "user", parts: [{ type: "text", text: "x".repeat(100_000) }] }]);
  const verdict = (await large.service.providerSwitches.check({ conversationId: "chat-switch", participantId: "codex-admin", targets: [{ kind: "claude-code", model: "claude-sonnet-4-5" }] })).verdicts[0].verdict;
  assert.deepEqual({ available: verdict.available, reason: verdict.reason, limit: verdict.limitTokens }, { available: false, reason: "too-large", limit: 167_000 });
  await assert.rejects(large.service.providerSwitches.switchProvider({ ...large.request(), target: { kind: "claude-code", model: "claude-sonnet-4-5" } }),
    /Needs up to ~\d+k tokens; 167k fit before it compacts/);

  const offerOf = async (fixture: ReturnType<typeof switchFixture>) => (await fixture.service.providerSwitches.check({ conversationId: "chat-switch", participantId: "codex-admin", targets: [{ kind: "claude-code", model: "opus" }] })).verdicts[0].verdict;
  assert.equal((await offerOf(switchFixture(SESSION, "2.0.1"))).available, true, "a CLI version of its own is no reason");
  const changed = switchFixture();
  assert.equal((await offerOf(changed)).available, true);
  changed.adapters["claude-code"].formatChanged = async () => "Claude Code 2.0.1 writes its user records without parentUuid as the app writes it.";
  await assert.rejects(changed.service.providerSwitches.switchProvider(changed.request()), /new format the app cannot write yet/, "the switch reads the format again, not the menu's");
  assert.equal((await offerOf(changed)).reason, "format-changed", "a CLI whose own records show another format is not written into");

  for (const fixture of [busy, tasks, stale, same, large, changed]) {
    assert.deepEqual(fixture.adapters["claude-code"].imports, []);
    assert.equal((fixture.storage.current.metadata.participants[0] as ChatParticipant).kind, "codex-cli");
  }
});

test("a picture counts by the size its data names, and as the most one takes when it names none", async () => {
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), Buffer.from(Uint32Array.of(1280, 800).buffer).swap32()]).toString("base64");
  const neededWith = async (...pictures: string[]) => (await switchFixture([
    { type: "message", role: "user", parts: [{ type: "text", text: "Look" }, ...pictures.map((dataBase64) => ({ type: "image" as const, mimeType: "image/png", dataBase64 }))] }
  ]).service.providerSwitches.check({ conversationId: "chat-switch", participantId: "codex-admin", targets: [{ kind: "claude-code", model: "opus" }] })).verdicts[0].verdict.neededTokens;
  const without = await neededWith();
  assert.deepEqual([await neededWith(png) - without, await neededWith("AAAA") - without], [46 * 29, 4_784]);
});

test("a source the CLI cannot give whole is not offered anywhere, and the menu says why", async () => {
  const fixture = switchFixture();
  fixture.adapters["codex-cli"].exportBlock = { code: "compaction-encrypted" };
  const check = await fixture.service.providerSwitches.check({ conversationId: "chat-switch", participantId: "codex-admin", targets: [{ kind: "claude-code", model: "opus" }] });
  assert.deepEqual(check, { generation: 0, source: { code: "compaction-encrypted" }, verdicts: [] });
  await assert.rejects(fixture.service.providerSwitches.switchProvider(fixture.request()), /the session was compacted by Codex: its earlier part cannot be read\./);
});

test("a member that has not run yet just changes provider", async () => {
  const fixture = switchFixture(SESSION, CLAUDE_VERSION, false);
  await fixture.service.providerSwitches.switchProvider(fixture.request());
  const member = fixture.storage.current.metadata.participants[0] as ChatParticipant;
  assert.equal(member.kind, "claude-code");
  const session = (fixture.storage.current.metadata.participantSessions as ChatParticipantSession[])[0];
  assert.equal(session.sessionId, "", "a new session starts at its first turn");
  assert.equal(session.importIntroPending, undefined);
  assert.equal(fixture.storage.current.messages.at(-1)?.content, "@admin: Codex (gpt-6.3-astra) → Claude Code (opus), no session yet");
  assert.deepEqual(fixture.adapters["claude-code"].imports, []);
});

test("a member whose session runs on another device is switched there, not here", async () => {
  const fixture = switchFixture();
  const conversation = fixture.storage.current as Conversation;
  (conversation.metadata.participants as ChatParticipant[])[0].homeMachineId = "box";
  const check = await fixture.service.providerSwitches.check({ conversationId: "chat-switch", participantId: "codex-admin", targets: [{ kind: "claude-code", model: "opus" }] });
  assert.deepEqual(check.source, { code: "elsewhere" });
  await assert.rejects(fixture.service.providerSwitches.switchProvider(fixture.request()), /The session runs on another device/);
});

test("a member the User switched keeps its provider when its saved preset changes", () => {
  const member: ChatParticipant = { id: "m", participantConfigId: "preset", handle: "admin", roleConfigId: ROLE.id, kind: "claude-code", hostId: "zai", hostLabel: "Z.ai GLM",
    model: "glm-5", providerGeneration: 1 };
  const synced = syncParticipantFromSavedConfig(member, { id: "preset", kind: "claude-code", model: "opus", avatarId: "fox" }, { hosts: [] });
  assert.equal(synced.hostId, "zai", "its session is there now");
  assert.equal(synced.model, "glm-5");
  assert.equal(synced.avatarId, "fox", "what is not its provider still follows the preset");
  const never = syncParticipantFromSavedConfig({ ...member, providerGeneration: undefined }, { id: "preset", kind: "claude-code", model: "opus" }, { hosts: [] });
  assert.equal(never.hostId, undefined, "one never switched follows its preset as before");
});

test("a member on a machine or a Cloud run does not take an added provider from its saved preset: it runs on this computer only", () => {
  const hosts = [{ id: "zai", cli: "claude-code" as const, vendor: "zai" as const, label: "Z.ai GLM", baseUrl: "https://api.z.ai/api/anthropic", hasApiKey: true, updatedAt: "2026-12-22T00:00:00.000Z" }];
  const member: ChatParticipant = { id: "m", participantConfigId: "preset", handle: "claude", roleConfigId: ROLE.id, kind: "claude-code", model: "opus" };
  const synced = (place: Partial<ChatParticipant>) => {
    const next = syncParticipantFromSavedConfig({ ...member, ...place }, { id: "preset", kind: "claude-code", hostId: "zai", model: "glm-5", avatarId: "fox" }, { hosts });
    return [next.hostId, next.model, next.avatarId];
  };
  assert.deepEqual(synced({ homeMachineId: "box" }), [undefined, "opus", "fox"]);
  assert.deepEqual(synced({ cloudRun: { instanceId: "i-1" } }), [undefined, "opus", "fox"]);
  assert.deepEqual(synced({}), ["zai", "glm-5", "fox"], "here it follows its preset as before");
});

test("a session with its CLI's own inserts moves only as the User chose for them, and the chat says how", async () => {
  const fixture = switchFixture();
  const summary: SessionInsertsSummary = { counts: { "queued-message": 2, skill: 1 }, approximate: [], fingerprint: "fp-1" };
  const asText: SessionSnapshotItem[] = [...SESSION, { type: "message", role: "user", parts: [{ type: "text", text: "queued: check the logs" }] }];
  fixture.inserts.set("codex-1", { summary, asText });

  const check = await fixture.service.providerSwitches.check({ conversationId: "chat-switch", participantId: "codex-admin", targets: [{ kind: "claude-code", model: "opus" }] });
  assert.deepEqual(check.inserts, summary);
  assert.deepEqual(Object.keys(check.verdicts[0].byInserts ?? {}).sort(), ["drop", "text"]);
  assert.equal(check.verdicts[0].byInserts?.text?.available, true);
  assert.equal(check.verdicts[0].verdict, check.verdicts[0].byInserts?.text, "the menu's size is the recommended way's");

  await assert.rejects(fixture.service.providerSwitches.switchProvider(fixture.request()), /choose what happens to the parts its CLI keeps in its own form/);
  await assert.rejects(fixture.service.providerSwitches.switchProvider({ ...fixture.request(), inserts: { mode: "text", fingerprint: "fp-old" } }),
    /its session changed while you chose/);
  assert.equal(fixture.adapters["claude-code"].imports.length, 0, "nothing is written before the User's choice holds");

  await fixture.service.providerSwitches.switchProvider({ ...fixture.request(), inserts: { mode: "text", fingerprint: "fp-1" } });
  assert.deepEqual(fixture.adapters["claude-code"].imports[0].snapshot.items, asText.filter((item) => item.type !== "reasoning"));
  const session = sessionOf(fixture);
  assert.deepEqual(session.providerSwitchedFrom?.inserts, { mode: "text", counts: summary.counts });
  assert.deepEqual({ sessionId: session.providerSwitchRestore?.session.sessionId, kind: session.providerSwitchRestore?.binding.kind, inserts: session.providerSwitchRestore?.inserts },
    { sessionId: "codex-1", kind: "codex-cli", inserts: "text" });
  assert.equal(fixture.storage.current.messages.at(-1)?.content, "@admin: Codex (gpt-6.3-astra) → Claude Code (opus), moved ~1k tokens, 3 Codex parts as text");
});

test("kinds of records the app does not know are told by name, whose session holds them; telling cannot fail the menu or the move", async () => {
  const fixture = switchFixture();
  const unknownKinds = [{ kind: "item.brand_new", cliVersion: "0.180.0" }];
  fixture.inserts.set("codex-1", { summary: { counts: { note: 1 }, approximate: ["note"], fingerprint: "fp-1" }, unknownKinds });
  const told: unknown[] = [];
  fixture.service.providerSwitches.onUnknownRecords = (cli, kinds) => {
    told.push([cli, kinds]);
    throw new Error("The signal failed.");
  };
  const check = await fixture.service.providerSwitches.check({ conversationId: "chat-switch", participantId: "codex-admin", targets: [{ kind: "claude-code", model: "opus" }] });
  assert.equal(check.verdicts[0].verdict.available, true);
  await waitFor(() => told.length === 2);
  assert.deepEqual(told[0], ["codex-cli", unknownKinds]);
  await fixture.service.providerSwitches.switchProvider({ ...fixture.request(), inserts: { mode: "drop", fingerprint: "fp-1" } });
  assert.equal(memberOf(fixture).kind, "claude-code");
});

test("inserts not word for word as text are recorded so for the first turn's note; tools it loaded alone go as their names without asking", async () => {
  const summary: SessionInsertsSummary = { counts: { "web-search": 1 }, approximate: ["web-search"], fingerprint: "fp-2" };
  const asText = switchFixture();
  asText.inserts.set("codex-1", { summary, asText: [...SESSION, { type: "tool_call", id: "ws_1", name: "web_search", arguments: "{}" }, { type: "tool_result", callId: "ws_1", content: [] }] });
  await asText.service.providerSwitches.switchProvider({ ...asText.request(), inserts: { mode: "text", fingerprint: "fp-2" } });
  assert.deepEqual(sessionOf(asText).providerSwitchedFrom?.inserts, { mode: "text", counts: summary.counts, approximate: ["web-search"] });
  assert.equal(asText.storage.current.messages.at(-1)?.content, "@admin: Codex (gpt-6.3-astra) → Claude Code (opus), moved ~1k tokens, 1 Codex part as text");
  const dropped = switchFixture();
  dropped.inserts.set("codex-1", { summary });
  await dropped.service.providerSwitches.switchProvider({ ...dropped.request(), inserts: { mode: "drop", fingerprint: "fp-2" } });
  assert.deepEqual(sessionOf(dropped).providerSwitchedFrom?.inserts, { mode: "drop", counts: summary.counts });
  assert.equal(dropped.storage.current.messages.at(-1)?.content, "@admin: Codex (gpt-6.3-astra) → Claude Code (opus), moved ~1k tokens, 1 Codex part left out");
  assert.match(providerSwitchedNote(memberOf(asText), sessionOf(asText).providerSwitchedFrom!),
    /1 part Codex kept in its own form is here as text: 1 web search\. .*Those marked "Moved from Codex, not word for word" \(among web searches\) are not as Codex gave them to its model/);

  const tools = switchFixture();
  const toolNames: SessionSnapshotItem[] = [...SESSION, { type: "message", role: "user", parts: [{ type: "text", text: "Tool loaded: shell" }] }];
  tools.inserts.set("codex-1", { summary: { counts: { "loaded-tool": 2 }, approximate: [], fingerprint: "fp-3" }, asText: toolNames });
  const offer = await tools.service.providerSwitches.check({ conversationId: "chat-switch", participantId: "codex-admin", targets: [{ kind: "claude-code", model: "opus" }] });
  assert.equal(offer.inserts, undefined, "nothing to choose");
  assert.equal(offer.verdicts[0].byInserts, undefined);
  await tools.service.providerSwitches.switchProvider(tools.request());
  assert.deepEqual(tools.adapters["claude-code"].imports[0].snapshot.items, toolNames.filter((item) => item.type !== "reasoning"));
  assert.equal(tools.storage.current.messages.at(-1)?.content, "@admin: Codex (gpt-6.3-astra) → Claude Code (opus), moved ~1k tokens, 2 Codex parts as text");
});

test("until its first turn on the new provider, a move back goes on with the session it left, and the copy is removed", async () => {
  const fixture = switchFixture();
  await fixture.service.providerSwitches.switchProvider(fixture.request());
  const back = { kind: "codex-cli" as const, model: "gpt-6.3-astra" };
  const check = await fixture.service.providerSwitches.check({ conversationId: "chat-switch", participantId: "codex-admin", targets: [back] });
  assert.equal(check.generation, 1);
  assert.equal(check.verdicts[0].restore, true);
  assert.equal(check.verdicts[0].verdict.available, true, "its own model there: nothing to check");

  await fixture.service.providerSwitches.switchProvider({ ...fixture.request(), expectedGeneration: 1, target: back });
  assert.deepEqual(fixture.adapters["codex-cli"].imports, [], "nothing is written: its old session goes on");
  assert.deepEqual(fixture.adapters["claude-code"].discarded, ["claude-new-1"]);
  const member = memberOf(fixture);
  assert.deepEqual({ kind: member.kind, model: member.model, generation: member.providerGeneration, planMode: member.permissions?.codexPlanMode },
    { kind: "codex-cli", model: "gpt-6.3-astra", generation: 2, planMode: true });
  assert.deepEqual(member.providerHistory?.map((span) => span.kind), ["codex-cli", "claude-code"]);
  const session = sessionOf(fixture);
  assert.equal(session.sessionId, "codex-1");
  assert.equal(session.participantKind, "codex-cli");
  assert.equal(session.importIntroPending, undefined);
  assert.equal(session.providerSwitchRestore, undefined);
  assert.equal(session.lastSyncedMessageId, "m-9");
  assert.ok(Date.parse(session.updatedAt) > Date.parse(NOW), "newer than the copy's record, so a merged save keeps it");
  assert.equal(fixture.storage.current.messages.at(-1)?.content, "@admin: Claude Code (opus) → Codex (gpt-6.3-astra), back to its Codex session from before the move");
  assert.equal(isChatMessageHiddenFromTimeline(fixture.storage.current.messages.at(-1)!), false, "the User sees the line");
});

test("a session from before the switch, or the one it wrote, changed since: not brought back, the member's current session moves", async () => {
  const back = { kind: "codex-cli" as const, model: "gpt-6.3-astra" };
  for (const changed of ["codex-1", "claude-new-1"]) {
    const fixture = switchFixture();
    await fixture.service.providerSwitches.switchProvider(fixture.request());
    const before = fixture.held.get(changed)!;
    fixture.held.set(changed, { ...before, items: [...before.items, { type: "message", role: "user", parts: [{ type: "text", text: "later" }] }] });
    const check = await fixture.service.providerSwitches.check({ conversationId: "chat-switch", participantId: "codex-admin", targets: [back] });
    assert.equal(check.verdicts[0].restore, undefined, changed);

    await fixture.service.providerSwitches.switchProvider({ ...fixture.request(), expectedGeneration: 1, target: back });
    assert.equal(fixture.adapters["codex-cli"].imports[0].snapshot.source.sessionId, "claude-new-1", changed);
    assert.equal(sessionOf(fixture).sessionId, "codex-cli-new-1");
    assert.deepEqual(fixture.adapters["claude-code"].discarded, [], "its current session is kept like any session a switch leaves");
  }
});

test("a move to a third provider before the first turn reads the session from before the last switch, and removes the copy", async () => {
  const fixture = switchFixture();
  await fixture.service.providerSwitches.switchProvider({ ...fixture.request(), target: { kind: "gemini-cli", model: "gemini-3-pro" } });

  await fixture.service.providerSwitches.switchProvider({ ...fixture.request(), expectedGeneration: 1 });
  assert.equal(fixture.adapters["claude-code"].imports[0].snapshot.source.sessionId, "codex-1");
  assert.deepEqual(fixture.adapters["claude-code"].imports[0].snapshot.items, SESSION.filter((item) => item.type !== "reasoning"));
  assert.deepEqual(fixture.adapters["gemini-cli"].discarded, ["gemini-cli-new-1"]);
  const session = sessionOf(fixture);
  assert.deepEqual({ kind: session.providerSwitchedFrom?.kind, model: session.providerSwitchedFrom?.model }, { kind: "codex-cli", model: "gpt-6.3-astra" });
  assert.deepEqual({ sessionId: session.providerSwitchRestore?.session.sessionId, kind: session.providerSwitchRestore?.binding.kind },
    { sessionId: "codex-1", kind: "codex-cli" });
  assert.match(fixture.storage.current.messages.at(-1)?.content ?? "", /^@admin: Antigravity \(gemini-3-pro\) → Claude Code \(opus\), moved ~1k tokens$/);
});

test("its first turn on the new provider is told the session moved and what was left out, and closes the way back", async () => {
  const restore = { session: sessionRecord({ ...REVIEWER, kind: "codex-cli" }, "codex-1"), binding: { kind: "codex-cli" as const, model: "gpt-6.3-astra" }, fingerprint: "fp", copyFingerprint: "fp-copy" };
  const switched: ChatParticipantSession = {
    ...sessionRecord(REVIEWER, "claude-new-1"), importIntroPending: true, providerSwitchRestore: restore,
    providerSwitchedFrom: { kind: "codex-cli", model: "gpt-6.3-astra", at: NOW, inserts: { mode: "drop", counts: { "web-search": 1 } } }
  };
  const { service, storage, runs } = testService({
    conversations: [oldChat([REVIEWER], { participantSessions: [switched] })],
    run: async (participant, _prompt, runOptions) => {
      runOptions.onSessionId?.("claude-new-1");
      return { participant, ok: true, content: "On it.", durationMs: 1, sessionId: "claude-new-1" };
    }
  });
  await service.sendMessage({ conversationId: "old-chat", runId: "run-1", content: "Go on.", targetParticipantIds: [REVIEWER.id] });
  await waitFor(() => runs.length === 1);
  assert.equal(runs[0].options.sessionId, "claude-new-1");
  assert.match(runs[0].prompt, /This session was moved from Codex to Claude Code: .*, except as noted below\./);
  assert.match(runs[0].prompt, /The User chose to leave out 1 part Codex kept in its own form: 1 web search\./);
  await waitFor(() => {
    const session = sessionsOf(storage.store.get("old-chat")).find((item) => item.participantId === REVIEWER.id);
    return session !== undefined && session.importIntroPending === undefined && session.providerSwitchRestore === undefined && session.providerSwitchedFrom === undefined;
  });
});

test("a message sent while the session is being moved waits, and goes to the provider it moved to", async () => {
  const { service, storage, runs } = testService({
    conversations: [oldChat([REVIEWER])],
    run: async (participant) => ({ participant, ok: true, content: "On it.", durationMs: 1 })
  });
  const held = new Map<string, SessionSnapshot>([["src-cli-session", { format: SESSION_SNAPSHOT_FORMAT, source: { kind: "claude-code", sessionId: "src-cli-session" }, items: SESSION }]]);
  const adapters = new Map((["claude-code", "codex-cli"] as const).map((kind) => [kind as ChatProviderKind, fakeAdapter(kind, held, new Map())]));
  service.providerSwitches.adapterFor = (kind) => adapters.get(kind)!;
  let sent: Promise<unknown> | undefined;
  adapters.get("codex-cli")!.duringImport = async () => {
    sent = service.sendMessage({ conversationId: "old-chat", runId: "run-1", content: "Go on.", targetParticipantIds: [REVIEWER.id] });
    await waitFor(() => storage.store.get("old-chat")!.messages.some((message) => message.content === "Go on."));
  };
  await service.providerSwitches.switchProvider({
    conversationId: "old-chat", participantId: REVIEWER.id, operationId: "op-race", expectedGeneration: 0, target: { kind: "codex-cli", model: "gpt-6.3-astra" }
  });
  await sent;
  await waitFor(() => runs.length === 1);
  assert.deepEqual({ kind: runs[0].participant.kind, sessionId: runs[0].options.sessionId }, { kind: "codex-cli", sessionId: "codex-cli-new-1" });
  await waitFor(() => storage.store.get("old-chat")!.messages.at(-1)?.status === "done");
  const moved = storage.store.get("old-chat")!;
  const reply = moved.messages.at(-1)!;
  assert.equal(memberProviderAt(chatParticipants(moved)[0], reply.metadata?.turnStartedAt ?? reply.createdAt).kind, "codex-cli", "its reply names the provider that wrote it");
  assert.equal(sessionsOf(storage.store.get("old-chat")).find((item) => item.participantId === REVIEWER.id)?.participantKind, "codex-cli", "its old session is not written back over the moved one");
});

// --- harness --------------------------------------------------------------------

interface FakeAdapter extends TranscriptAdapter {
  imports: TranscriptImportInput[];
  discarded: string[];
  exportBlock?: { code: "compaction-encrypted" };
  readBack?: (snapshot: SessionSnapshot) => SessionSnapshot;
  duringImport?: () => void | Promise<void>;
}

/** A session's CLI inserts: what its export counts, and the session with them as text. */
interface HeldInserts {
  summary: SessionInsertsSummary;
  asText?: SessionSnapshotItem[];
  unknownKinds?: SessionUnknownKind[];
}

function fakeAdapter(kind: ChatProviderKind, held: Map<string, SessionSnapshot>, inserts: Map<string, HeldInserts>): FakeAdapter {
  const adapter: FakeAdapter = {
    kind,
    imports: [],
    discarded: [],
    async exportSession(input: TranscriptExportInput) {
      if (adapter.exportBlock) return { ok: false, block: adapter.exportBlock };
      const snapshot = held.get(input.sessionId);
      if (!snapshot) return { ok: false, block: { code: "session-missing" } };
      const own = inserts.get(input.sessionId);
      if (own) {
        if (!input.inserts) return { ok: false, block: { code: "unsupported-item" } };
        const { summary, asText = snapshot.items, unknownKinds } = own;
        return { ok: true, snapshot: input.inserts === "drop" ? snapshot : { ...snapshot, items: asText }, inserts: summary, ...(unknownKinds ? { unknownKinds } : {}) };
      }
      return { ok: true, snapshot: adapter.readBack ? adapter.readBack(snapshot) : snapshot };
    },
    async importSession(input: TranscriptImportInput) {
      adapter.imports.push(input);
      await adapter.duringImport?.();
      const sessionId = `${kind === "claude-code" ? "claude" : kind}-new-${adapter.imports.length}`;
      held.set(sessionId, { ...input.snapshot, source: { kind, sessionId } });
      return { sessionId };
    },
    async discardSession(location: TranscriptLocation) {
      adapter.discarded.push(location.sessionId);
      held.delete(location.sessionId);
    }
  };
  return adapter;
}

function switchFixture(items: SessionSnapshotItem[] = SESSION, claudeVersion = CLAUDE_VERSION, hasRun = true) {
  const participant: ChatParticipant = {
    id: "codex-admin",
    handle: "admin",
    roleConfigId: ROLE.id,
    kind: "codex-cli",
    model: "gpt-6.3-astra",
    agentMode: "default",
    permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), cliApprovals: true, codexPlanMode: true })
  };
  const sessions: ChatParticipantSession[] = hasRun ? [{
    participantId: participant.id,
    sessionId: "codex-1",
    roleConfigId: ROLE.id,
    roleConfigVersion: ROLE.version,
    participantKind: "codex-cli",
    roleLabel: ROLE.label,
    roleInstructions: ROLE.instructions,
    lastSyncedMessageId: "m-9",
    updatedAt: NOW
  }] : [];
  const conversation: Conversation = {
    id: "chat-switch", title: "Switch test", kind: "chat", createdAt: NOW, updatedAt: NOW, findings: [],
    messages: hasRun ? [{ id: "m-9", role: "participant", participantId: participant.id, content: "Done.", createdAt: NOW, status: "done" }] : [],
    metadata: { participants: [participant], participantSessions: sessions }
  } as Conversation;
  const held = new Map<string, SessionSnapshot>([["codex-1", { format: SESSION_SNAPSHOT_FORMAT, source: { kind: "codex-cli", sessionId: "codex-1" }, items }]]);
  const inserts = new Map<string, HeldInserts>();
  const adapters = Object.fromEntries((["claude-code", "codex-cli", "gemini-cli", "grok-cli"] as const).map((kind) => [kind, fakeAdapter(kind, held, inserts)])) as Record<ChatProviderKind, FakeAdapter>;
  const closed: Array<{ conversationId: string; participantId: string }> = [];
  const storage = {
    current: clone(conversation) as any,
    async getConversation(id: string): Promise<Conversation | undefined> {
      return this.current?.id === id ? clone(this.current) : undefined;
    },
    async saveConversation(saved: Conversation): Promise<void> {
      this.current = clone(saved);
    },
    conversationTombstones() {
      return { isDeleted: async () => false, mark: async () => undefined, pendingCopies: async () => [] };
    }
  };
  const settings = {
    async getPublicSettings(): Promise<Record<string, unknown>> {
      return { chatRoleConfigs: [ROLE], chatPromptContext: DEFAULT_CHAT_PROMPT_CONTEXT };
    }
  };
  const cliRunner: any = {
    async detectAgents(): Promise<[]> { return []; },
    async detectAgentKinds(kinds: ChatProviderKind[]) {
      return kinds.map((kind) => ({ kind, version: kind === "claude-code" ? `${claudeVersion} (Claude Code)` : `codex-cli ${OTHER_CLI_VERSION}` }));
    },
    async closeWarmAgents(conversationId: string, participantId: string): Promise<void> {
      closed.push({ conversationId, participantId });
    },
    async run(): Promise<Record<string, unknown>> { throw new Error("No turn expected in this test."); }
  };
  const debugLogs = { async write(): Promise<void> { return undefined; } };
  const service = new ChatService(storage as never, settings as never, cliRunner as never, debugLogs as never);
  service.providerSwitches.adapterFor = (kind) => adapters[kind];
  const request = () => ({
    conversationId: "chat-switch", participantId: participant.id, operationId: `op-${Math.random()}`, expectedGeneration: 0,
    target: { kind: "claude-code" as const, model: "opus" }
  });
  return { service, storage, adapters, closed, request, held, inserts };
}

function memberOf(fixture: ReturnType<typeof switchFixture>): ChatParticipant {
  return fixture.storage.current.metadata.participants[0] as ChatParticipant;
}

function sessionOf(fixture: ReturnType<typeof switchFixture>): ChatParticipantSession {
  return (fixture.storage.current.metadata.participantSessions as ChatParticipantSession[]).find((item) => item.participantId === "codex-admin")!;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

test("in Chinese the chat's lines for a switch, a move back and an import are translated whole", (t) => {
  const codex: ChatParticipant = { id: "admin", handle: "admin", roleConfigId: ROLE.id, kind: "codex-cli", model: "gpt-6.3-astra" };
  const claude: ChatParticipant = { ...codex, kind: "claude-code", model: "opus" };
  const inserts = (mode: SessionInsertsMode, note: number) => ({ mode, from: codex, summary: { counts: { note }, approximate: [], fingerprint: "f" } });
  const at = "2026-12-30T10:00:00.000Z";
  const lines = [
    providerSwitchLine(codex, claude, 0), providerSwitchLine(codex, claude, 4_000), providerRestoreLine(claude, codex),
    ...[1, 3].flatMap((count) => [providerSwitchLine(codex, claude, 4_000, inserts("text", count)), providerSwitchLine(codex, claude, 4_000, inserts("drop", count))]),
    ...[1, 12].map((messageCount) => importNoticeText({ kind: "codex-cli", importedAt: at, messageCount, firstAt: "2026-09-28T10:00:00.000Z", lastAt: at }))
  ];
  t.after(() => setActiveLocale("en"));
  for (const locale of ["zh-CN", "zh-TW"] as const) {
    setActiveLocale(locale);
    for (const line of lines) assert.doesNotMatch(translate(appSentence(line)).replace(/admin|Codex|Claude Code|gpt-6.3-astra|opus|token/g, ""), /[a-z]{2}/i, line);
  }
});
