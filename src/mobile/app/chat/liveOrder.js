// A running reply in the order it was made, as on the computer (the User,
// 2026-11-28; shared/liveReplyOrder.ts, chat-live-steps.tsx): its words, and
// between them each run of its steps folded into "N steps ›" where it was
// made; the newest run, with no words after it, the live line at the bottom
// under the latest words (liveSteps.js); its notices about the run and its
// posts where they came. The server sends the pieces (activityOrder) by the
// text it sends (liveOrderOf); a row holding other text is drawn as before.
import { lineIcon } from "../base/icons.js";
import { answeredCardsSignature, cardPlaces, piecedCard, turnCardElement, turnCardsOf } from "../cards/cardRows.js";
import { sessionsActivityElement } from "../sessions/activityRows.js";
import { openLiveSteps } from "../sessions/sessionsState.js";
import { renderMessageContentIfChanged } from "../text/messageText.js";
import { sessionsRepliedElement } from "../sessions/sessionsCards.js";
import { liveOrderOf, liveStepsElement, repliedAnswerStart } from "./liveSteps.js";

/** Where whether a run is open is kept (openLiveSteps): the same key while
 *  it is the live line and once words follow it, so it stays open. */
export function runKey(entry, piece) {
  return (entry.rowKey || entry.id) + "#" + piece.key;
}

/** What a row's pieces show, to tell whether to draw it again; empty for a
 *  row drawn as before. */
export function liveOrderSignature(entry) {
  const order = liveOrderOf(entry);
  if (!order) return "";
  return JSON.stringify(order.pieces) + order.pieces.map(function (piece) {
    return typeof piece.steps === "number" && openLiveSteps.has(runKey(entry, piece)) ? "1" : "0";
  }).join("");
}

/** A run of steps with no words after it: the live line; else "N steps ›",
 *  which opens to its rows. */
export function runElement(entry, piece) {
  const key = runKey(entry, piece);
  const rows = Array.isArray(piece.rows) ? piece.rows : [];
  if (piece.live) {
    return liveStepsElement({ rowKey: key, activity: rows, activityMore: piece.more, activityLiveSummary: piece.summary }, "");
  }
  const wrap = document.createElement("div");
  const label = document.createElement("span");
  // A finished turn's run is named as the desktop names it ("Read 1 file").
  label.textContent = typeof piece.label === "string" && piece.label ? piece.label : piece.steps === 1 ? "1 step" : piece.steps + " steps";
  // An old run of a long reply comes with its count only: nothing to open.
  if (rows.length === 0) {
    wrap.className = "sessions-worked is-continued live-steps-run";
    const line = document.createElement("div");
    line.className = "sessions-worked-toggle";
    line.append(label);
    wrap.append(line);
    return wrap;
  }
  const open = openLiveSteps.has(key);
  wrap.className = "sessions-worked is-continued live-steps-run" + (open ? " is-open" : "");
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "sessions-worked-toggle";
  toggle.dataset.liveSteps = key;
  toggle.setAttribute("aria-expanded", open ? "true" : "false");
  toggle.append(label, lineIcon([open ? "m6 9 6 6 6-6" : "m9 18 6-6-6-6"], 14));
  wrap.append(toggle);
  if (open) {
    const body = document.createElement("div");
    body.className = "sessions-worked-body";
    body.append(sessionsActivityElement({ activity: rows, activityMore: piece.more }, false));
    wrap.append(body);
  }
  return wrap;
}

function postElement(entry, id) {
  const post = (Array.isArray(entry.interimPosts) ? entry.interimPosts : []).find(function (item) { return item && item.id === id; });
  const node = document.createElement("div");
  node.className = "message-content message-interim-post";
  if (post) renderMessageContentIfChanged(node, post.content, entry.author);
  return node;
}

/** One piece's place and what it shows (its words are drawn in place). */
function pieceOf(entry, piece, index, cards) {
  const card = piecedCard(piece, cards);
  if (card) {
    const signature = answeredCardsSignature([card]);
    return { id: "c" + card.id, signature: signature, make: function () { return turnCardElement(card); } };
  }
  if (Array.isArray(piece.text)) return { id: "t" + piece.text[0] };
  if (typeof piece.steps === "number") {
    return { id: "s" + piece.key, signature: JSON.stringify(piece) + (openLiveSteps.has(runKey(entry, piece)) ? "|open" : ""), make: function () { return runElement(entry, piece); } };
  }
  if (piece.notice && typeof piece.notice.text === "string") {
    return { id: "n" + (Number.isFinite(piece.key) ? piece.key : "i" + index), signature: JSON.stringify(piece.notice), make: function () { return sessionsActivityElement({ activity: [piece.notice] }, false); } };
  }
  if (typeof piece.post === "string") {
    const post = (Array.isArray(entry.interimPosts) ? entry.interimPosts : []).find(function (item) { return item && item.id === piece.post; });
    return { id: "p" + piece.post, signature: post ? post.content : "", make: function () { return postElement(entry, piece.post); } };
  }
  return undefined;
}

/** A running row's reply drawn as its pieces, each kept while it does not
 *  change (the live line's shimmer goes on through streamed words). */
export function renderLiveOrderInto(content, entry, order) {
  if (content.dataset.liveOrder !== "1") {
    content.textContent = "";
    delete content.dataset.markdownRaw;
    delete content.dataset.markdownSource;
    delete content.dataset.thinking;
    delete content.dataset.replied;
    content.dataset.liveOrder = "1";
  }
  // The main session's answer to a member: its turn as any reply's, and its
  // answer, after its newest step, the "Replied" row at the end.
  const answerStart = entry.presentation === "sessions" && entry.replied ? repliedAnswerStart(order) : undefined;
  const existing = new Map();
  for (const child of Array.from(content.children)) existing.set(child.dataset.piece, child);
  const nodes = [];
  // Her answered cards of this turn, each where it was asked (cardRows.js).
  const cards = turnCardsOf(entry);
  const places = cardPlaces(order.pieces, cards);
  const addCards = function (place) {
    for (const card of places.get(place) || []) {
      const id = "c" + card.id;
      const signature = answeredCardsSignature([card]);
      let node = existing.get(id);
      if (!node || node.dataset.pieceSignature !== signature) {
        node = turnCardElement(card);
        node.dataset.pieceSignature = signature;
      }
      node.dataset.piece = id;
      existing.delete(id);
      nodes.push(node);
    }
  };
  addCards(-1);
  order.pieces.forEach(function (piece, index) {
    const made = pieceOf(entry, piece, index, cards);
    if (!made) {
      addCards(index);
      return;
    }
    if (answerStart !== undefined && Array.isArray(piece.text) && piece.text[0] >= answerStart) return;
    let node = existing.get(made.id);
    if (Array.isArray(piece.text)) {
      if (!node) {
        node = document.createElement("div");
        node.className = "message-content message-live-words";
      }
      renderMessageContentIfChanged(node, order.text.slice(piece.text[0], piece.text[1]), entry.author);
    } else if (!node || node.dataset.pieceSignature !== made.signature) {
      node = made.make() || document.createElement("div");
      node.dataset.pieceSignature = made.signature;
    }
    node.dataset.piece = made.id;
    existing.delete(made.id);
    nodes.push(node);
    addCards(index);
  });
  if (answerStart !== undefined) {
    const signature = JSON.stringify(entry.replied);
    let node = existing.get("replied");
    if (!node || node.dataset.pieceSignature !== signature) {
      node = sessionsRepliedElement(entry.replied);
      node.dataset.pieceSignature = signature;
    }
    node.dataset.piece = "replied";
    nodes.push(node);
  }
  nodes.forEach(function (node, index) {
    if (content.children[index] !== node) content.insertBefore(node, content.children[index] || null);
  });
  while (content.children.length > nodes.length) content.lastElementChild.remove();
}

/** A row that is drawn as before again (done, or other text): its pieces go. */
export function leaveLiveOrder(content) {
  if (content.dataset.liveOrder !== "1") return;
  delete content.dataset.liveOrder;
  delete content.dataset.markdownRaw;
  delete content.dataset.markdownSource;
  content.textContent = "";
}
