import assert from "node:assert/strict";
import test from "node:test";
import { chatWorkWaitsForUser } from "./chatWaitsForUser";
import { sessionsMembersWaitingForUser, sessionsMembersWaitingSince } from "./mainSessionView";
import {
  APP_CHAT_ASK_USER_TOOL, APP_CHAT_REQUEST_COMPACTION_TOOL, APP_CONNECTOR_SIGN_IN_TOOL, APP_PERMISSIONS_REQUEST_CHANGE_TOOL, APP_TOOL_PERMISSION_TOOL
} from "./appMcpToolContracts";
import { MEMBER_CLI_CODEX_APPROVAL_TOOL } from "./memberApprovalChoices";
import type { ChatAppToolApproval, ChatMessage, Conversation } from "./types";

/**
 * A chat whose work stopped on a question for the User is shown waiting for
 * her, not working (the User, 2026-12-03: «работа встала на вопросе, а на
 * чате индикатор будто он работает»): every card that stops a member's turn,
 * for every provider, the main session and members, here and on a machine.
 */
const members = [{ id: "main", handle: "main" }, { id: "victor", handle: "victor" }];

function reply(participantId: string, runId: string | undefined, status: ChatMessage["status"] = "pending", createdAt = "2026-12-03T10:00:01.000Z"): ChatMessage {
  return {
    id: `reply-${participantId}-${runId ?? "remote"}`, role: "participant", participantId, content: "", createdAt, status,
    metadata: runId ? { runId } : {}
  };
}

function approval(requesterParticipantId: string, toolName: string, extra: Partial<ChatAppToolApproval> = {}): Partial<ChatAppToolApproval> {
  return { id: `a-${requesterParticipantId}-${toolName}`, requesterParticipantId, toolName, status: "pending", createdAt: "2026-12-03T10:00:05.000Z", ...extra };
}

/** Members at work here: each one's run, named for it. */
function chat(running: string[], messages: ChatMessage[], approvals: Array<Partial<ChatAppToolApproval>> = [], metadata: Record<string, unknown> = {}): Pick<Conversation, "metadata" | "messages"> {
  const runIds = running.map((participantId) => `run-${participantId}`);
  return {
    metadata: {
      participantSessions: [], participants: members, activeRunIds: runIds,
      activeRunParticipantIdsByRunId: Object.fromEntries(running.map((participantId) => [`run-${participantId}`, participantId])),
      pendingAppToolApprovals: approvals, ...metadata
    } as unknown as Conversation["metadata"],
    messages
  };
}

test("work held up by a card that stops its turn waits for her, for every kind of such card", () => {
  const cards: Array<[string, Partial<ChatAppToolApproval>]> = [
    // Claude Code's AskUserQuestion, a tool permission and ExitPlanMode are all its permission prompt.
    ["Claude question, permission or plan approval", approval("main", APP_TOOL_PERMISSION_TOOL, { request: { kind: "toolPermission", toolName: "AskUserQuestion" } as never })],
    // Codex, Grok and Antigravity: their approvals and questions name the run they hold.
    ["Codex/Grok/Antigravity approval or question", approval("main", MEMBER_CLI_CODEX_APPROVAL_TOOL, { resumeContext: { runId: "run-main" } as never })],
    ["app_chat_ask_user", approval("main", APP_CHAT_ASK_USER_TOOL)],
    ["connector sign-in", approval("main", APP_CONNECTOR_SIGN_IN_TOOL)]
  ];
  for (const [name, card] of cards) {
    assert.equal(chatWorkWaitsForUser(chat(["main"], [reply("main", "run-main")], [card])), true, name);
    assert.equal(chatWorkWaitsForUser(chat(["main"], [reply("main", "run-main")], [{ ...card, status: "approved" }])), false, `${name}, answered`);
    assert.equal(chatWorkWaitsForUser(chat(["main"], [reply("main", "run-main")], [{ ...card, status: "denied" }])), false, `${name}, declined`);
  }
});

test("a card that does not stop its member's turn, or nothing at work, is not work waiting for her", () => {
  // A permission for later returns at once: its member works on.
  assert.equal(chatWorkWaitsForUser(chat(["main"], [reply("main", "run-main")], [approval("main", APP_PERMISSIONS_REQUEST_CHANGE_TOOL)])), false);
  // A compaction card names the turn its member goes on from, which has ended.
  assert.equal(chatWorkWaitsForUser(chat(["main"], [reply("main", "run-main")], [approval("main", APP_CHAT_REQUEST_COMPACTION_TOOL, { resumeContext: { runId: "run-main" } as never })])), false);
  // Nobody at work: a waiting card is the list's question mark, not held work.
  assert.equal(chatWorkWaitsForUser(chat([], [reply("main", "run-main", "done")], [approval("main", APP_TOOL_PERMISSION_TOOL)])), false);
  // Another member's card does not hold this one.
  assert.equal(chatWorkWaitsForUser(chat(["main"], [reply("main", "run-main")], [approval("victor", APP_TOOL_PERMISSION_TOOL)])), false);
});

test("a member at work beside one that waits keeps the chat working; once both wait, it waits", () => {
  const messages = [reply("main", "run-main"), reply("victor", "run-victor")];
  const mainAsks = approval("main", APP_TOOL_PERMISSION_TOOL);
  assert.equal(chatWorkWaitsForUser(chat(["main", "victor"], messages, [mainAsks])), false);
  assert.equal(chatWorkWaitsForUser(chat(["main", "victor"], messages, [mainAsks, approval("victor", MEMBER_CLI_CODEX_APPROVAL_TOOL, { resumeContext: { runId: "run-victor" } as never })])), true);
});

test("a machine member's turn, with no run here, waits on the card mirrored from its machine", () => {
  // Its reply is the only sign of its work; its card came from the server.
  const remote = chat([], [reply("victor", "machine-run")], [approval("victor", APP_TOOL_PERMISSION_TOOL, { homeMachineId: "box" } as never)]);
  assert.equal(chatWorkWaitsForUser(remote), true);
  assert.equal(chatWorkWaitsForUser(chat([], [reply("victor", "machine-run")])), false, "no card: it works");
});

test("a run nobody is named for is work the chat cannot say waits for her", () => {
  const unnamed = chat(["main"], [reply("main", "run-main")], [approval("main", APP_TOOL_PERMISSION_TOOL)], {
    activeRunIds: ["run-main", "run-early"], activeRunOwnersByRunId: { "run-early": { deviceId: "desktop" } }
  });
  assert.equal(chatWorkWaitsForUser(unnamed), false);
});

test("a card raised before its member's turn in progress began does not hold that turn", () => {
  // @main asked with app_chat_ask_user and its turn ended; a new task started
  // a new turn before the User answered: it works.
  const newTurn = reply("main", "run-main", "pending", "2026-12-03T10:00:10.000Z");
  const asked = approval("main", APP_CHAT_ASK_USER_TOOL, { resumeContext: { runId: "run-old" } as never, createdAt: "2026-12-03T10:00:05.000Z" });
  assert.equal(chatWorkWaitsForUser(chat(["main"], [newTurn], [asked])), false);
  // A card raised in that turn holds it.
  assert.equal(chatWorkWaitsForUser(chat(["main"], [newTurn], [{ ...asked, createdAt: "2026-12-03T10:00:11.000Z" }])), true);
  // So does an older one that names that turn's run.
  assert.equal(chatWorkWaitsForUser(chat(["main"], [newTurn], [{ ...asked, resumeContext: { runId: "run-main" } as never }])), true);
});

test("the phone's list reads her server's cards by the same rule", () => {
  // A card that says by itself that it holds its member's turn, in place of
  // the chat's approvals.
  const card = { status: "pending" as const, requesterParticipantId: "victor", holdsTurn: true, createdAt: "2026-12-03T10:00:05.000Z" };
  const remote = chat([], [reply("victor", "machine-run")]);
  assert.equal(chatWorkWaitsForUser(remote, [card]), true);
  assert.equal(chatWorkWaitsForUser(remote, [{ ...card, holdsTurn: false }]), false, "a card that does not hold the turn");
  // A run here of another member that has no reply (a compaction) keeps it working, as on the desktop.
  const compacting = chat(["main"], [reply("victor", "machine-run")]);
  assert.equal(chatWorkWaitsForUser(compacting, [card]), false);
});

test("a machine member's old card does not hold its new turn", () => {
  // Its previous turn asked and ended; the card was left unanswered. A new
  // turn of its is at work on its machine (its reply names the machine's
  // run): only a card of that turn holds it.
  const asked = approval("victor", APP_TOOL_PERMISSION_TOOL, { homeMachineId: "box", createdAt: "2026-12-03T10:00:05.000Z" } as never);
  const newTurn = reply("victor", "machine-run-2", "pending", "2026-12-03T10:00:10.000Z");
  assert.equal(chatWorkWaitsForUser(chat([], [newTurn], [asked])), false, "it works");
  assert.equal(chatWorkWaitsForUser(chat([], [newTurn], [{ ...asked, createdAt: "2026-12-03T10:00:11.000Z" }])), true, "a card of its turn holds it");
  // Her server's card for it, as the phone's list reads it.
  const card = { status: "pending" as const, requesterParticipantId: "victor", holdsTurn: true, createdAt: "2026-12-03T10:00:05.000Z" };
  assert.equal(chatWorkWaitsForUser(chat([], [newTurn]), [card]), false, "her server's old card");
});

test("a choice a member posts mid-turn does not hold the turn it keeps working in; once its turn is over it does", () => {
  const choice = (createdAt: string, status: ChatMessage["status"] = "done"): ChatMessage => ({
    id: `choice-${createdAt}`, role: "participant", participantId: "main", content: "User choice:", createdAt, status,
    metadata: { pendingChoice: { status: "pending" } } as never
  });
  const turn = reply("main", "run-main", "pending", "2026-12-03T10:00:01.000Z");
  // Posted while its turn goes on (app_chat_send_message): it works.
  assert.equal(chatWorkWaitsForUser(chat(["main"], [turn, choice("2026-12-03T10:00:05.000Z")])), false);
  // A card that stops the turn still holds it beside such a choice.
  assert.equal(chatWorkWaitsForUser(chat(["main"], [turn, choice("2026-12-03T10:00:05.000Z")], [approval("main", APP_CHAT_ASK_USER_TOOL)])), true);
  // At the end of its reply, the turn over: the member waits for her answer.
  const ended = reply("main", "run-main", "done", "2026-12-03T10:00:01.000Z");
  assert.deepEqual([...sessionsMembersWaitingSince([ended, choice("2026-12-03T10:00:05.000Z")], undefined, new Set()).keys()], ["main"]);
  assert.deepEqual([...sessionsMembersWaitingSince([turn, choice("2026-12-03T10:00:05.000Z")], undefined, new Set(["run-main"])).keys()], [], "mid-turn: not waiting");
  // Without the live runs (the phone's copy) a reply marked running may be a
  // dead turn's: a choice after it still waits for her.
  assert.deepEqual([...sessionsMembersWaitingForUser([turn, choice("2026-12-03T10:00:05.000Z")])], ["main"]);
});

/** Victor's request to the main session, asked to be answered within the
 *  call of his run (app_chat_request_participants, resumeRequester false). */
function askedInCall(extra: Record<string, unknown> = {}, itemStatus = "running"): ChatMessage {
  return {
    id: "victor-asks-main", role: "participant", participantId: "victor", content: "@main May I add left-pad?", createdAt: "2026-12-03T10:00:02.000Z", status: "done",
    metadata: {
      participantRequest: {
        id: "batch-victor", requesterParticipantId: "victor", requesterHandle: "victor", source: "mcp", resumeRequester: false, status: "running", depth: 1,
        createdAt: "2026-12-03T10:00:02.000Z", updatedAt: "2026-12-03T10:00:02.000Z", requesterRunId: "run-victor",
        items: [{ targetParticipantId: "main", targetHandle: "main", prompt: "May I add left-pad?", status: itemStatus, createdAt: "", updatedAt: "" }],
        ...extra
      }
    } as unknown as ChatMessage["metadata"]
  };
}

test("a member waiting in its call for the main session, which waits for her, is work waiting for her (the User, 2026-12-07)", () => {
  // The member asked the main session and waits for its answer within its
  // turn; the main session asked her: the chat waits for her.
  const mainAsks = approval("main", APP_TOOL_PERMISSION_TOOL);
  const messages = [reply("victor", "run-victor"), askedInCall(), reply("main", "run-main", "pending", "2026-12-03T10:00:03.000Z")];
  assert.equal(chatWorkWaitsForUser(chat(["main", "victor"], messages, [mainAsks])), true);
  // The main session at work on the answer, not asking her: the chat works.
  assert.equal(chatWorkWaitsForUser(chat(["main", "victor"], messages, [])), false);
  // Its call stopped waiting (its time ran out): the member works on.
  assert.equal(chatWorkWaitsForUser(chat(["main", "victor"], [reply("victor", "run-victor"), askedInCall({ inlineWaitEndedAt: "2026-12-03T10:02:02.000Z" }), messages[2]!], [mainAsks])), false);
  // A request answered in a fresh turn holds no turn of its asker's.
  assert.equal(chatWorkWaitsForUser(chat(["main", "victor"], [reply("victor", "run-victor"), askedInCall({ resumeRequester: true }), messages[2]!], [mainAsks])), false);
  // Asked by an earlier run of his, not the one at work now.
  assert.equal(chatWorkWaitsForUser(chat(["main", "victor"], [reply("victor", "run-victor"), askedInCall({ requesterRunId: "run-old" }), messages[2]!], [mainAsks])), false);
  // A request waiting for her to let it run returned the call at once: its
  // asker works on.
  assert.equal(chatWorkWaitsForUser(chat(["victor"], [reply("victor", "run-victor"), askedInCall({}, "pending_approval")])), false);
});
