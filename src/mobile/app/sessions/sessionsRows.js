import { render } from "../chat/render.js";
import { isWaitingReplyRow, waitingMessagesOf, waitingMessagesOfAllOf } from "../chat/waitingMessage.js";
import { selectedConversationId } from "../chats/openChat.js";
import { memberLocationLabel } from "../members/membersSheet.js";
import { enqueueRequestStop, enqueueTurnStop, sendNow, stopRequestedRunIds, turnOfRun } from "../outbox/sending.js";
import { recordSendFailure } from "../outbox/sendLog.js";
import {
  openTaskFolds, openWorkedFolds, sessionsCanStop, sessionsDelegationsOf, sessionsMemberDetailOf, sessionsMemberName,
  ownRequestWaitTasks, sessionsMemberSince, sessionsMemberTitleOf, sessionsRules, sessionsStateState, sessionsStopping, stopRequestedWaits
} from "./sessionsState.js";
import { sessionsRunningText } from "./sessionsStatus.js";
import { liveOrderOf, repliedAnswerStart } from "../chat/liveSteps.js";

/** Who asks a member's card on the main timeline: its member's id, name
 *  (its task, else Agent) and provider, for "… asks" over the card. */
export function sessionsMemberChoiceOf(state, participantId, participantLabel) {
  const member = state.members.find(function (candidate) { return candidate.id === participantId; });
  return { participantId: participantId || "", name: sessionsMemberName(member, participantLabel), kind: member ? member.kind : "" };
}

/** What can be done under a message for each member that has not taken it
 *  yet, saying who when it went to several members or several wait: its title, "" for the
 *  main session (named by nothing), as the desktop's chatWaitingLines. */
function waitingLinesOf(state, row, members) {
  if (!members || members.length === 0) return undefined;
  const several = members.length > 1 || (Array.isArray(row.addressees) && row.addressees.length > 1);
  return members.map(function (waiting) {
    return several ? { ...waiting, notTakenBy: waiting.participantId === state.mainId ? "" : sessionsMemberTitleOf(state, waiting.participantId) } : waiting;
  });
}

/** The rows of the main timeline (shared/mainSession.ts mainTimelineMessages):
 *  the User's messages to the main session, the main session's replies
 *  with the tasks each turn gave inside its "Worked for …" (its answers to
 *  members' requests as a "Replied" row in place of their text), what has no
 *  member (system lines) and the members' choices still waiting for the
 *  User. No avatars, threads or handles. */
export function sessionsMainRows(state) {
  const shared = sessionsRules();
  const rows = [];
  const waiting = waitingMessagesOfAllOf(state.messages);
  state.rows.forEach(function (row, position) {
    const message = state.messages[position];
    if (isWaitingReplyRow(message)) return;
    const base = { ...row, presentation: "sessions", replyCount: undefined, waiting: waitingLinesOf(state, row, waiting.get(message.id)) };
    if (state.openCardIds.has(message.id)) {
      // A member's choice waiting for her is pinned above the composer
      // (awaitingDock.js): no row of it here meanwhile.
      if (message.metadata.pendingChoice) return;
      rows.push({ ...base, memberChoice: sessionsMemberChoiceOf(state, row.participantId, row.participantLabel) });
      return;
    }
    if (!state.mainIds.has(message.id) || state.placement.placedTaskIds.has(message.id)) return;
    // The main session's compaction line: one muted line, as on the desktop.
    if (row.compaction) {
      const words = sessionsCompactionWordsOf(state, message);
      if (words) rows.push({ ...base, compactionLine: words });
      return;
    }
    if (shared.isMainSessionTaskMessage(message, state.index)) {
      // A task its turn's reply does not hold: its rows on their own.
      rows.push({ ...base, delegations: { standalone: true, entries: sessionsDelegationsOf(state, message) } });
      return;
    }
    // A scheduled task's post: its folded line, as on the desktop.
    if (row.script) {
      rows.push({ ...base, scriptPost: scriptPostOf(state, row) });
      return;
    }
    if (row.author === "you") {
      base.content = shared.withoutLeadingMention(String(row.content || ""), state.mainHandle);
    }
    // The main session's answer to a member's request: a "Replied" row in
    // place of its text, as on the desktop (its text is in the member's
    // session).
    // While it is written, its line is what it has streamed so far, never
    // the placeholder a running row carries until then.
    const replied = row.author === "agent" ? sessionsRepliedOf(state, row.status === "Running" ? { ...message, content: runningAnswerText(row) } : message) : undefined;
    if (replied) base.replied = replied;
    const tasks = state.placement.tasksByReplyId.get(message.id);
    // A part of a turn her next message joined, with nothing in it, is not
    // drawn (as in the CLI's transcript).
    if (row.turnContinues && !tasks && !String(row.content || "").trim() && !(Array.isArray(row.activity) && row.activity.length) &&
      !(Array.isArray(row.interimPosts) && row.interimPosts.length)) return;
    if (tasks && row.author === "agent") {
      const key = row.rowKey || row.id;
      const live = row.status === "Running";
      const continued = Boolean(row.turnContinues) && !live;
      base.delegations = {
        key: key, live: live, continued: continued, open: live || continued || openWorkedFolds.has(key),
        // A part its turn went on from: its steps folded into "N steps ›".
        ...(continued && openWorkedFolds.has(key) ? { stepsOpen: true } : {}),
        workedMs: typeof row.workedMs === "number" ? row.workedMs : undefined,
        // A finished turn's steps, which its fold opens to with its tasks
        // (while it runs they are under its "Working for …").
        ...(!live && Array.isArray(row.activity) && row.activity.length
          ? { activity: row.activity, activityMore: row.activityMore || 0, ...(row.activitySteps ? { activitySteps: row.activitySteps } : {}) } : {}),
        // The words its turn wrote before its final text (closed, they stay).
        ...(!live && Array.isArray(row.workedOrder) ? { workedOrder: row.workedOrder, author: row.author } : {}),
        summary: shared.sessionsDelegationSummary(tasks.reduce(function (count, task) {
          return count + (task.metadata.participantRequest ? task.metadata.participantRequest.items.length : 0);
        }, 0)),
        entries: tasks.flatMap(function (task) { return sessionsDelegationsOf(state, task); })
      };
    }
    rows.push(base);
  });
  return rows;
}

/** A running answer's words its "Replied" row's line is read from: those
 *  after its newest step or card (repliedAnswerStart; none yet: no line, its
 *  earlier words are the turn's), else all it has streamed. */
function runningAnswerText(row) {
  const order = liveOrderOf({ ...row, author: "agent", status: "Running" });
  return order ? order.text.slice(repliedAnswerStart(order)) : sessionsRunningText(row);
}

/** The main session's answer to a member as its "Replied" row (shared
 *  sessionsReplyEntry): the member's title and logo (a member removed since
 *  by the provider its tasks named), the answer's state, line and time, and
 *  the answer its session opens at. A phone app on rules from before has
 *  none, and its main timeline does not hold the answer either. */
function sessionsRepliedOf(state, message) {
  const shared = sessionsRules();
  if (typeof shared.sessionsAnsweredMemberOf !== "function" || typeof shared.sessionsReplyEntry !== "function") return undefined;
  const participantId = shared.sessionsAnsweredMemberOf(message, state.index);
  if (!participantId) return undefined;
  const member = state.members.find(function (candidate) { return candidate.id === participantId; }) ||
    state.formerMembers.find(function (candidate) { return candidate.id === participantId; });
  const names = state.viewNames;
  const appText = function (text) { return names ? shared.sessionsViewText(text, names) : text; };
  const wordsText = function (text) { return names && typeof shared.sessionsMentionText === "function" ? shared.sessionsMentionText(text, names) : text; };
  const kind = member && member.kind ? member.kind : "";
  const entry = shared.sessionsReplyEntry(message, { id: participantId, title: sessionsMemberTitleOf(state, participantId), ...(kind ? { kind: kind } : {}) }, appText, wordsText);
  if (!entry) return undefined;
  return {
    summary: shared.SESSIONS_REPLIED_SUMMARY || "Replied",
    participantId: participantId,
    kind: kind,
    title: entry.title,
    status: entry.status,
    line: entry.line || "",
    ...(entry.lineMuted ? { lineMuted: true } : {}),
    ...(entry.since ? { since: entry.since } : {}),
    ...(typeof entry.durationMs === "number" ? { durationMs: entry.durationMs } : {}),
    focus: message.id
  };
}

/** One member's whole session: what it was asked (its task folded to one
 *  line), its messages, the main session's answers to its questions and
 *  the User's messages to it, under a line saying what it does now. A
 *  member that has left the chat reads the same, without Stop. */
export function sessionsMemberSessionRows(state, member) {
  const shared = sessionsRules();
  const participantId = member.id;
  const ids = new Set(shared.memberSessionMessages(state.messages, participantId, state.index).map(function (message) { return message.id; }));
  const task = state.tasksByMember.get(participantId);
  const status = member.former ? shared.sessionsFormerMemberStatus(task ? task.item : undefined)
    : shared.sessionsMemberStatus(state.statusById.get(participantId), task ? task.item : undefined, state.activity.finishedAt.get(participantId),
      Boolean(state.waitingForUser && state.waitingForUser.has(participantId)), Boolean(state.ownRequestWaits && state.ownRequestWaits.has(participantId)));
  const ownWait = !member.former && status === "waiting" && state.ownRequestWaits ? state.ownRequestWaits.get(participantId) : undefined;
  const rows = [{
    rowKey: "member-session-head\u0000" + participantId, id: "member-session-head", conversationId: state.conversationId, author: "system",
    status: "Done", content: "", createdAt: "", presentation: "sessions",
    memberHead: {
      participantId: participantId,
      kind: member.kind || "",
      detail: sessionsMemberDetailOf(member),
      location: member.former ? "" : memberLocationLabel(member),
      status: status,
      ...(ownWait && typeof shared.sessionsOwnRequestWaitLabel === "function" ? { statusLabel: shared.sessionsOwnRequestWaitLabel(ownWait) }
        : !member.former && typeof shared.sessionsMemberStatusLabel === "function" && shared.sessionsMemberStatusLabel(state.statusById.get(participantId), status)
          ? { statusLabel: shared.sessionsMemberStatusLabel(state.statusById.get(participantId), status) } : {}),
      since: status === "running" ? sessionsMemberSince(state, participantId) : undefined,
      canStop: !member.former && sessionsCanStop(state, [participantId]),
      stopping: !member.former && sessionsStopping(state, [participantId])
    }
  }];
  let shown = 0;
  const waiting = waitingMessagesOf(state.messages, participantId);
  state.rows.forEach(function (drawn, position) {
    const message = state.messages[position];
    if (!ids.has(message.id)) return;
    shown += 1;
    if (isWaitingReplyRow(message)) return;
    // Its compaction line: one muted line, as on the desktop.
    if (drawn.compaction) {
      const words = sessionsCompactionWordsOf(state, message);
      if (words) rows.push({ ...drawn, presentation: "sessions", replyCount: undefined, compactionLine: words });
      return;
    }
    const batch = message.metadata.participantRequest;
    const given = batch && batch.requesterParticipantId !== participantId
      ? batch.items.find(function (item) { return item.targetParticipantId === participantId; })
      : undefined;
    // A question this member asked the main session reads alone, as on the
    // desktop: the main session is named by nothing.
    const asksMain = batch && batch.requesterParticipantId === participantId && typeof shared.withoutLeadingMention === "function";
    const base = { ...drawn, presentation: "sessions", replyCount: undefined,
      waiting: waiting.has(message.id) ? [waiting.get(message.id)] : undefined,
      ...(asksMain ? { content: shared.withoutLeadingMention(String(drawn.content || ""), state.mainHandle) } : {}) };
    if (drawn.script) {
      rows.push({ ...base, scriptPost: scriptPostOf(state, drawn) });
      return;
    }
    if (given) {
      const key = drawn.rowKey || drawn.id;
      rows.push({ ...base, taskFold: {
        label: batch.requesterParticipantId === state.mainId ? "Task" : "Task from " + sessionsMemberTitleOf(state, batch.requesterParticipantId),
        // The main session's words, by the view's mention rule.
        preview: state.viewNames && typeof shared.sessionsMentionText === "function"
          ? shared.sessionsMentionText(shared.firstTextLine(given.prompt), state.viewNames) : shared.firstTextLine(given.prompt),
        open: openTaskFolds.has(key)
      } });
      return;
    }
    // The main session's answer here is told apart by its provider's logo,
    // named by nothing.
    rows.push(drawn.author === "agent" && drawn.participantId === state.mainId ? { ...base, authorKind: state.mainMember ? state.mainMember.kind || "unknown" : "unknown" } : base);
  });
  if (shown === 0) {
    rows.push({ rowKey: "member-session-empty", id: "member-session-empty", conversationId: state.conversationId, author: "system",
      status: "Done", content: "", createdAt: "", presentation: "sessions", sessionsEmpty: "Nothing in this session yet." });
  }
  return rows;
}

/** A scheduled task's post as its folded line (scriptPost.js): its words
 *  without a leading mention of the main session, as her own messages read,
 *  its first line by the view's mention rule, and the task's name. */
function scriptPostOf(state, row) {
  const shared = sessionsRules();
  const content = String(row.content || "");
  const text = typeof shared.withoutLeadingMention === "function" ? shared.withoutLeadingMention(content, state.mainHandle) : content;
  const first = typeof shared.firstTextLine === "function" ? shared.firstTextLine(text) : text.trim().split("\n")[0];
  return {
    text: text,
    preview: state.viewNames && typeof shared.sessionsMentionText === "function" ? shared.sessionsMentionText(first, state.viewNames) : first,
    name: row.identified !== false && row.participantLabel ? row.participantLabel : "Scheduled task"
  };
}

/** A compaction line's words, as the desktop words it (shared
 *  sessionsCompactionLineWords): the CLI that compacted, else the member's. */
function sessionsCompactionWordsOf(state, message) {
  const shared = sessionsRules();
  return typeof shared.sessionsCompactionLineWords === "function"
    ? shared.sessionsCompactionLineWords(message, state.members) : undefined;
}

/** Asks the server to stop each of these members waiting on their own
 *  requests in a task (`{ participantId, requestMessageId }`), once each;
 *  returns how many it asked. */
async function enqueueOwnRequestWaitStops(conversationId, waits) {
  const fresh = waits.filter(function (wait) { return !stopRequestedWaits.has(wait.requestMessageId + "\u0000" + wait.participantId); });
  for (const wait of fresh) {
    const key = wait.requestMessageId + "\u0000" + wait.participantId;
    stopRequestedWaits.add(key);
    try {
      await enqueueRequestStop({ conversationId: conversationId, requestMessageId: wait.requestMessageId, participantId: wait.participantId });
    } catch (error) {
      // Nothing was queued: its Stop comes back.
      stopRequestedWaits.delete(key);
      throw error;
    }
  }
  return fresh.length;
}

/** The classic view's Stop of a member waiting on its own requests (its
 *  members sheet): the same request.stop the sessions view sends, for every
 *  task it waits in. */
export async function stopOwnRequestWaitFromPhone(participantId, requestMessageIds) {
  const conversationId = selectedConversationId();
  if (!conversationId || !participantId || !requestMessageIds || requestMessageIds.length === 0) return;
  const waits = requestMessageIds.map(function (requestMessageId) { return { participantId: participantId, requestMessageId: requestMessageId }; });
  if (await enqueueOwnRequestWaitStops(conversationId, waits) === 0) return;
  await render();
  await sendNow();
}

/** Stops every running turn of these members, each named to the server as
 *  a Stop from a row names it; one send for all of them. */
export async function stopMembersFromPhone(participantIds) {
  const conversationId = selectedConversationId();
  const state = sessionsStateState.lastSessionsState;
  if (!conversationId || !state || state.conversationId !== conversationId) return;
  const runs = participantIds.flatMap(function (id) { return state.runsByMember.get(id) || []; }).filter(function (run) {
    return !run.stopRequested && !stopRequestedRunIds.has(run.runId);
  });
  // Members waiting on their own requests in tasks have no turn to stop:
  // every task each waits in is stopped (the device that wrote it ends it).
  const waits = await enqueueOwnRequestWaitStops(conversationId, participantIds.flatMap(function (id) {
    const wait = state.ownRequestWaits && state.ownRequestWaits.get(id);
    return ownRequestWaitTasks(wait).map(function (requestMessageId) { return { participantId: id, requestMessageId: requestMessageId }; });
  }));
  if (runs.length === 0) {
    if (waits > 0) {
      await render();
      await sendNow();
    }
    return;
  }
  for (const run of runs) stopRequestedRunIds.add(run.runId);
  await render();
  for (const run of runs) {
    const turn = await turnOfRun(conversationId, run.runId, { messageId: run.messageId, participantId: run.participantId });
    if (!turn) {
      stopRequestedRunIds.delete(run.runId);
      await recordSendFailure({
        conversationId: conversationId, kind: "turn.stop", text: "Stop", cause: "phone",
        reason: "This phone does not know which message this run answers, so it could not name it to your server."
      });
      continue;
    }
    await enqueueTurnStop({ conversationId: conversationId, runId: turn.runId, rowRunId: turn.rowRunId, messageId: turn.messageId, participantId: turn.participantId, memberStop: true });
  }
  await sendNow();
}
