import assert from "node:assert/strict";
import test from "node:test";
import { act, create } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Conversation } from "../../../shared/types";
import { FORK_TO_NEW_CHAT_DETAIL, FORK_TO_NEW_CHAT_LABEL, forkToNewChatSupportFromHello } from "../../../shared/forkToNewChat";
import { ChatParticipantRosterRow } from "./chat-participant-roster-row";
import { forkToNewChatReasonFor, machineForkSupportFrom } from "./use-fork-to-new-chat";
import { memberSettingsActions } from "./chat-member-model-access";
import { runtimePatchFields } from "../../app/use-chat-actions";
import { DREW, MAIN, TAYLOR } from "./chat-sessions-fixtures.test";
import { noop, click } from "./chat-sessions-panels.test-helpers";

test("a member's … menu restarts it as the classic roster does: idle only, not an Antigravity member on a Gemini API key, naming the background work it stops", () => {
  const restarts: Array<[string, boolean]> = [];
  const stops: string[] = [];
  let closed = 0;
  const base = { participant: { id: "p-1", kind: "claude-code" as const }, backgroundTaskCount: 0, onRestart: (id: string, stop: boolean) => { restarts.push([id, stop]); },
    onStopRestart: (runId: string) => { stops.push(runId); }, close: () => { closed += 1; } };
  const idle = memberSettingsActions({ ...base, status: "idle", onRemove: noop });
  assert.deepEqual(idle.map((action) => action.label), ["Restart", "Remove from chat"], "Restart next to Remove from chat");
  assert.match(idle[0]!.detail ?? "", /connectors/);
  idle[0]!.onSelect();
  assert.deepEqual(restarts, [["p-1", false]]);
  assert.equal(closed, 1);
  const busy = memberSettingsActions({ ...base, status: "running" });
  assert.equal(busy[0]!.disabled, true, "not while it works");
  const tasks = memberSettingsActions({ ...base, status: "background", backgroundTaskCount: 2 });
  assert.equal(tasks[0]!.label, "Restart (stops 2 background tasks)", "said before it is chosen");
  tasks[0]!.onSelect();
  assert.deepEqual(restarts.at(-1), ["p-1", true]);
  assert.deepEqual(memberSettingsActions({ ...base, participant: { id: "p-2", kind: "gemini-cli" }, status: "idle" }).map((action) => action.label), ["Restart"],
    "Antigravity over ACP keeps a live process: it restarts");
  assert.deepEqual(memberSettingsActions({ ...base, participant: { id: "p-3", kind: "gemini-cli", hostId: "host-google" }, status: "idle" }), [],
    "Antigravity on a Gemini API key starts a process per message: nothing to restart");
  assert.deepEqual(memberSettingsActions({ ...base, status: "idle", sessionId: "3f9c2b1e" }).map((action) => action.label), ["Restart", "Copy session ID"]);
  const waiting = memberSettingsActions({ ...base, status: "idle", restartStatus: { runId: "r-9", message: "Waiting for machine Box", waiting: true } });
  assert.equal(waiting[0]!.label, "Stop restarting");
  waiting[0]!.onSelect();
  assert.deepEqual(stops, ["r-9"]);
  assert.equal(memberSettingsActions({ ...base, status: "idle", restartStatus: { runId: "r-9", message: "Restarting", waiting: false } })[0]!.disabled, true);
});

test("a member's settings send only what was chosen, so a second quick choice never sends the first one back as it was", () => {
  assert.deepEqual(runtimePatchFields({ reasoningEffort: "low" }), { reasoningEffort: "low" });
  assert.deepEqual(runtimePatchFields({ model: "" }), { model: "" }, "the reset goes as it is");
  const reset = runtimePatchFields({ reasoningEffort: undefined, homeMachineId: undefined });
  assert.deepEqual(Object.keys(reset).sort(), ["homeMachineId", "reasoningEffort"], "a key given without a value is a reset, and is sent");
  assert.equal(Object.prototype.hasOwnProperty.call(runtimePatchFields({ model: "x" }), "permissions"), false);
});

// --- Fork to new chat (src/shared/forkToNewChat.ts) ------------------------------

test("Fork to new chat sits in a member's … menu (the main session's in the chat title's menu), disabled with its reason when it cannot be made", () => {
  const forked: string[] = [];
  let closed = 0;
  const base = { participant: { id: DREW.id, kind: DREW.kind }, backgroundTaskCount: 0, status: "idle" as const, onRestart: noop,
    onForkToNewChat: () => { forked.push(DREW.id); }, close: () => { closed += 1; } };
  const offered = memberSettingsActions({ ...base, onRemove: noop });
  assert.deepEqual(offered.map((action) => action.label), ["Restart", FORK_TO_NEW_CHAT_LABEL, "Remove from chat"]);
  const fork = offered[1]!;
  assert.equal(fork.disabled, false);
  assert.equal(fork.detail, "A new chat that starts from a copy of this session", "what it makes, under it, naming no main session");
  fork.onSelect();
  assert.deepEqual(forked, [DREW.id]);
  assert.equal(closed, 1, "the settings close: the new chat opens");
  // The main session's actions (the chat title's menu): no Remove, still Fork.
  assert.deepEqual(memberSettingsActions({ ...base, participant: { id: MAIN.id, kind: MAIN.kind } }).map((action) => action.label), ["Restart", FORK_TO_NEW_CHAT_LABEL]);
  // Antigravity: Restart (over ACP), and a disabled fork keeps its reason in its place.
  const agy = memberSettingsActions({ ...base, participant: { id: TAYLOR.id, kind: TAYLOR.kind }, forkToNewChatDisabledReason: "Antigravity sessions on a Gemini API key cannot be forked." });
  assert.deepEqual(agy.map((action) => action.label), ["Restart", FORK_TO_NEW_CHAT_LABEL]);
  assert.equal(agy[1]!.disabled, true);
  assert.equal(agy[1]!.detail, "Antigravity sessions on a Gemini API key cannot be forked.", "the reason in its place");
  assert.deepEqual(memberSettingsActions({ ...base, onForkToNewChat: undefined }).map((action) => action.label), ["Restart"], "only where it is wired");
});

test("the classic roster card has Fork to new chat next to Restart, disabled with its reason", () => {
  const forked: string[] = [];
  const card = (reason: string | undefined) => (
    <TooltipProvider>
      <ChatParticipantRosterRow
        participant={DREW} removeDisabledReason={undefined} busy={false} status="idle" runLocationLocked={false}
        renderParticipantAvatar={() => null} participantRoleLabel={() => "Member"} participantRoleArchived={() => false}
        onInsertMention={noop} onJumpToLastMessage={noop} onUpdateParticipantRuntime={noop}
        onCompactParticipant={noop} onRestartParticipant={async () => true} onStopRestart={noop} onRemoveParticipant={noop}
        onForkToNewChat={(id) => forked.push(id)} forkToNewChatDisabledReason={reason}
      />
    </TooltipProvider>
  );
  let renderer: ReturnType<typeof create> | undefined;
  act(() => { renderer = create(card(undefined)); });
  const button = () => renderer!.root.find((node) => node.type === "button" && node.props["data-testid"] === "chat-participant-fork");
  assert.match(String(button().props["aria-label"]), /^Fork to new chat: /);
  assert.equal(button().props.disabled, false);
  assert.equal(FORK_TO_NEW_CHAT_DETAIL, "A new chat that starts from a copy of this session");
  assert.ok(renderer!.root.findAll((node) => typeof node.props?.children === "string" && node.props.children === `Fork to new chat. ${FORK_TO_NEW_CHAT_DETAIL}.`).length > 0,
    "the classic view says what it makes in the same words, naming no main session");
  act(() => button().props.onClick(click));
  assert.deepEqual(forked, [DREW.id]);
  act(() => renderer!.update(card("It has not run yet, so it has no session to copy.")));
  assert.equal(button().props.disabled, true);
  assert.ok(renderer!.root.findAll((node) => typeof node.props?.children === "string" && node.props.children === "Fork to new chat. It has not run yet, so it has no session to copy.").length > 0,
    "its tooltip says why");
  act(() => renderer!.unmount());
});

test("the menus' reasons come from the chat as the desktop has it: its session, its machine's program, its CLI here", () => {
  const conversation = (metadata: Record<string, unknown>) => ({ metadata, messages: [] }) as unknown as Conversation;
  const ran = conversation({ participantSessions: [{ participantId: DREW.id, sessionId: "s-1" }, { participantId: TAYLOR.id, sessionId: "agy-1" }] });
  const settings = { providers: [], cliProviderHosts: [] };
  assert.equal(forkToNewChatReasonFor(DREW, ran, [], settings, new Map()), undefined);
  assert.match(String(forkToNewChatReasonFor(DREW, conversation({ participantSessions: [] }), [], settings, new Map())), /has not run yet/);
  assert.equal(forkToNewChatReasonFor(TAYLOR, ran, [], settings, new Map()), undefined, "Antigravity over ACP can fork");
  assert.match(String(forkToNewChatReasonFor({ ...TAYLOR, hostId: "gemini-key" }, ran, [], settings, new Map())), /Gemini API key/);
  assert.match(String(forkToNewChatReasonFor(DREW, ran, [{ kind: "codex-cli", label: "Codex CLI", installed: false }], settings, new Map())), /Codex/,
    "its CLI not ready here");
  const boxed = { ...DREW, homeMachineId: "m-1" };
  const answered = conversation({ lastMessageByParticipant: { [DREW.id]: { messageId: "r", sequence: 1 }, [TAYLOR.id]: { messageId: "r2", sequence: 2 } } });
  const support = machineForkSupportFrom({
    machines: [{ id: "m-1", name: "Box", deviceId: "d", pairingKey: "k", createdAt: "t" }, { id: "m-2", name: "Old", deviceId: "d2", pairingKey: "k2", createdAt: "t" }, { id: "m-agy", name: "New", deviceId: "d3", pairingKey: "k3", createdAt: "t" }],
    status: [
      { machineId: "m-1", name: "Box", connected: true, lastHello: { forkToNewChatSupported: true } as never },
      { machineId: "m-2", name: "Old", connected: false, lastHello: { sessionMoveSupported: true } as never },
      { machineId: "m-agy", name: "New", connected: true, lastHello: { forkToNewChatSupported: true, antigravityForkSupported: true } as never }
    ]
  });
  assert.deepEqual([forkToNewChatSupportFromHello(support.get("m-1"), "codex-cli"), forkToNewChatSupportFromHello(support.get("m-1"), "codex-cli", "exactCut")], ["supported", "outdated"],
    "its Fork from here needs a hello flag of its own");
  assert.equal(forkToNewChatReasonFor(boxed, answered, [{ kind: "codex-cli", label: "Codex CLI", installed: false }], settings, support), undefined,
    "a machine's member runs on that machine's CLI");
  assert.match(String(forkToNewChatReasonFor({ ...TAYLOR, homeMachineId: "m-1" }, answered, [], settings, support)), /older program/);
  assert.equal(forkToNewChatReasonFor({ ...TAYLOR, homeMachineId: "m-agy" }, answered, [], settings, support), undefined);
  assert.match(String(forkToNewChatReasonFor({ ...boxed, homeMachineId: "m-2" }, answered, [], settings, support)), /older program/);
  assert.match(String(forkToNewChatReasonFor({ ...boxed, homeMachineId: "m-3" }, answered, [], settings, support)), /has not connected/);
});
