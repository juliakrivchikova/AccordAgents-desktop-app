// A finished reply's turn in the order it came (shared/liveReplyOrder.ts
// phoneWorkedOrder), as on the computer (chat-sessions-activity.tsx): the
// words it wrote before its final text, and between them its steps. Its
// "Worked for …" fold closes the steps only (the User, 2026-12-13, in her
// words: «схлопываться должны вызовы инструментов между текстами»): closed,
// every text stays in view, in order; opened, the steps stand between them.
import { renderMessageContentIfChanged } from "../text/messageText.js";
import { sessionsActivityElement } from "./activityRows.js";

/** Whether a row has words of its turn before its final text. */
export function hasWorkedOrder(entry) {
  return Boolean(entry) && Array.isArray(entry.workedOrder) && entry.workedOrder.some(function (piece) {
    return typeof piece.words === "string";
  });
}

function earlierElement(count) {
  const note = document.createElement("div");
  note.className = "sessions-activity-more";
  note.textContent = count === 1 ? "1 earlier text left out" : count + " earlier texts left out";
  return note;
}

function wordsElement(text, author) {
  const node = document.createElement("div");
  node.className = "message-content message-live-words";
  renderMessageContentIfChanged(node, text, author);
  return node;
}

/** The turn's words alone, in order: what the closed fold leaves in view. */
export function workedWordsElement(entry) {
  const wrap = document.createElement("div");
  wrap.className = "sessions-worked-words";
  for (const piece of entry.workedOrder) {
    if (typeof piece.earlier === "number") wrap.append(earlierElement(piece.earlier));
    else if (typeof piece.words === "string") wrap.append(wordsElement(piece.words, entry.author));
  }
  return wrap;
}

/** The turn's words and steps in the order they came: the opened fold. */
export function workedPiecesElement(entry) {
  const wrap = document.createElement("div");
  wrap.className = "sessions-worked-pieces";
  for (const piece of entry.workedOrder) {
    if (typeof piece.earlier === "number") wrap.append(earlierElement(piece.earlier));
    else if (typeof piece.words === "string") wrap.append(wordsElement(piece.words, entry.author));
    else if (typeof piece.steps === "number") wrap.append(sessionsActivityElement({ activity: piece.rows, activityMore: piece.more }, false));
    else if (piece.notice) wrap.append(sessionsActivityElement({ activity: [piece.notice] }, false));
  }
  return wrap;
}
