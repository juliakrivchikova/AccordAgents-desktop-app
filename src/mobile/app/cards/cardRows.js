import { lineIcon } from "../base/icons.js";
import { appendCardWho, cardAppText, cardRequesterLabel } from "./cardText.js";
import { controlCardsFor } from "./controlCardStore.js";
import { artifactNoteCardForEntry } from "../chat/artifactNotes.js";
import { answeredCardsForMessage, formatClockTime } from "../chat/messageRows.js";
import { renderRevision } from "../chat/render.js";
import { URGENT_ALERT_CHEVRON_PATHS } from "../chat/urgentAlerts.js";
import { usedCardBodyElement } from "./usedCardBody.js";
import { selectedConversationId } from "../chats/openChat.js";
import { mobileSharedRules } from "../members/avatars.js";
import { liveOrderOf } from "../chat/liveSteps.js";
import { hasWorkedOrder } from "../sessions/workedOrder.js";

export const cardRowsState = {
  // The chat's cards by the message they belong to, read once per render: a
  // chat keeps every choice ever asked, and each row asks several times.
  renderCardIndex: null,
  // Each artifact note's marks for the rows being drawn, by row key.
  renderNoteProgress: null
};

export function noteProgressFor(rows) {
  const shared = mobileSharedRules();
  if (!shared || typeof shared.artifactNoteProgressById !== "function") return null;
  return shared.artifactNoteProgressById(rows.filter(function (entry) {
    return Boolean(artifactNoteCardForEntry(entry));
  }).map(function (entry) {
    return { id: entry.rowKey || entry.id, content: entry.content };
  }));
}

export function noteProgressOf(entry) {
  return cardRowsState.renderNoteProgress ? cardRowsState.renderNoteProgress.get(entry.rowKey || entry.id) : undefined;
}

export function cardIndexFor(conversationId) {
  // Only the render that built it may use it: a render cut short cannot
  // leave a stale index behind for the next one.
  if (cardRowsState.renderCardIndex && cardRowsState.renderCardIndex.conversationId === conversationId &&
    cardRowsState.renderCardIndex.revision === renderRevision) return cardRowsState.renderCardIndex;
  return buildCardIndex(conversationId);
}

export function typingInChatCard() {
  const active = document.activeElement;
  return Boolean(active && active.tagName === "TEXTAREA" && active.closest && active.closest("#message-list .control-card"));
}

export function buildCardIndex(conversationId) {
  const byMessage = new Map();
  const pending = [];
  const waiting = [];
  for (const card of controlCardsFor(conversationId)) {
    if (!card) continue;
    if (card.status === "pending") pending.push(card);
    // Approved and not done yet (a member removal waiting for running
    // turns): shown where it was asked, without buttons, until it is.
    else if (card.waiting === true && card.kind === "permission") waiting.push(card);
    if (!card.sourceMessageId) continue;
    const list = byMessage.get(card.sourceMessageId);
    if (list) list.push(card);
    else byMessage.set(card.sourceMessageId, [card]);
  }
  return { conversationId: conversationId, byMessage: byMessage, pending: pending, waiting: waiting };
}

export function cardsForMessage(entry) {
  if (!entry || entry.author !== "agent" || entry.scaffolding) return [];
  const conversationId = selectedConversationId();
  if (!conversationId) return [];
  const messageId = entry.messageId || entry.sourceId || entry.id;
  if (!messageId) return [];
  return cardIndexFor(conversationId).byMessage.get(messageId) || [];
}

/** The choices still waiting under this message. */
export function pendingCardsForMessage(entry) {
  return cardsForMessage(entry).filter(function (card) {
    return card.status === "pending" && card.kind === "choice";
  });
}

// lucide list-checks: the used choice's line, as on the desktop.
const CHOICE_ROW_PATHS = ["m3 17 2 2 4-4", "m3 7 2 2 4-4", "M13 6h8", "M13 12h8", "M13 18h8"];

/** A used card's one line, like a folded urgent alert: its icon, what it
 *  was about, then how it ended; a chevron when it opens. */
export function cardRowElement(tag, icon, previewText, outcomeText, opens) {
  const row = document.createElement(tag);
  row.className = "card-row";
  if (tag === "button") {
    row.type = "button";
    row.setAttribute("aria-expanded", "false");
  }
  icon.classList.add("card-row-icon");
  const preview = document.createElement("span");
  preview.className = "card-row-preview";
  preview.textContent = previewText;
  const end = document.createElement("span");
  end.className = "card-row-outcome";
  end.textContent = outcomeText;
  row.append(icon, preview, end);
  if (opens) {
    const chevron = lineIcon(URGENT_ALERT_CHEVRON_PATHS, 14);
    chevron.classList.add("card-row-chevron");
    row.append(chevron);
  }
  return row;
}

// Phosphor's chat-circle-dots, clipboard-text, terminal-window and
// cards: the used approval's line icon, as on the desktop.
const USED_ICON_PATHS = {
  question: ["M8 12h.01", "M12 12h.01", "M16 12h.01", "M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
  plan: ["M9 2h6a1 1 0 0 1 1 1v1H8V3a1 1 0 0 1 1-1Z", "M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2", "M9 12h6", "M9 16h6"],
  terminal: ["m7 11 2-2-2-2", "M11 13h4", "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"],
  card: ["M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z", "M7 9h10", "M7 13h6"]
};

/** The used cards open on this page, by id: opened stays opened through
 *  redraws, as the desktop's line does while the chat is open. */
const openUsedCards = new Set();

/** A used card's line: an answered, cancelled or expired choice, or an
 *  approval that leaves one (like a folded urgent alert, the User,
 *  2026-11-16) -- what was asked, then who asked and how it ended. A tap
 *  opens the card as it asked, read-only, with the answer given (the User,
 *  2026-12-13). */
function answeredCardElement(card) {
  const outcome = cardAppText(card, card.outcome) || "Answered";
  const when = card.decidedAt ? formatClockTime(card.decidedAt) : "";
  const title = card.title || (card.kind === "choice" ? "Choice" : "Card");
  const icon = lineIcon(card.kind === "choice" ? CHOICE_ROW_PATHS : USED_ICON_PATHS[card.usedIcon] || USED_ICON_PATHS.card, 14);
  const opens = Boolean(card.used);
  const wrap = document.createElement("article");
  wrap.className = "control-card-answered used-card";
  wrap.dataset.cardId = card.id;
  wrap.dataset.cardKind = card.kind;
  const row = cardRowElement(opens ? "button" : "div", icon, title,
    [cardRequesterLabel(card), outcome + (when ? " " + when : "")].filter(Boolean).join(" · "), opens);
  row.setAttribute("aria-label", title + ": " + outcome);
  wrap.append(row);
  if (opens) {
    // A choice's line says the option picked; opened, it says it was answered.
    const ended = card.kind === "choice" && card.outcome !== "Cancelled" && card.outcome !== "Expired" ? "Answered" : card.outcome || "Answered";
    const show = function (open) {
      row.setAttribute("aria-expanded", open ? "true" : "false");
      const drawn = wrap.querySelector(".used-card-body");
      if (drawn) drawn.remove();
      if (open) wrap.append(usedCardBodyElement(card, ended));
    };
    show(openUsedCards.has(card.id));
    // Opened and folded in place: the line stays under the finger.
    row.addEventListener("click", function () {
      if (openUsedCards.has(card.id)) openUsedCards.delete(card.id);
      else openUsedCards.add(card.id);
      show(openUsedCards.has(card.id));
    });
  }
  return wrap;
}

/** A card folded to what was answered while it is not done yet: one
 *  approved and waiting to be applied, or an answer still on its way. */
export function compactCardElement(card, outcome, className, label) {
  const wrap = document.createElement("article");
  wrap.className = "control-card " + className;
  wrap.dataset.cardId = card.id;
  wrap.dataset.cardKind = card.kind;
  const head = document.createElement("div");
  head.className = "control-card-head";
  const title = document.createElement("span");
  title.className = "control-card-title";
  // Headed as the live card is, now that a permission folds as well.
  title.textContent = cardAppText(card, card.title, true) || (card.kind === "permission" ? "Permission request" : "Choice");
  head.append(title);
  appendCardWho(head, card);
  wrap.append(head);
  if (card.summary && card.summary !== card.title) {
    const summary = document.createElement("p");
    summary.className = "control-card-summary";
    summary.textContent = cardAppText(card, card.summary, true);
    wrap.append(summary);
  }
  const state = document.createElement("p");
  state.className = "control-card-state";
  outcome = cardAppText(card, outcome);
  state.textContent = outcome === "Cancelled" || outcome === "Expired" ? outcome : outcome ? label + outcome : "";
  state.hidden = !state.textContent;
  wrap.append(state);
  return wrap;
}

/** What answered cards show, to tell whether to draw them again. */
export function answeredCardsSignature(cards) {
  return cards.map(function (card) {
    return card.id + ":" + (card.outcome || "") + ":" + (card.decidedAt || "") + ":" + (card.used ? JSON.stringify(card.used).length : 0);
  }).join("|");
}

/*
 * A card a member's turn asked and she answered stays inside that turn,
 * where it was asked, and the turn's work goes on under it, as on the
 * computer (shared/replyCards.ts; the User, 2026-12-13): among a running
 * reply's pieces (liveOrder.js) and a finished one's "Worked for" fold
 * (workedOrder.js), after the last piece begun by the time it was asked
 * (each piece's `at`). A choice stands under its message, as on the
 * computer.
 */

/** A row's answered cards its turn asked. */
export function turnCardsOf(entry) {
  return answeredCardsForMessage(entry).filter(function (card) {
    return card.kind === "permission" && typeof card.createdAt === "string" && card.createdAt;
  });
}

/** Whether pieces say when they began (a server from before sends no `at`:
 *  its cards stay under the row, as before). */
function piecesTimed(pieces) {
  return Array.isArray(pieces) && pieces.some(function (piece) { return piece && typeof piece.at === "string"; });
}

/** Where each card goes among the pieces, by the index of the piece it
 *  follows (-1: before them all); nothing when the pieces are not timed. */
export function cardPlaces(pieces, cards) {
  // A card the server put among the pieces (`card`, where its turn asked it)
  // stands there; the others after the last piece begun by then.
  const pieced = new Set((pieces || []).map(function (piece) { return piece && piece.card; }).filter(Boolean));
  cards = cards.filter(function (card) { return !pieced.has(card.id); });
  const places = new Map();
  if (cards.length === 0 || !piecesTimed(pieces)) return places;
  for (const card of cards) {
    let place = -1;
    pieces.forEach(function (piece, index) {
      if (piece && typeof piece.at === "string" && piece.at <= card.createdAt) place = index;
    });
    const list = places.get(place);
    if (list) list.push(card);
    else places.set(place, [card]);
  }
  return places;
}

/** The card a piece stands for (`card`), of a row's turn's answered cards. */
export function piecedCard(piece, cards) {
  return piece && typeof piece.card === "string" ? (cards || []).find(function (card) { return card.id === piece.card; }) : undefined;
}

/** The card's line, as under a row (opened as it was). */
export function turnCardElement(card) {
  return answeredCardElement(card);
}

/** Whether a row draws its turn's cards among its pieces: a running reply
 *  drawn in order, a finished one of the sessions view with its turn's
 *  words in its fold. */
function drawsTurnCards(entry) {
  const order = liveOrderOf(entry);
  if (order) return piecesTimed(order.pieces);
  if (entry.presentation !== "sessions" || entry.status !== "Done") return false;
  const worked = entry.delegations && !entry.delegations.standalone ? entry.delegations : entry;
  // Tasks still running: the fold that would draw them is not drawn yet.
  return !worked.live && hasWorkedOrder(worked) && piecesTimed(worked.workedOrder);
}

/** Idempotent: the same message redrawn keeps its node unless the answer
 *  itself changed. */
export function syncAnsweredCards(container, entry) {
  const inTurn = drawsTurnCards(entry) ? new Set(turnCardsOf(entry)) : undefined;
  const cards = answeredCardsForMessage(entry).filter(function (card) { return !inTurn || !inTurn.has(card); });
  const signature = answeredCardsSignature(cards);
  if (container.dataset.answeredCards === signature) return;
  container.dataset.answeredCards = signature;
  // Only the row's own cards: those drawn inside the turn are its content's.
  for (const node of Array.from(container.children)) {
    if (node.classList.contains("control-card-answered")) node.remove();
  }
  for (const card of cards) {
    container.append(answeredCardElement(card));
  }
}
