import assert from "node:assert/strict";
import test from "node:test";

import {
  buildSessionsViewIndex,
  isMainSessionTaskMessage,
  isSessionsHiddenTurnFinishedNote,
  mainTimelineMessages,
  memberSessionMessages,
  sessionsAnsweredMemberOf,
  sessionsCompactionLineOf,
  sessionsCompactionLineText,
  sessionsCompactionLineWords,
  sessionsFormerMembers,
  sessionsTaskPlacement,
  sessionsViewLane,
  withoutLeadingMention
} from "./mainSession";
import {
  firstTextLine,
  isMainSessionDelegationRosterCard,
  latestTaskByMember,
  memberCardMessages,
  memberRunningSince,
  openMemberCardMessages,
  sessionsMemberRows,
  sessionsMemberActivity,
  sessionsMemberStatus,
  sessionsTaskGroupLabel,
  sessionsTaskReplyLine,
  sessionsTaskRunningSince,
  sessionsFormerMemberStatus,
  sessionsMemberDetail,
  sessionsMemberTitle,
  sessionsTitleWithoutHandles,
  sessionsTaskDurationMs,
  turnWorkedMs,
  sessionsTaskStatus,
  sessionsTaskTitle,
  shortenAtWord,
  sessionsMentionPieces,
  approvalHoldsTurn,
  sessionsMembersWaitingForUser,
  titleTaskByMember,
  sessionsMentionSentenceTitle,
  SESSIONS_UNNAMED_TASK_TITLE,
  SESSIONS_REPLIED_SUMMARY,
  sessionsReplyEntry
} from "./mainSessionView";
import { sessionsDelegationSummary, sessionsMessageText, sessionsSaidUnder, sessionsTaskEntries } from "./sessionsTaskEntries";
import { isChatMessageHiddenFromTimeline } from "./chatTimelineVisibility";
import type { ChatMessage, ChatParticipant, ChatParticipantRequestBatch, ChatParticipantRequestItem } from "./types";

const at = (minute: number): string => `2026-11-20T10:${String(minute).padStart(2, "0")}:00.000Z`;
const member = (id: string, handle: string): ChatParticipant =>
  ({ id, handle, roleConfigId: id === "p-main" ? "main-session" : "generic-participant", kind: "claude-code" }) as ChatParticipant;
const participants = [member("p-main", "main"), member("p-drew", "drew"), member("p-gera", "gera"), member("p-taylor", "taylor")];

function item(target: string, status: ChatParticipantRequestItem["status"], minute: number, replyMessageId?: string): ChatParticipantRequestItem {
  return { targetParticipantId: target, targetHandle: target.slice(2), prompt: `Task for ${target.slice(2)}\nwith details`, status, createdAt: at(minute), updatedAt: at(minute), ...(replyMessageId ? { replyMessageId } : {}) };
}

function batch(id: string, requester: string, items: ChatParticipantRequestItem[], extra: Partial<ChatParticipantRequestBatch> = {}): ChatParticipantRequestBatch {
  return { id, requesterParticipantId: requester, requesterHandle: requester.slice(2), source: "mcp", resumeRequester: true, status: "running", depth: 1, createdAt: items[0]!.createdAt, updatedAt: items[0]!.createdAt, items, ...extra };
}

function message(id: string, role: ChatMessage["role"], minute: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id, role, content: id, createdAt: at(minute), status: "done", ...extra } as ChatMessage;
}

const memberTitle = (id: string): string => `Title of ${id}`;

function chat(): ChatMessage[] {
  return [
    message("intro", "system", 0),
    message("ask", "user", 1, { content: "Fix the login bug", metadata: { askedParticipantIds: ["p-main"] } }),
    message("main-1", "participant", 2, { participantId: "p-main", content: "On it." }),
    message("tasks", "participant", 3, { participantId: "p-main", metadata: { participantRequest: batch("b1", "p-main", [item("p-drew", "running", 3), item("p-gera", "answered", 3, "gera-reply")], { delegation: { start: "clean" } }) } }),
    message("drew-question", "participant", 4, { participantId: "p-drew", metadata: { participantRequest: batch("b2", "p-drew", [item("p-main", "answered", 4, "main-answer")], { resumeRequester: true }) } }),
    message("main-answer", "participant", 5, { participantId: "p-main", content: "Use the staging config." }),
    message("gera-reply", "participant", 6, { participantId: "p-gera", content: "## Done: the token refresh is fixed\n\nDetails follow." }),
    message("to-drew", "user", 7, { content: "Also check logout", metadata: { askedParticipantIds: ["p-drew"] } }),
    message("drew-running", "participant", 8, { participantId: "p-drew", status: "pending", content: "" }),
    message("taylor-choice", "participant", 9, { participantId: "p-taylor", content: "Which DB?", metadata: { pendingChoice: { id: "c1", title: "DB", question: "Which?", options: [], status: "pending" } } })
  ];
}

test("the main timeline holds the User's messages to the main session, its own messages (its answers to members as Replied rows) and its task requests, not members' replies", () => {
  const messages = chat();
  const index = buildSessionsViewIndex(messages, "p-main");
  assert.deepEqual(mainTimelineMessages(messages, index).map((entry) => entry.id), ["intro", "ask", "main-1", "tasks", "main-answer"]);
  assert.equal(sessionsAnsweredMemberOf(messages[5]!, index), "p-drew", "its answer to drew's question, as a Replied row");
  assert.equal(sessionsAnsweredMemberOf(messages[2]!, index), undefined, "its reply to the User answers no member");
  assert.equal(isMainSessionTaskMessage(messages[3]!, index), true, "the main session's request is a task card");
  assert.equal(isMainSessionTaskMessage(messages[4]!, index), false, "a member's question to the main session is not");
});

test("an urgent alert's card from any member stands on the main timeline and stays in its member's session", () => {
  const alert = { id: "a1", state: "waiting" as const, createdAt: at(10), calls: [], phone: true, callMode: "keypad" as const };
  const card = message("drew-alert", "participant", 10, { participantId: "p-drew", content: "Prod is down", metadata: { serverWriter: "server", urgentAlert: alert } });
  const unsent = message("gera-alert", "participant", 11, { participantId: "p-gera", content: "DB is full",
    metadata: { serverPlaceholder: true, urgentAlert: { ...alert, id: "unsent-1", state: "unsent" as const, unsent: { reason: "unreachable" as const, retrying: true } } } });
  const forged = message("taylor-fake", "participant", 12, { participantId: "p-taylor", content: "Pay now", metadata: { urgentAlert: alert } });
  const messages = [...chat(), card, unsent, forged];
  const index = buildSessionsViewIndex(messages, "p-main");
  assert.deepEqual(mainTimelineMessages(messages, index).map((entry) => entry.id), ["intro", "ask", "main-1", "tasks", "main-answer", "drew-alert", "gera-alert"]);
  assert.ok(memberSessionMessages(messages, "p-drew", index).some((entry) => entry.id === "drew-alert"), "still in the member's session");
  assert.ok(memberSessionMessages(messages, "p-gera", index).some((entry) => entry.id === "gera-alert"));
});

test("a member's session holds its task, its replies, its questions with the main session's answers and the User's messages to it", () => {
  const messages = chat();
  const index = buildSessionsViewIndex(messages, "p-main");
  assert.deepEqual(memberSessionMessages(messages, "p-drew", index).map((entry) => entry.id), ["tasks", "drew-question", "main-answer", "to-drew", "drew-running"]);
  assert.deepEqual(memberSessionMessages(messages, "p-gera", index).map((entry) => entry.id), ["tasks", "gera-reply"]);
});

test("a member's open card stays on the main timeline", () => {
  const messages = chat();
  const index = buildSessionsViewIndex(messages, "p-main");
  assert.deepEqual(openMemberCardMessages(messages, index).map((entry) => entry.id), ["taylor-choice"]);
  const answered = messages.map((entry) => entry.id === "taylor-choice"
    ? { ...entry, metadata: { pendingChoice: { ...entry.metadata!.pendingChoice!, status: "selected" as const } } }
    : entry);
  assert.deepEqual(openMemberCardMessages(answered, index), [], "an answered card goes back to the member's session");
  const mention = message("gera-mention", "participant", 10, { participantId: "p-gera", content: "@taylor can you check?", metadata: { pendingMentions: [{ targetParticipantId: "p-taylor", targetHandle: "taylor", status: "pending" }] } });
  assert.deepEqual(openMemberCardMessages([...answered, mention], index).map((entry) => entry.id), ["gera-mention"], "so does a mention approval");
  const onServer = { ...mention, metadata: { ...mention.metadata, serverCard: { cardId: "mention:gera-mention", state: "answered" as const, answer: {}, answeredAt: at(11), machineName: "the machine" } } };
  assert.deepEqual(openMemberCardMessages([...answered, onServer], index), [], "answered on her server, it waits for the machine in the member's session");
});

test("a member's choice stands on the main timeline waiting and answered, as in its session (the User, 2026-12-18: «Всё в обоих»)", () => {
  const messages = chat();
  const index = buildSessionsViewIndex(messages, "p-main");
  assert.deepEqual(memberCardMessages(messages, index).map((entry) => entry.id), ["taylor-choice"], "waiting");
  const answered = messages.map((entry) => entry.id === "taylor-choice"
    ? { ...entry, metadata: { pendingChoice: { ...entry.metadata!.pendingChoice!, status: "selected" as const } } }
    : entry);
  assert.deepEqual(memberCardMessages(answered, index).map((entry) => entry.id), ["taylor-choice"], "answered, it stays");
  const cancelled = messages.map((entry) => entry.id === "taylor-choice"
    ? { ...entry, metadata: { pendingChoice: { ...entry.metadata!.pendingChoice!, status: "cancelled" as const } } }
    : entry);
  assert.deepEqual(memberCardMessages(cancelled, index).map((entry) => entry.id), ["taylor-choice"], "closed without an answer too");
  const mainChoice = message("main-choice", "participant", 12, { participantId: "p-main", content: "Pick one", metadata: { pendingChoice: messages.find((entry) => entry.id === "taylor-choice")!.metadata!.pendingChoice! } });
  assert.deepEqual(memberCardMessages([...messages, mainChoice], index).map((entry) => entry.id), ["taylor-choice"], "the main session's own choice is its message, not a member's card");
  assert.deepEqual(memberCardMessages(messages.filter((entry) => entry.id !== "taylor-choice"), index), [], "a member's message with no card is not here");
});

test("a task's status follows its item and its member", () => {
  const given = (status: ChatParticipantRequestItem["status"]) => ({ status, createdAt: at(10) });
  assert.equal(sessionsTaskStatus(given("running"), "running"), "running");
  assert.equal(sessionsTaskStatus(given("running"), "pending"), "waiting", "the member waits on the User's card");
  assert.equal(sessionsTaskStatus(given("pending_approval")), "waiting");
  assert.equal(sessionsTaskStatus(given("answered")), "done");
  assert.equal(sessionsTaskStatus(given("resuming_requester")), "done");
  assert.equal(sessionsTaskStatus(given("completed")), "done");
  assert.equal(sessionsTaskStatus(given("failed")), "failed");
  assert.equal(sessionsTaskStatus(given("denied")), "failed");
  assert.equal(sessionsTaskStatus(given("interrupted")), "stopped");
  assert.equal(sessionsTaskStatus(given("running"), "stopped", at(11)), "stopped", "its turn was stopped after it was given");
  assert.equal(sessionsTaskStatus(given("running"), "error", at(10)), "failed");
});

test("a new task is not shown Stopped or Failed by the member's earlier turn while it waits in the queue", () => {
  const task = { status: "running" as const, createdAt: at(10) };
  assert.equal(sessionsTaskStatus(task, "stopped", at(5)), "running", "a stop from before the task was given");
  assert.equal(sessionsTaskStatus(task, "error", at(9)), "running", "a failure from before the task was given");
  assert.equal(sessionsTaskStatus(task, "stopped"), "running", "no finished message known");
  assert.equal(sessionsMemberStatus("stopped", task, at(5)), "running", "the members panel too");
  assert.equal(sessionsMemberStatus("error", task, at(9)), "running");
  assert.equal(sessionsMemberStatus("stopped", task, at(12)), "stopped");
  assert.equal(sessionsMemberStatus("stopped", undefined, at(5)), "stopped", "a member without a task keeps its state");
  const messages = [
    message("old-stop", "participant", 5, { participantId: "p-drew", status: "error", metadata: { terminalReason: "user-stopped" } }),
    message("queued", "participant", 11, { participantId: "p-drew", status: "pending" })
  ];
  const activity = sessionsMemberActivity(messages);
  assert.equal(activity.finishedAt.get("p-drew"), at(5));
  assert.equal(activity.runningSince.get("p-drew"), at(11));
});

test("a member's status is what it does now, else how its latest task ended", () => {
  const given = (status: ChatParticipantRequestItem["status"]) => ({ status, createdAt: at(10) });
  assert.equal(sessionsMemberStatus("running", given("completed")), "running");
  assert.equal(sessionsMemberStatus("background", undefined), "running");
  assert.equal(sessionsMemberStatus("pending", undefined), "waiting");
  assert.equal(sessionsMemberStatus("idle", given("completed")), "done");
  assert.equal(sessionsMemberStatus(undefined, undefined), "idle");
  assert.equal(sessionsMemberStatus("error", given("running"), at(12)), "failed");
});

test("the result line is the reply's first line without markdown or a choice block", () => {
  const messages = chat();
  const byId = new Map(messages.map((entry) => [entry.id, entry]));
  assert.equal(sessionsTaskReplyLine({ replyMessageId: "gera-reply" }, byId), "Done: the token refresh is fixed");
  assert.equal(sessionsTaskReplyLine({ replyMessageId: "drew-running" }, byId), undefined, "no line while the reply streams");
  assert.equal(sessionsTaskReplyLine({}, byId), undefined);
  assert.equal(firstTextLine("\n\n- **Bold** item `code`"), "Bold item code");
  assert.equal(firstTextLine("Please review [the resolution](#artifact:3208efce) now"), "Please review the resolution now");
  // A scheduled task's post that opens with a quoted heading (2026-12-14).
  assert.equal(firstTextLine(">\n> ## AUTO review\n> body"), "AUTO review");
  assert.equal(firstTextLine("> > - deep"), "deep");
  assert.equal(firstTextLine("Pick one\n\nUser choice: Pick\nT: Pick\nQ: Which?\nO1: A\nO2: B\nR: O1"), "Pick one");
  assert.equal(firstTextLine("x".repeat(300), 10), "xxxxxxxxx…");
});

test("a running task counts its time from the member's reply in progress", () => {
  const messages = chat();
  assert.equal(sessionsTaskRunningSince({ targetParticipantId: "p-drew", createdAt: at(3) }, messages), at(8));
  assert.equal(sessionsTaskRunningSince({ targetParticipantId: "p-gera", createdAt: at(3) }, messages), at(3));
  assert.equal(memberRunningSince("p-drew", messages), at(8));
  assert.equal(memberRunningSince("p-gera", messages), undefined);
});

test("the members panel lists every member but the main session; ended ones under Previous", () => {
  const messages = chat();
  const tasks = latestTaskByMember(messages);
  assert.equal(tasks.get("p-drew")?.messageId, "tasks");
  assert.equal(tasks.get("p-main")?.messageId, "drew-question", "the main session's own task (a member's question) is known too");
  const statuses = new Map([["p-drew", "running" as const], ["p-gera", "idle" as const]]);
  const rows = sessionsMemberRows(participants, "p-main", statuses, tasks);
  assert.deepEqual(rows.current.map((row) => [row.participant.handle, row.status]), [["drew", "running"], ["taylor", "idle"]]);
  assert.deepEqual(rows.previous.map((row) => [row.participant.handle, row.status]), [["gera", "done"]]);
  // Compacting its context, it runs and says so in its CLI's word.
  const compacting = sessionsMemberRows(participants, "p-main", new Map([["p-drew", "compacting" as const]]), tasks);
  assert.deepEqual(compacting.current.map((row) => [row.participant.handle, row.status, row.statusLabel]), [["drew", "running", "Compacting"], ["taylor", "idle", undefined]]);
});

test("with nobody running or waiting, the members panel lists every member directly: no Previous group", () => {
  const messages = chat();
  const answered = new Map([...latestTaskByMember(messages)].map(([id, task]) => [id, { ...task, item: { ...task.item, status: "answered" as const } }]));
  const rows = sessionsMemberRows(participants, "p-main", new Map(), answered);
  assert.deepEqual(rows.current.map((row) => [row.participant.handle, row.status]), [["drew", "done"], ["gera", "done"], ["taylor", "idle"]]);
  assert.deepEqual(rows.previous, []);
  // One member waiting for the User is enough for the grouping to return.
  const waiting = sessionsMemberRows(participants, "p-main", new Map([["p-taylor", "pending" as const]]), answered);
  assert.deepEqual(waiting.current.map((row) => row.participant.handle), ["taylor"]);
  assert.deepEqual(waiting.previous.map((row) => row.participant.handle), ["drew", "gera"]);
});

test("no turn-finished note is on the main timeline of the sessions view, the main session's own included", () => {
  const note = (id: string, participantId: string) => ({
    id, role: "system", content: "Done", createdAt: at(20), status: "done",
    metadata: { appMessageSource: "app_turn_finished_note", turnFinishedNote: { messageId: "gera-reply", participantId, participantLabel: "@x" } }
  }) as ChatMessage;
  const messages = [...chat(), note("note-gera", "p-gera"), note("note-main", "p-main")];
  const index = buildSessionsViewIndex(messages, "p-main");
  assert.equal(isSessionsHiddenTurnFinishedNote(messages.at(-2)!), true);
  assert.equal(isSessionsHiddenTurnFinishedNote(messages.at(-1)!), true);
  assert.equal(isSessionsHiddenTurnFinishedNote(messages[0]!), false);
  const main = mainTimelineMessages(messages, index).map((entry) => entry.id);
  assert.ok(!main.includes("note-main") && !main.includes("note-gera"));
});

test("a task card with several tasks counts the running ones, and never says members", () => {
  assert.equal(sessionsTaskGroupLabel(["running", "done", "running"]), "3 tasks · 2 running");
  assert.equal(sessionsTaskGroupLabel(["done", "failed"]), "2 tasks");
});

test("a scheduled task's wake-up of one member is part of that member's session, a wake-up of the main session stays on the timeline", () => {
  const wakeDrew = message("script-drew", "script", 50, { metadata: { askedParticipantIds: ["p-drew"] } as ChatMessage["metadata"] });
  const wakeMain = message("script-main", "script", 51, { metadata: { askedParticipantIds: ["p-main"] } as ChatMessage["metadata"] });
  const quiet = message("script-none", "script", 52);
  const messages = [wakeDrew, wakeMain, quiet];
  const index = buildSessionsViewIndex(messages, "p-main");
  assert.deepEqual(mainTimelineMessages(messages, index).map((entry) => entry.id), ["script-main", "script-none"]);
  assert.deepEqual(memberSessionMessages(messages, "p-drew", index).map((entry) => entry.id), ["script-drew"]);
});

test("a compaction's line is in the compacted member's session, the main session's own on the main timeline; only a finished one is a line", () => {
  const compaction = (id: string, participantId: string, outcome: "completed" | "failed" | "no-active-session"): ChatMessage =>
    message(id, "system", 40, { content: `Compacted @${participantId.slice(2)} context.`, metadata: { compaction: { triggeredBy: "user", participantId, outcome, instructionsProvided: false } } });
  const mainDone = compaction("main-compacted", "p-main", "completed");
  const drewDone = compaction("drew-compacted", "p-drew", "completed");
  const drewFailed = compaction("drew-failed", "p-drew", "failed");
  const mainNothing = compaction("main-nothing", "p-main", "no-active-session");
  const messages = [...chat(), mainDone, drewDone, drewFailed, mainNothing];
  const index = buildSessionsViewIndex(messages, "p-main");
  assert.deepEqual(sessionsViewLane(mainDone, index), { kind: "main" });
  assert.deepEqual(sessionsViewLane(drewDone, index), { kind: "member", participantId: "p-drew" });
  assert.deepEqual(sessionsViewLane(drewFailed, index), { kind: "member", participantId: "p-drew" }, "a failed one belongs to its member too, though it shows no line");
  assert.ok(memberSessionMessages(messages, "p-drew", index).some((entry) => entry.id === "drew-compacted"));
  assert.ok(!mainTimelineMessages(messages, index).some((entry) => entry.id === "drew-compacted"), "a member's compaction is not on the main timeline");
  assert.deepEqual(sessionsCompactionLineOf(mainDone), { participantId: "p-main" }, "a line from before the CLI was recorded");
  const recorded = { ...drewDone, metadata: { compaction: { ...drewDone.metadata!.compaction!, cli: "codex-cli" as const } } };
  assert.deepEqual(sessionsCompactionLineOf(recorded), { participantId: "p-drew", cli: "codex-cli" });
  const unknownCli = { ...drewDone, metadata: { compaction: { ...drewDone.metadata!.compaction!, cli: "openai" as never } } };
  assert.deepEqual(sessionsCompactionLineOf(unknownCli), { participantId: "p-drew" }, "a CLI it does not know is left out");
  assert.equal(sessionsCompactionLineOf(drewFailed), undefined, "a failed compaction is said as a warning, not as this line");
  assert.equal(sessionsCompactionLineOf(mainNothing), undefined);
  assert.equal(sessionsCompactionLineOf({ ...mainDone, role: "participant" }), undefined, "only the app's own line");
  assert.equal(sessionsCompactionLineOf(message("plain", "system", 41)), undefined);
});

test("a provider switch's line is in the switched member's session, the main session's own on the main timeline", () => {
  const switched = (id: string, participantId: string): ChatMessage =>
    message(id, "system", 40, { content: `@${participantId.slice(2)}: Codex (gpt-6.3-astra) → Claude Code (opus), moved ~1k tokens`, metadata: { providerSwitch: { participantId } } });
  const messages = [...chat(), switched("main-switched", "p-main"), switched("drew-switched", "p-drew")];
  const index = buildSessionsViewIndex(messages, "p-main");
  assert.deepEqual(sessionsViewLane(messages.at(-2)!, index), { kind: "main" });
  assert.deepEqual(sessionsViewLane(messages.at(-1)!, index), { kind: "member", participantId: "p-drew" });
  assert.ok(!mainTimelineMessages(messages, index).some((entry) => entry.id === "drew-switched"));
});

test("a compaction's line says what the member's CLI says after it", () => {
  assert.equal(sessionsCompactionLineText("claude-code"), "Conversation compacted");
  assert.equal(sessionsCompactionLineText("gemini-cli"), "Conversation compacted");
  assert.equal(sessionsCompactionLineText("codex-cli"), "Context compacted");
  assert.equal(sessionsCompactionLineText(undefined), "Conversation compacted", "a member no longer in the chat");
});

test("a compaction line's words: the CLI it names, else the compacted member's own, one rule for the desktop and the phone", () => {
  const line = (cli?: "claude-code" | "codex-cli" | "gemini-cli", outcome: "completed" | "failed" = "completed"): Pick<ChatMessage, "role" | "metadata"> => ({
    role: "system", metadata: { compaction: { triggeredBy: "user", participantId: "p-drew", outcome, instructionsProvided: false, ...(cli ? { cli } : {}) } }
  });
  const members = [{ id: "p-main", kind: "claude-code" }, { id: "p-drew", kind: "codex-cli" }];
  assert.equal(sessionsCompactionLineWords(line("claude-code"), members), "Conversation compacted", "the CLI that compacted wins over the member's current one");
  assert.equal(sessionsCompactionLineWords(line(), members), "Context compacted", "an older line reads its member's CLI");
  assert.equal(sessionsCompactionLineWords(line(), []), "Conversation compacted", "a member no longer in the chat");
  assert.equal(sessionsCompactionLineWords(line(), [{ id: "p-drew", kind: "" }]), "Conversation compacted", "a member whose CLI is not known");
  assert.equal(sessionsCompactionLineWords(line("codex-cli", "failed"), members), undefined, "a failed compaction leaves no line");
});

test("the main session's answer to a member's question is in that member's session and a Replied row on the main timeline from its first token", () => {
  const question = message("drew-asks", "participant", 30, { participantId: "p-drew", metadata: { participantRequest: batch("b-ask", "p-drew", [item("p-main", "running", 30)]) } });
  const streaming = message("main-answering", "participant", 31, {
    participantId: "p-main", status: "pending", content: "Use the",
    metadata: { sourceMessageId: "drew-asks", participantRequestBatchId: "b-ask", runId: "r1" }
  });
  const ownTurn = message("main-own", "participant", 32, { participantId: "p-main", metadata: { sourceMessageId: "ask", runId: "r2" } });
  const messages = [...chat(), question, streaming, ownTurn];
  const index = buildSessionsViewIndex(messages, "p-main");
  assert.deepEqual(sessionsViewLane(streaming, index), { kind: "member", participantId: "p-drew" }, "its home is drew's session");
  assert.equal(sessionsAnsweredMemberOf(streaming, index), "p-drew", "no reply id yet: told by the request it answers");
  assert.deepEqual(sessionsViewLane(ownTurn, index), { kind: "main" });
  assert.equal(sessionsAnsweredMemberOf(ownTurn, index), undefined);
  assert.ok(memberSessionMessages(messages, "p-drew", index).some((entry) => entry.id === "main-answering"));
  assert.ok(mainTimelineMessages(messages, index).some((entry) => entry.id === "main-answering"));
  assert.ok(!memberSessionMessages(messages, "p-drew", index).some((entry) => entry.id === "main-own"), "its own turn is not drew's");
  const otherBatch = { ...streaming, id: "main-other", metadata: { ...streaming.metadata, participantRequestBatchId: "b-other" } };
  assert.equal(sessionsAnsweredMemberOf(otherBatch, index), undefined, "a message of another request is not marked by this one");
  assert.ok(!memberSessionMessages([...messages, otherBatch], "p-drew", buildSessionsViewIndex([...messages, otherBatch], "p-main")).some((entry) => entry.id === "main-other"));
});

test("a reply that closes a member's request but answers something else stays whole, also where what it answers is not held (the phone gets no hidden answer to a card)", () => {
  const question = message("drew-asks", "participant", 30, { participantId: "p-drew", metadata: { participantRequest: batch("b-ask", "p-drew", [item("p-main", "answered", 30, "main-says")]) } });
  const reply = message("main-says", "participant", 32, { participantId: "p-main", metadata: { sourceMessageId: "card-answer", runId: "r1" } });
  const cardAnswer = message("card-answer", "user", 31, { metadata: { hiddenFromTimeline: true, sourceMessageId: "main-1" } });
  for (const messages of [[...chat(), question, cardAnswer, reply], [...chat(), question, reply]]) {
    const index = buildSessionsViewIndex(messages, "p-main");
    assert.deepEqual([sessionsAnsweredMemberOf(reply, index), sessionsViewLane(reply, index)], [undefined, { kind: "main" }]);
    assert.ok(memberSessionMessages(messages, "p-drew", index).includes(reply), "drew's session has it too");
  }
});

test("the main session's continuation after its own request was answered answers no member and stays off members' sessions", () => {
  const asks = message("main-asks", "participant", 50, { participantId: "p-main", metadata: { participantRequest: batch("b-main", "p-main", [item("p-drew", "answered", 50, "drew-says")], { autoResumeMessageId: "main-goes-on" }) } });
  const drewSays = message("drew-says", "participant", 51, { participantId: "p-drew", content: "Done." });
  const goesOn = message("main-goes-on", "participant", 52, { participantId: "p-main", content: "Drew is done.", metadata: { sourceMessageId: "main-asks" } });
  const messages = [...chat(), asks, drewSays, goesOn];
  const index = buildSessionsViewIndex(messages, "p-main");
  assert.equal(sessionsAnsweredMemberOf(goesOn, index), undefined);
  assert.ok(mainTimelineMessages(messages, index).some((entry) => entry.id === "main-goes-on"));
  assert.ok(!memberSessionMessages(messages, "p-drew", index).some((entry) => entry.id === "main-goes-on"));
  assert.equal(sessionsAnsweredMemberOf(drewSays, index), undefined, "a member's own reply is not the main session's answer");
});

test("a task the main session gives while it answers a member lands in that answer, not on its own", () => {
  const question = message("gera-asks", "participant", 60, { participantId: "p-gera", metadata: { participantRequest: batch("b-gera", "p-gera", [item("p-main", "running", 60)]) } });
  const answer = message("main-answers-gera", "participant", 61, { participantId: "p-main", status: "pending", content: "", metadata: { sourceMessageId: "gera-asks", participantRequestBatchId: "b-gera", runId: "r9" } });
  const task = message("main-delegates", "participant", 62, { participantId: "p-main", metadata: { sourceMessageId: "gera-asks", participantRequest: batch("b-del", "p-main", [item("p-taylor", "running", 62)]) } });
  const messages = [...chat(), question, answer, task];
  const index = buildSessionsViewIndex(messages, "p-main");
  const main = mainTimelineMessages(messages, index);
  const placement = sessionsTaskPlacement(main, index);
  assert.deepEqual(placement.tasksByReplyId.get("main-answers-gera")?.map((entry) => entry.id), ["main-delegates"]);
  assert.ok(placement.placedTaskIds.has("main-delegates"));
  assert.deepEqual(placement.tasksByReplyId.get("main-answer"), undefined, "an answer whose turn gave no task holds none");
  assert.ok(!placement.tasksByReplyId.has("main-1") || !placement.tasksByReplyId.get("main-1")!.some((entry) => entry.id === "main-delegates"), "the task is not pulled into another turn's reply");
});

test("a Replied row reads like a task's: the member's title and logo, the answer's state, first line and time", () => {
  const member = { id: "p-drew", title: "Restyle the login button", kind: "codex-cli" as const };
  const base = { participantId: "p-main", metadata: { sourceMessageId: "q", turnStartedAt: at(30) } };
  const running = sessionsReplyEntry(message("a", "participant", 31, { ...base, status: "pending", content: "Use the\nstaging config" }), member);
  assert.deepEqual(running, { messageId: "a", participantId: "p-drew", title: "Restyle the login button", kind: "codex-cli", status: "running", since: at(30), line: "Use the" });
  const done = sessionsReplyEntry(message("a", "participant", 31, { ...base, content: "## Use **staging**\n\nDetails", metadata: { ...base.metadata, workedMs: 6000 } }), member, (text) => text, (text) => text.replace("staging", "Staging"));
  assert.deepEqual(done, { messageId: "a", participantId: "p-drew", title: "Restyle the login button", kind: "codex-cli", status: "done", durationMs: 6000, line: "Use Staging" },
    "its first line without markdown, read by the view's mention rule; its time is how long its turn worked");
  const failed = sessionsReplyEntry(message("a", "participant", 31, { ...base, status: "error", content: "@main failed: limit" }), member, (text) => text.replace("@main ", ""));
  assert.equal(failed?.status, "failed");
  assert.equal(failed?.line, "failed: limit", "a failure is worded by the app's rule");
  const stopped = sessionsReplyEntry(message("a", "participant", 31, { ...base, status: "error", content: "partial", metadata: { ...base.metadata, terminalReason: "user-stopped" } }), member);
  assert.deepEqual([stopped?.status, stopped?.line, stopped?.lineMuted], ["stopped", "Stopped", true]);
  const cut = sessionsReplyEntry(message("a", "participant", 31, { ...base, content: "Use the", metadata: { ...base.metadata, turnContinues: true } }), member);
  assert.deepEqual([cut?.status, cut?.line], ["done", "Use the"], "a part a message delivered now joined: the turn goes on, nothing was stopped");
  assert.equal(sessionsReplyEntry(message("a", "participant", 31, { ...base, content: " ", metadata: { ...base.metadata, turnContinues: true } }), member), undefined, "such a part that wrote nothing answered no one: no row");
  const removed = sessionsReplyEntry(message("a", "participant", 31, { ...base, content: "" }), { id: "p-gone", title: "Agent" });
  assert.deepEqual([removed?.status, removed?.kind, removed?.line], ["done", undefined, undefined], "no provider known: no logo; nothing written: no line");
  assert.equal(SESSIONS_REPLIED_SUMMARY, "Replied");
});

test("a chat far above the User's size (her largest main-session chat: 576 messages, 24 questions to the main session) with 3000 answers is laid out in linear time", () => {
  const messages: ChatMessage[] = [];
  for (let turn = 0; turn < 3000; turn += 1) {
    const asker = turn % 2 ? "p-drew" : "p-gera";
    messages.push(message(`q${turn}`, "participant", 0, { participantId: asker, metadata: { participantRequest: batch(`bq${turn}`, asker, [item("p-main", "answered", 0, `a${turn}`)]) } }));
    messages.push(message(`a${turn}`, "participant", 0, { participantId: "p-main", content: "x".repeat(400), metadata: { sourceMessageId: `q${turn}`, participantRequestBatchId: `bq${turn}` } }));
    messages.push(message(`u${turn}`, "user", 0, { metadata: { askedParticipantIds: ["p-main"] } }));
  }
  const started = performance.now();
  const index = buildSessionsViewIndex(messages, "p-main");
  const main = mainTimelineMessages(messages, index);
  sessionsTaskPlacement(main, index);
  const drew = memberSessionMessages(messages, "p-drew", index);
  for (const entry of main) {
    const answered = sessionsAnsweredMemberOf(entry, index);
    if (answered) sessionsReplyEntry(entry, { id: answered, title: "A task" });
  }
  const elapsed = performance.now() - started;
  assert.equal(main.length, 6000, "every answer and every message of the User");
  assert.equal(drew.length, 3000, "drew's questions and the answers to them");
  assert.ok(elapsed < 250, `laid out in ${elapsed.toFixed(1)} ms`);
});

test("the main session's tasks are shown inside the reply of the turn that gave them", () => {
  const ask = message("ask-2", "user", 40, { metadata: { askedParticipantIds: ["p-main"] } });
  const reply = message("reply-2", "participant", 41, { participantId: "p-main", status: "pending", content: "", metadata: { sourceMessageId: "ask-2", runId: "r" } });
  const taskA = message("task-a", "participant", 42, { participantId: "p-main", metadata: { sourceMessageId: "ask-2", participantRequest: batch("ba", "p-main", [item("p-drew", "running", 42)]) } });
  const taskB = message("task-b", "participant", 43, { participantId: "p-main", metadata: { sourceMessageId: "ask-2", participantRequest: batch("bb", "p-main", [item("p-gera", "running", 43)]) } });
  const orphan = message("task-c", "participant", 44, { participantId: "p-main", metadata: { sourceMessageId: "elsewhere", participantRequest: batch("bc", "p-main", [item("p-taylor", "running", 44)]) } });
  const messages = [ask, reply, taskA, taskB, orphan];
  const index = buildSessionsViewIndex(messages, "p-main");
  const placement = sessionsTaskPlacement(mainTimelineMessages(messages, index), index);
  assert.deepEqual(placement.tasksByReplyId.get("reply-2")?.map((entry) => entry.id), ["task-a", "task-b"]);
  assert.deepEqual([...placement.placedTaskIds], ["task-a", "task-b"]);
  assert.ok(!placement.placedTaskIds.has("task-c"), "a task without its reply stays on its own");
});

test("a member no longer in the chat is a former member with a readable session", () => {
  const messages = chat();
  const current = participants.filter((entry) => entry.id !== "p-gera" && entry.id !== "p-drew");
  assert.deepEqual(sessionsFormerMembers(messages, current, "p-main").map((entry) => [entry.id, entry.handle]), [["p-drew", "drew"], ["p-gera", "gera"]]);
  assert.deepEqual(sessionsFormerMembers(messages, participants, "p-main"), []);
  assert.equal(sessionsFormerMemberStatus(undefined), "idle");
  assert.equal(sessionsFormerMemberStatus({ status: "answered", createdAt: at(1) }), "done");
  assert.equal(sessionsFormerMemberStatus({ status: "running", createdAt: at(1) }), "idle", "a gone member is not shown running");
});

test("a former member keeps the provider its newest task named, so its logo stays", () => {
  const messages = chat().map((message) => {
    const batch = message.metadata?.participantRequest;
    if (!batch) return message;
    return { ...message, metadata: { ...message.metadata, participantRequest: { ...batch, items: batch.items.map((item) =>
      item.targetParticipantId === "p-gera" ? { ...item, targetKind: "gemini-cli" as const } : item) } } };
  });
  const current = participants.filter((entry) => entry.id !== "p-gera" && entry.id !== "p-drew");
  assert.deepEqual(sessionsFormerMembers(messages, current, "p-main").map((entry) => [entry.id, entry.kind]), [["p-drew", undefined], ["p-gera", "gemini-cli"]],
    "a task given before the provider was recorded leaves it unknown");
});

test("a stopped task's row says Stopped, muted", () => {
  const messages = chat();
  const byId = new Map(messages.map((entry) => [entry.id, entry]));
  const tasks = messages[3]!;
  const batch = tasks.metadata!.participantRequest!;
  const stopped = { ...batch, items: batch.items.map((item) => ({ ...item, status: "interrupted" as const, error: "Stopped by User." })) };
  const entries = sessionsTaskEntries(tasks, stopped, new Map(), sessionsMemberActivity(messages), byId, memberTitle);
  assert.deepEqual(entries.map((entry) => [entry.status, entry.line, entry.lineMuted]), [["stopped", "Stopped", true], ["stopped", "Stopped", true]]);
});

test("members are named by their task, not their handle", () => {
  assert.equal(sessionsMemberTitle({ handle: "drew" }, { prompt: "## Fix the login\n\nmore", targetHandle: "drew" }), "Fix the login");
  assert.equal(sessionsMemberTitle({ handle: "@drew" }), "Agent", "never a handle: a member with no task is Agent");
  assert.equal(sessionsMemberDetail({ provider: "Claude Code", model: "opus", roleLabel: "Member", roleConfigId: "generic-participant" }), "Claude Code · opus");
  assert.equal(sessionsMemberDetail({ provider: "Codex CLI", roleLabel: "Reviewer", roleConfigId: "reviewer" }), "Codex CLI · Reviewer");
  assert.equal(
    sessionsMemberDetail({ provider: "Claude Code", model: "Fable 5.2", effort: "Default effort", mode: "Bypass permissions", roleLabel: "Member", roleConfigId: "generic-participant" }),
    "Claude Code · Fable 5.2 · Default effort · Bypass permissions"
  );
  const summary = (tasks: number, messages: number) => sessionsDelegationSummary([...Array(tasks).fill({}), ...Array(messages).fill({ messageText: "Hi" })]);
  assert.deepEqual([summary(1, 0), summary(3, 0), summary(1, 2), summary(2, 1), summary(0, 1), summary(0, 2)],
    ["Delegated 1 task", "Delegated 3 tasks", "Delegated 1 task, sent 2 messages", "Delegated 2 tasks, sent 1 message", "Sent 1 message", "Sent 2 messages"]);
  assert.equal(withoutLeadingMention("@main Reply to me", "main"), "Reply to me");
  assert.equal(withoutLeadingMention("@mainframe is down", "main"), "@mainframe is down");
  assert.equal(withoutLeadingMention("@main", "main"), "@main", "nothing left: the text stays");
});

test("a task is named by its short title: the main session's, else its first sentence cut at a word", () => {
  const task = "Назови столицу Италии. Ответь ровно одним словом, без пояснений и пунктуации.";
  // The main session's own title wins, its whitespace tidied.
  assert.equal(sessionsTaskTitle({ prompt: task, title: "  Столица\n Италии " }), "Столица Италии");
  assert.equal(sessionsMemberTitle({ handle: "claude" }, { prompt: task, targetHandle: "claude", title: "Столица Италии" }), "Столица Италии");
  // Without one: the first sentence, without its full stop.
  assert.equal(sessionsTaskTitle({ prompt: task }), "Назови столицу Италии");
  assert.equal(sessionsTaskTitle({ prompt: "Which database did User pick? Answer in one word." }), "Which database did User pick?");
  assert.equal(sessionsTaskTitle({ prompt: "Review src/app.ts and report the bugs" }), "Review src/app.ts and report the bugs", "a dot inside a word ends no sentence");
  // A long sentence is cut at a word, 40 characters with its "…".
  const long = sessionsTaskTitle({ prompt: "Check the server logs for every failed login attempt since Monday and group them by reason." });
  assert.equal(long, "Check the server logs for every failed…");
  assert.ok(long.length <= 40);
  assert.equal(sessionsTaskTitle({ prompt: "## Fix the **login** button\nwith the new tokens" }), "Fix the login button", "markdown left out");
  assert.equal(sessionsTaskTitle({ prompt: "" }), "");
  assert.equal(sessionsMemberTitle({ handle: "@drew" }, { prompt: "", targetHandle: "drew" }), "Agent", "a task without text: Agent, never the handle");
  // One word longer than the room is cut inside it.
  assert.equal(shortenAtWord("x".repeat(60), 40), `${"x".repeat(39)}…`);
  assert.equal(shortenAtWord("Short enough", 40), "Short enough");
  // A given title is kept to 80 characters.
  assert.ok(sessionsTaskTitle({ prompt: "x", title: "word ".repeat(40) }).length <= 80);
});

test("a title that names a handle shows the word without its \"@\": the sessions view shows no handles", () => {
  // The main session's title for the task, kept with the member.
  assert.equal(sessionsMemberTitle({ handle: "y", taskTitle: "First, ask @main (with the tool)" }), "First, ask main (with the tool)");
  // A title given with the task, and a task's first line.
  assert.equal(sessionsMemberTitle({ handle: "z" }, { prompt: "x", targetHandle: "z", title: "Relay @y's answer to @main." }), "Relay y's answer to main.");
  assert.equal(sessionsMemberTitle({ handle: "z" }, { prompt: "@y run the tests. Then report.", targetHandle: "z" }), "y run the tests");
  // Every handle as a word, as the view's sentences quote a title; an e-mail address and a path stay as written.
  assert.equal(sessionsTitleWithoutHandles("Ask @gera, then @drew/x and @_bot."), "Ask gera, then drew/x and _bot.");
  assert.equal(sessionsMemberTitle({ taskTitle: "Mail a@b.dev the src/@x folder" }), "Mail a@b.dev the src/@x folder");
  assert.equal(sessionsTaskTitle({ prompt: "x", title: "Ask @main" }), "Ask main", "a task's row reads it the same way");
  // The title is cut after the "@"s are gone, so it keeps its full room, kept with the member or given with its task.
  const full = `@main ${"word ".repeat(14)}abcde`;
  assert.equal(full.length, 81);
  assert.equal(sessionsMemberTitle({ taskTitle: full }), full.slice(1));
  assert.equal(sessionsMemberTitle({}, { prompt: "x", targetHandle: "z", title: full }), full.slice(1));
  const line = `@y ${"word ".repeat(7)}abc. More.`;
  assert.equal(sessionsTaskTitle({ prompt: line }), line.slice(1, 41), "a first line is cut after its \"@\"s are gone too");
});

test("a member keeps the title its delegation gave it: a later task without one does not rename it", () => {
  const delegated = { ...item("p-drew", "answered", 3), prompt: "Implement new chats in General.", title: "Новые чаты в General" };
  const followUp = { ...item("p-drew", "running", 20), prompt: 'Two additions to your task "Новые чаты в General": also the phone.' };
  const messages = [
    message("delegate", "participant", 3, { participantId: "p-main", metadata: { participantRequest: batch("d1", "p-main", [delegated], { delegation: { start: "clean" } }) } }),
    message("follow-up", "participant", 20, { participantId: "p-main", metadata: { participantRequest: batch("f1", "p-main", [followUp]) } })
  ];
  const drew = participants[1]!;
  assert.equal(sessionsMemberTitle(drew, titleTaskByMember(messages).get("p-drew")?.item), "Новые чаты в General", "named by its delegation");
  assert.equal(latestTaskByMember(messages).get("p-drew")?.item.status, "running", "its state still follows its latest task");
  // A newer titled task (another delegation-style title) does rename it.
  const retitled = [...messages, message("again", "participant", 30, { participantId: "p-main", metadata: { participantRequest: batch("d2", "p-main", [{ ...item("p-drew", "running", 30), title: "Ход как в Claude Code" }]) } })];
  assert.equal(sessionsMemberTitle(drew, titleTaskByMember(retitled).get("p-drew")?.item), "Ход как в Claude Code");
  // Never titled: its first task names it, not the newest one.
  const untitled = [
    message("first", "participant", 3, { participantId: "p-main", metadata: { participantRequest: batch("u1", "p-main", [{ ...item("p-gera", "answered", 3), prompt: "Check the release feed." }]) } }),
    message("second", "participant", 9, { participantId: "p-main", metadata: { participantRequest: batch("u2", "p-main", [{ ...item("p-gera", "running", 9), prompt: "One more thing about it." }]) } })
  ];
  assert.equal(sessionsMemberTitle(participants[2]!, titleTaskByMember(untitled).get("p-gera")?.item), "Check the release feed");
  assert.equal(titleTaskByMember([]).size, 0);
});

test("a task the app made from a reply's mention is titled by that sentence, but never renames a member the main session titled", () => {
  const delegated = { ...item("p-drew", "answered", 3), prompt: "Implement new chats in General.", title: "Новые чаты в General" };
  const mentioned = { ...item("p-drew", "running", 20), prompt: "@gera appeared to request your input in this chat reply.\nRelevant excerpt: Could @drew check the release notes?", title: "Could check the release notes?" };
  const messages = [
    message("delegate", "participant", 3, { participantId: "p-main", metadata: { participantRequest: batch("d1", "p-main", [delegated], { delegation: { start: "clean" } }) } }),
    message("reply", "participant", 20, { participantId: "p-gera", metadata: { participantRequest: batch("i1", "p-gera", [mentioned], { source: "inferred" }) } })
  ];
  const drew = participants[1]!;
  assert.equal(sessionsMemberTitle(drew, titleTaskByMember(messages).get("p-drew")?.item), "Новые чаты в General", "the delegation still names it");
  assert.equal(sessionsTaskTitle(mentioned), "Could check the release notes?", "the task row reads the sentence, no @-names");
  // A member whose only task is such a one is named by it, as by a first task.
  const only = [message("reply", "participant", 20, { participantId: "p-gera", metadata: { participantRequest: batch("i1", "p-gera", [mentioned], { source: "inferred" }) } })];
  assert.equal(sessionsMemberTitle(drew, titleTaskByMember(only).get("p-drew")?.item), "Could check the release notes?");
});

test("a member held up by the User waits for her even while its run is live; a request that does not hold its turn, or a card its newer turn went past, does not", () => {
  const messages = chat();
  const approvals = [
    { status: "pending" as const, requesterParticipantId: "p-drew", toolName: "app_tool_permission" },
    { status: "pending" as const, requesterParticipantId: "p-gera", toolName: "app_scripts_request_change" },
    { status: "pending" as const, requesterParticipantId: "p-gera", toolName: "codex_auto_review_approval", resumeContext: { runId: "r1", triggerMessageId: "t1" } },
    { status: "approved" as const, requesterParticipantId: "p-taylor", toolName: "app_tool_permission" }
  ];
  const waiting = sessionsMembersWaitingForUser(messages, approvals);
  assert.deepEqual([...waiting].sort(), ["p-drew", "p-gera", "p-taylor"],
    "drew's tool permission, gera's Codex approval (it names its run) and taylor's open choice");
  assert.deepEqual([...sessionsMembersWaitingForUser(messages, [approvals[1]!])].sort(), ["p-taylor"], "a script request returns at once: gera works on");
  assert.equal(approvalHoldsTurn({ toolName: "app_connector_sign_in" }), true);
  assert.equal(approvalHoldsTurn({ toolName: "app_permissions_request_change" }), false);
  // taylor's choice is answered by a newer turn of its own: it went on.
  const later = [...messages, message("taylor-turn", "participant", 12, { participantId: "p-taylor", status: "pending", content: "" })];
  assert.equal(sessionsMembersWaitingForUser(later).has("p-taylor"), false, "a card from before its turn in progress");
  assert.equal(sessionsMemberStatus("running", undefined, undefined, true), "waiting", "a live run held up by her reads Waiting for you");
  assert.equal(sessionsMemberStatus("running", undefined, undefined, false), "running");
  const statuses = new Map([["p-drew", "running" as const], ["p-gera", "idle" as const], ["p-taylor", "running" as const]]);
  const rows = sessionsMemberRows(participants, "p-main", statuses, latestTaskByMember(messages), undefined, sessionsMembersWaitingForUser(messages, [approvals[0]!]));
  assert.deepEqual(rows.current.map((row) => [row.participant.id, row.status]), [["p-drew", "waiting"], ["p-taylor", "waiting"]]);
  // Its running task reads the same in the main session's reply.
  const entry = sessionsTaskEntries(messages[3]!, messages[3]!.metadata!.participantRequest!, statuses, sessionsMemberActivity(messages), new Map(), memberTitle, undefined, undefined, new Set(["p-drew"]));
  assert.equal(entry.find((item) => item.item.targetParticipantId === "p-drew")?.status, "waiting");
  assert.equal(sessionsMembersWaitingForUser([], undefined).size, 0);
});

test("a member is named by the title kept with it before any task read on this device", () => {
  const followUp = { ...item("p-drew", "running", 20), prompt: 'Two additions to your task "Новые чаты в General": the phone too.' };
  const kept = { ...participants[1]!, taskTitle: "  Новые чаты\n в General " };
  assert.equal(sessionsMemberTitle(kept, followUp), "Новые чаты в General", "the delegation is not among the loaded messages");
  assert.equal(sessionsMemberTitle(kept), "Новые чаты в General");
  assert.equal(sessionsMemberTitle({ ...kept, taskTitle: "" }, followUp), 'Two additions to your task "Новые чаты…', "none kept: the loaded task names it");
});

test("a task the app made from a reply that mentions a member is named by that sentence, with no @-names (the User, 2026-11-22)", () => {
  const title = (reply: string, handle?: string, options?: Parameters<typeof sessionsMentionSentenceTitle>[2]) => sessionsMentionSentenceTitle(reply, handle, options);
  const reply = "I checked the logs first. @claude is now in the chat, added from its saved preset with nothing asked of it. Nothing else changed.";
  assert.equal(title(reply, "claude"), "is now in the chat, added from its…", "its words as written");
  assert.equal(title("Done. Could @gera check the release notes?", "@gera"), "Could check the release notes?");
  assert.equal(title("Ask @drew and @gera, then tell me.", "gera"), "Ask and, then tell me", "every @-name goes, the sentence of the member asked");
  assert.equal(title("First line\n- @drew: review the plan\nMore", "drew"), "review the plan", "a line ends a sentence; list marks and the colon go");
  assert.equal(title("Mail me at me@example.com. Then @drew reads `@types/node` docs.", "drew"), "Then reads @types/node docs", "an address or a package is no @-name");
  assert.equal(title("@codex please run `npm test` and report the failures.", "codex"), "please run npm test and report the…", "inline code stays as its text");
  // A known member's handle goes wherever it stands; what it leaves empty goes too.
  const members = { handles: ["codex", "claude", "bob", "main"] };
  assert.equal(title("@codex/@claude, please both check the diff.", "codex", members), "please both check the diff");
  assert.equal(title("Thanks...@codex please check.", "codex", members), "Thanks... please check");
  assert.equal(title("Done.@codex please check.", "codex", members), "Done. please check");
  assert.equal(title("Owner: -@codex", "codex", members), "Owner");
  assert.equal(title("(@bob) please look", "bob", members), "please look");
  assert.equal(title("Waiting on @bob's review.", "bob", members), "Waiting on review");
  assert.equal(title("I asked @codex (and @claude) to check.", "codex", members), "I asked (and) to check");
  assert.equal(title("*@codex please check*", "codex", members), "please check");
  assert.equal(title("~~@codex~~ @claude please check", "claude", members), "please check");
  assert.equal(title("| @codex | run tests |", "codex", members), "run tests");
  assert.equal(title("<b>@codex</b> please check", "codex", members), "please check");
  assert.equal(title("@codex\u200B please check", "codex", members), "please check");
  assert.equal(title("me@claude.com wrote. @bob look", "bob", members), "look", "an address is not the member's handle");
  // Where the request was made from, when known.
  assert.equal(title("@bob first. Then @bob second.", "bob", { at: 17 }), "Then second");
  assert.equal(title("@claude", "claude"), SESSIONS_UNNAMED_TASK_TITLE);
  assert.equal(title("@claude @gera.", "claude", members), "Agent", "nothing but @-names: Agent");
  assert.equal(title("Version 1.5 is out. @drew please ship it.", "nobody"), "please ship it", "member not found: the sentence of the first @-name");
  assert.equal(title("", "drew"), "Agent");
  // A very long line costs the same as a short one.
  const long = `@codex ${"- ".repeat(50_000)}done`;
  const started = Date.now();
  assert.equal(title(long, "codex", members), "Agent");
  assert.ok(Date.now() - started < 200, "a long line is read only as far as a title needs");
  // A task kept from before such tasks were titled: from the words its text quotes, on the desktop and the phone (the same shared rule).
  const prompt = [
    "@main appeared to request your input in this chat reply.",
    "Relevant excerpt: I checked the logs first. @claude is now in the chat, added from its saved preset.",
    "",
    "First determine whether you are the primary/direct addressee of this request."
  ].join("\n");
  assert.equal(sessionsTaskTitle({ prompt, targetHandle: "claude" }), "is now in the chat, added from its…");
  assert.equal(sessionsMemberTitle({ handle: "claude" }, { prompt, targetHandle: "claude" }), "is now in the chat, added from its…");
  assert.equal(sessionsTaskTitle({ prompt, targetHandle: "claude", title: "is now in the chat" }), "is now in the chat", "its own title, when made with one");
  // A quote cut inside a word drops that word.
  const cut = `@main appeared to request your input in this chat reply.\nRelevant excerpt: rom the previous run we saw that the config loader fails whenever it starts cold and the cache is empty, so @bob runs it again.`;
  assert.equal(sessionsTaskTitle({ prompt: cut, targetHandle: "bob" }), "the previous run we saw that the…");
  assert.equal(sessionsTaskTitle({ prompt: "@main appeared to request your input in this chat reply. Then more." }), "main appeared to request your input in…",
    "only the app's own two lines are read as such a task (its first sentence, no \"@\")");
});

test("a task entry carries its title, its state, its time and one line of its result", () => {
  const messages = chat();
  const byId = new Map(messages.map((entry) => [entry.id, entry]));
  const tasks = messages[3]!;
  const entries = sessionsTaskEntries(tasks, tasks.metadata!.participantRequest!, new Map([["p-drew", "running" as const]]), sessionsMemberActivity(messages), byId, memberTitle);
  assert.deepEqual(entries.map((entry) => [entry.item.targetParticipantId, entry.title, entry.status, entry.since, entry.line]), [
    ["p-drew", "Task for drew", "running", at(8), undefined],
    ["p-gera", "Task for gera", "done", undefined, "Done: the token refresh is fixed"]
  ]);
  assert.equal(entries[1]!.durationMs, 0);
});

test("a plain message names its member and how it begins, with no state and no time; only its own end is said under it", () => {
  const messages = chat();
  const byId = new Map(messages.map((entry) => [entry.id, entry]));
  const activity = sessionsMemberActivity(messages);
  const entryOf = (given: Partial<ChatParticipantRequestItem>, extra: Partial<ChatParticipantRequestBatch> = {}, roster: "running" | "pending" = "running") =>
    sessionsTaskEntries({ id: "m" }, batch("b", "p-main", [{ ...item("p-drew", "running", 3), prompt: "@drew For your information. No reply\nneeded", ...given }], extra),
      new Map([["p-drew", roster]]), activity, byId, memberTitle, undefined, undefined, new Set(["p-drew"]))[0]!;
  const sent = entryOf({});
  assert.deepEqual([sent.title, sent.messageText, sent.line, sent.since, sent.durationMs], ["Title of p-drew", "For your information. No reply", undefined, undefined, undefined]);
  assert.equal(entryOf({}, {}, "pending").line, undefined, "that the member waits for her is its own state");
  const lineOf = (given: Partial<ChatParticipantRequestItem>) => { const entry = entryOf(given); return [entry.line, entry.lineMuted, entry.durationMs]; };
  assert.deepEqual(lineOf({ status: "answered", replyMessageId: "gera-reply" }), ["Done: the token refresh is fixed", undefined, undefined]);
  assert.deepEqual(lineOf({ status: "failed", error: "No quota.\nmore" }), ["No quota.", undefined, undefined]);
  assert.deepEqual(lineOf({ status: "interrupted" }), ["Stopped", true, undefined]);
  const said = (given: Partial<ChatParticipantRequestItem>) => { const entry = entryOf(given); return [entry.line, sessionsSaidUnder(entry)]; };
  assert.deepEqual([said({ status: "denied" }), said({ status: "pending_approval" }), said({})], [[undefined, "Failed"], [undefined, "Waiting for you"], [undefined, undefined]],
    "only the message's row, which has no dot, says its state: the side panel reads the line beside a state of its own");
  assert.deepEqual([sessionsMessageText("@drew\nThe colour is settled.", "drew"), sessionsMessageText("@drew", "drew")], ["The colour is settled.", ""]);
  // A task says so by itself, in old chats too; what the app made of a mention is as it was.
  for (const task of [entryOf({}, { delegation: { start: "clean" } }), entryOf({ title: "Fix it" }), entryOf({ taskId: "task-1" }), entryOf({}, { source: "inferred" })]) {
    assert.deepEqual([task.messageText, task.status, task.since === undefined], [undefined, "waiting", true]);
  }
});

test("a turn a request joined is counted whole: by the member's row from its beginning, by its task with the parts before", () => {
  const part = message("part", "participant", 1, { participantId: "p-drew", metadata: { turnContinues: true, workedMs: 230_000 } });
  const joined = (extra: Partial<ChatMessage>) => message("joined", "participant", 5, { participantId: "p-drew", ...extra,
    metadata: { runId: "run", turnStartedAt: at(5), turnBeganAt: at(1), ...extra.metadata } });
  assert.equal(memberRunningSince("p-drew", [part, joined({ status: "pending" })]), at(1));
  const byId = new Map([part, joined({ metadata: { workedMs: 60_000 } })].map((entry) => [entry.id, entry]));
  const given = item("p-drew", "answered", 1, "joined");
  assert.equal(sessionsTaskDurationMs({ ...given, earlierReplyMessageIds: ["part"] }, byId), 290_000);
  assert.equal(sessionsTaskDurationMs(given, byId), 60_000);
  assert.equal(turnWorkedMs(joined({ metadata: { workedMs: 60_000 } })), 300_000, "what the turn changed says the whole turn's time");
});

test("a request taken back is not in the member's session", () => {
  const request = (id: string, minute: number) =>
    message(id, "participant", minute, { participantId: "p-main", metadata: { participantRequest: batch(id, "p-main", [item("p-drew", "running", minute)]) } });
  const messages = [request("task", 1), request("later", 2), request("gone", 3),
    message("mark", "system", 5, { metadata: { takenBack: { participantId: "p-drew", messageId: "gone" }, hiddenFromTimeline: true } })];
  assert.deepEqual(memberSessionMessages(messages, "p-drew", buildSessionsViewIndex(messages, "p-main")).map((entry) => entry.id), ["task", "later"]);
  const latest = (ids: string[]) => latestTaskByMember(messages.filter((entry) => ids.includes(entry.id))).get("p-drew")?.messageId;
  assert.deepEqual([latest(["later", "gone", "mark"]), latest(["gone", "mark"])], ["later", "gone"], "nor does it set the state of the member's row, unless it was its only one");
});

test("the member-added card of the main session's delegation is not shown; cards that need the User stay", () => {
  const added = { status: "auto-applied" as const, toolName: "app_participants_request_change", requesterParticipantId: "p-main", request: { operations: [{ type: "add_new_participant_to_chat" }] } } as Parameters<typeof isMainSessionDelegationRosterCard>[0];
  assert.equal(isMainSessionDelegationRosterCard(added, "p-main"), true);
  assert.equal(isMainSessionDelegationRosterCard({ ...added, status: "pending" }, "p-main"), false, "waits for the User");
  assert.equal(isMainSessionDelegationRosterCard({ ...added, requesterParticipantId: "p-drew" }, "p-main"), false, "another member's change");
  assert.equal(isMainSessionDelegationRosterCard({ ...added, request: { operations: [{ type: "remove_participant_from_chat" }] } } as typeof added, "p-main"), false, "a removal");
});

test("a member's handle is its chip only as an exact @handle of a current or former member; everything else stays as written", () => {
  const members = new Set(["gera", "drew-2"]);
  const isMember = (key: string): boolean => members.has(key);
  const pieces = (text: string) => sessionsMentionPieces(text, isMember);
  assert.deepEqual(pieces("Asked @gera and @Drew-2, then @main and @nobody."), [
    { text: "Asked " }, { handle: "gera" }, { text: " and " }, { handle: "Drew-2" }, { text: ", then @main and @nobody." }
  ], "members by their handle in any case; the main session and nobody as written");
  assert.deepEqual(sessionsMentionPieces("@main ping @gera", isMember, (key) => key === "main"), [
    { text: "main" }, { text: " ping " }, { handle: "gera" }
  ], "the main session's handle is a plain word without its @ (the sessions view has no handles)");
  assert.deepEqual(pieces("@gera"), [{ handle: "gera" }]);
  assert.deepEqual(pieces("ask @gera now"), [{ text: "ask " }, { handle: "gera" }, { text: " now" }]);
  assert.deepEqual(pieces("(@gera), @gera: @gera."), [{ text: "(" }, { handle: "gera" }, { text: "), " }, { handle: "gera" }, { text: ": " }, { handle: "gera" }, { text: "." }]);
  for (const asWritten of [
    "npm i @gera/node", // a package name
    "node_modules/@gera", // a path
    "mail me at me@gera", // an e-mail address
    "@@gera", "x.@gera", "a-@gera",
    "@gera_x and @gerah", // a longer word
    "@gera-", // a longer handle
    `@${"g".repeat(33)}` // longer than a handle
  ]) {
    assert.deepEqual(pieces(asWritten), [{ text: asWritten }], asWritten);
  }
  members.add("g".repeat(32));
  assert.deepEqual(pieces(`@${"g".repeat(32)}`), [{ handle: "g".repeat(32) }], "a 32-character handle is one");
  assert.deepEqual(pieces(`@${"g".repeat(33)}`), [{ text: `@${"g".repeat(33)}` }], "33 is not");
  assert.deepEqual(pieces(""), []);
});

test("a member's running reply is the one it works on, not one queued behind it, from when its own turn began", () => {
  const messages = [
    message("running", "participant", 10, { participantId: "p-drew", status: "pending", metadata: { turnStartedAt: at(12) } }),
    message("queued", "participant", 15, { participantId: "p-drew", status: "pending", metadata: { turnQueued: true } }),
    message("queued-here", "participant", 16, { participantId: "p-drew", status: "pending", metadata: { queuedBehind: { handle: "drew" } } }),
    message("first", "participant", 20, { participantId: "p-ana", status: "pending" }),
    message("second", "participant", 21, { participantId: "p-ana", status: "pending" }),
    { ...message("no-time", "participant", 22, { participantId: "p-ana", status: "pending" }), createdAt: "" }
  ];
  const activity = sessionsMemberActivity(messages);
  assert.equal(activity.runningReply.get("p-drew")?.id, "running");
  assert.equal(activity.runningSince.get("p-drew"), at(12), "since its own turn began, not since it was made");
  assert.equal(activity.runningReply.get("p-ana")?.id, "first", "turns run one after another: the first started");
  assert.equal(activity.runningSince.get("p-ana"), at(20));
  // Every place that says since when a member works reads the same reply.
  assert.equal(memberRunningSince("p-drew", messages), at(12));
  assert.equal(sessionsTaskRunningSince({ targetParticipantId: "p-drew", createdAt: at(9) }, messages), at(12));
  assert.equal(sessionsTaskRunningSince({ targetParticipantId: "p-drew", createdAt: at(14) }, messages), at(14),
    "a task given after the turn in progress waits behind it: since it was given");
});

test("a reply its member's later turns went past, or of a run no longer live, is not the one it works on", () => {
  const messages = [
    message("stale", "participant", 1, { participantId: "p-drew", status: "pending", metadata: { runId: "run-old" } }),
    message("later-done", "participant", 5, { participantId: "p-drew", status: "done", metadata: { runId: "run-later" } }),
    message("now", "participant", 8, { participantId: "p-drew", status: "pending", metadata: { runId: "run-now" } }),
    message("post", "participant", 9, { participantId: "p-ana", status: "pending", metadata: { runId: "run-ana" } }),
    message("own-post", "participant", 10, { participantId: "p-ana", status: "done", metadata: { runId: "run-ana" } }),
    message("waiting-status", "participant", 11, { participantId: "p-ben", status: "pending", content: "Awaiting user approval.", metadata: { runId: "run-ben" } })
  ];
  const activity = sessionsMemberActivity(messages);
  assert.equal(activity.runningReply.get("p-drew")?.id, "now", "the member finished a later turn: the old reply is over");
  assert.equal(activity.runningReply.get("p-ana")?.id, "post", "a post of its own turn does not end it");
  assert.equal(activity.runningReply.has("p-ben"), false, "hidden from the timeline, as runningMessageForParticipant skips it");
  // The computer knows which runs are live: a reply of another run is over.
  const orphan = [
    message("orphan", "participant", 1, { participantId: "p-drew", status: "pending", metadata: { runId: "run-dead" } }),
    message("live", "participant", 8, { participantId: "p-drew", status: "pending", metadata: { runId: "run-live" } })
  ];
  assert.equal(sessionsMemberActivity(orphan).runningReply.get("p-drew")?.id, "orphan", "without live runs: the first started");
  assert.equal(sessionsMemberActivity(orphan, new Set(["run-live"])).runningReply.get("p-drew")?.id, "live");
  assert.equal(sessionsMemberActivity(orphan, new Set(["run-live"])).runningSince.get("p-drew"), at(8));
});

test("a member's turn on a machine runs from when its run there began, as its bubble counts it", () => {
  const messages = [
    message("remote", "participant", 10, { participantId: "p-drew", status: "pending", metadata: {
      runId: "run-remote", remoteRunStatus: { phase: "launching-session", label: "Starting", startedAt: at(13), updatedAt: at(13) } } })
  ];
  assert.equal(sessionsMemberActivity(messages).runningSince.get("p-drew"), at(13));
  assert.equal(memberRunningSince("p-drew", messages), at(13));
});

test("a task's notice from the server is shown, in the session of the member it woke; a notice a device wrote stays hidden", () => {
  const notice = { kind: "comment" as const, taskId: "t1", project: "/p", taskTitle: "Release v2.0", column: "In progress", participantId: "p-drew", reason: "assignee" as const, by: "@gera", body: "Hold the release." };
  const fromServer = message("notice", "system", 60, { content: "@gera commented on task", metadata: { taskNotice: notice, serverWriter: "server" } as ChatMessage["metadata"] });
  const forged = message("forged", "system", 61, { content: "@gera commented on task", metadata: { taskNotice: notice, serverWriter: "desktop-1" } as ChatMessage["metadata"] });
  assert.equal(isChatMessageHiddenFromTimeline(fromServer), false, "the card is drawn");
  assert.equal(isChatMessageHiddenFromTimeline(forged), true, "a device's copy is a plain system line, hidden");
  const messages = [...chat(), fromServer, forged];
  const index = buildSessionsViewIndex(messages, "p-main");
  assert.ok(memberSessionMessages(messages, "p-drew", index).some((entry) => entry.id === "notice"), "in the woken member's session");
  assert.ok(!mainTimelineMessages(messages, index).some((entry) => entry.id === "notice"), "not on the main timeline");
});
