import { sendNowPressedRunIds, stopRequestedRunIds, stopRunFromPhone } from "../outbox/sending.js";
import { sessionsMessageOf, sessionsRules } from "../sessions/sessionsState.js";
import { queuedSignature, syncQueuedRow } from "./queueRows.js";

/** The User's messages a member has not taken yet, by message id, by the
 *  desktop's rule (shared/waitingMessages.ts). */
export function waitingMessagesOf(messages, participantId) {
  const shared = sessionsRules();
  return shared && typeof shared.waitingMessages === "function" ? shared.waitingMessages(messages, participantId) : new Map();
}

/** Every member's waiting messages, by message id, as lists (the desktop's
 *  waitingMessagesOfAll): the main timeline keeps under a message what can
 *  be done for each member that has not taken it yet. */
export function waitingMessagesOfAllOf(messages) {
  const shared = sessionsRules();
  return shared && typeof shared.waitingMessagesOfAll === "function" ? shared.waitingMessagesOfAll(messages) : new Map();
}

/** The rows in the order the desktop shows them (shared/timelineBottom.ts):
 *  the replies being written last, the User's messages not taken yet under
 *  them, a taken one where it was taken. */
export function orderTimelineBottomRows(rows) {
  const shared = sessionsRules();
  if (!shared || typeof shared.orderTimelineBottom !== "function") return rows;
  const messages = rows.map(sessionsMessageOf);
  const messageByRow = new Map(rows.map(function (row, index) { return [row, messages[index]]; }));
  return shared.orderTimelineBottom(rows, function (row) { return messageByRow.get(row); }, function (row) { return row.createdAt; }, messages);
}

/** A reply that has not started: the sessions view draws no row for it, the
 *  message it answers says what can be done with it. */
export function isWaitingReplyRow(message) {
  const shared = sessionsRules();
  return Boolean(shared && typeof shared.isWaitingReply === "function" && shared.isWaitingReply(message));
}

/** What a row's waiting lines show, for the row's change check. */
export function waitingSignature(entry) {
  const queued = queuedSignature(entry);
  if (queued) return queued;
  const lines = entry.waiting;
  if (!lines || lines.length === 0) return undefined;
  return lines.map(function (waiting) {
    return [waiting.runId, waiting.behind ? waiting.behind.runId : "", isPressed(waiting), waiting.notTakenBy === undefined ? "-" : waiting.notTakenBy].join(":");
  }).join("|");
}

function isPressed(waiting) {
  return stopRequestedRunIds.has(waiting.runId) ||
    Boolean(waiting.behind && (stopRequestedRunIds.has(waiting.behind.runId) || sendNowPressedRunIds.has(waiting.behind.runId)));
}

/** Under a message its member has not taken yet: send it now, which
 *  lets the member take it at once (as the CLI's send-now; its reply so far
 *  is not stopped), or take it back. Left alone, the
 *  member takes it itself (as on the desktop). A line for each member that
 *  has not taken it, saying who when it went to several (as on the desktop). */
export function syncWaitingActions(item, entry) {
  if (syncQueuedRow(item, entry)) return;
  const shown = Array.from(item.children).filter(function (child) { return child.classList.contains("message-waiting"); });
  const signature = waitingSignature(entry);
  if (shown.length > 0 && shown.length === (entry.waiting || []).length && shown[0].dataset.waiting === signature) return;
  for (const line of shown) line.remove();
  if (!signature) return;
  for (const waiting of entry.waiting) {
    const line = waitingLine(entry, waiting);
    line.dataset.waiting = signature;
    item.append(line);
  }
}

function waitingLine(entry, waiting) {
  const line = document.createElement("div");
  line.className = "message-waiting";
  if (waiting.notTakenBy !== undefined) {
    const who = document.createElement("span");
    who.className = "message-waiting-who";
    who.textContent = waiting.notTakenBy ? "Not taken yet by " + waiting.notTakenBy : "Not taken yet";
    line.append(who);
  }
  if (waiting.behind) {
    line.append(waitingButton("is-send-now", "Send now", "Send this message now", waiting, function () {
      return stopRunFromPhone(waiting.behind.runId, undefined, { messageId: waiting.behind.messageId, participantId: waiting.participantId, sendNow: true, waitingRunId: waiting.runId });
    }));
  }
  line.append(waitingButton("is-take-back", "×", "Take this message back", waiting, function () {
    return stopRunFromPhone(waiting.runId, undefined, { messageId: entry.sourceId || entry.id, participantId: waiting.participantId });
  }));
  return line;
}

function waitingButton(className, text, label, waiting, press) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "message-waiting-action " + className;
  button.textContent = text;
  button.setAttribute("aria-label", label);
  button.disabled = isPressed(waiting);
  button.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
    if (button.disabled) return;
    for (const other of button.parentElement.querySelectorAll("button")) other.disabled = true;
    void press();
  });
  return button;
}
