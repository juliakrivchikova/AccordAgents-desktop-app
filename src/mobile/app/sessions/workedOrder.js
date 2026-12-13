// A finished reply's turn in the order it came (shared/liveReplyOrder.ts
// phoneWorkedOrder), as on the computer (chat-sessions-activity.tsx): the
// words it wrote before its final text and, between them, each block of its
// tool calls as one folded line of its own (the User, 2026-12-13, in her
// words: «свернуть/развернуть должно относиться к конкретному блоку вызовов
// инструментов между текстами»). A block opens and closes alone, in place;
// "Worked for …" is only the duration.
import { renderMessageContentIfChanged } from "../text/messageText.js";
import { sessionsActivityElement } from "./activityRows.js";
import { cardPlaces, piecedCard, turnCardElement } from "../cards/cardRows.js";
import { openLiveSteps } from "./sessionsState.js";
import { runElement, runKey } from "../chat/liveOrder.js";

/** Whether a row has its turn's words or blocks of steps in order (a server
 *  from before sends only a row's steps: drawn as before). */
export function hasWorkedOrder(entry) {
  return Boolean(entry) && Array.isArray(entry.workedOrder) && entry.workedOrder.some(function (piece) {
    return typeof piece.words === "string" || typeof piece.steps === "number" || Boolean(piece.notice);
  });
}

/** The row a turn belongs to, as openLiveSteps keys its blocks: apart from
 *  the keys of a running reply, which the row clears once it is done
 *  (liveSteps.js syncLiveSteps). A row's tasks fold names it `key`. */
function ownerOf(entry) {
  return { ...entry, rowKey: "worked " + (entry.rowKey || entry.id || entry.key) };
}

/** Which blocks of a row's turn are open, to tell whether to draw it again. */
export function workedOpenSignature(entry) {
  if (!hasWorkedOrder(entry)) return "";
  return entry.workedOrder.map(function (piece) {
    return typeof piece.steps === "number" && openLiveSteps.has(runKey(ownerOf(entry), piece)) ? "1" : "0";
  }).join("");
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

/** The turn's words and blocks of steps in the order they came, her answered
 *  cards among them. */
export function workedPiecesElement(entry, cards) {
  const wrap = document.createElement("div");
  wrap.className = "sessions-worked-pieces";
  const places = cardPlaces(entry.workedOrder, cards || []);
  appendCards(wrap, places, -1);
  entry.workedOrder.forEach(function (piece, index) {
    if (typeof piece.earlier === "number") wrap.append(earlierElement(piece.earlier));
    else if (typeof piece.words === "string") wrap.append(wordsElement(piece.words, entry.author));
    else if (typeof piece.steps === "number") wrap.append(runElement(ownerOf(entry), piece));
    else if (piece.notice) wrap.append(sessionsActivityElement({ activity: [piece.notice] }, false));
    else if (piecedCard(piece, cards)) wrap.append(turnCardElement(piecedCard(piece, cards)));
    appendCards(wrap, places, index);
  });
  return wrap;
}

function appendCards(wrap, places, place) {
  for (const card of places.get(place) || []) wrap.append(turnCardElement(card));
}
