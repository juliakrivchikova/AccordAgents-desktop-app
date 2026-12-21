import { keepingReaderAtLatest } from "../chat/chatScroll.js";
import { closeUrgentAlert, startUrgentAlertClock, urgentAlertCardElement, urgentAlertOfEntry } from "../chat/urgentAlerts.js";
import { mobileSharedRules } from "../members/avatars.js";
import { sessionsChoiceElement } from "../sessions/sessionsCards.js";
import { openMemberSession } from "../sessions/sessionsState.js";
import { controlCardElement } from "./controlCard.js";
import { machineCardElement, machineItemSignature } from "./machineCards.js";
import { controlCardSignature } from "./tailCards.js";

// Everything that waits for the User's answer, pinned above the composer
// under the Accord, in the order it was asked, as on the computer
// (chat-awaiting-dock.tsx; the User, 2026-12-13: «Всё, что ждёт ответа»):
// a member's question, permission or choice card, and an urgent alert whose
// Got it is not pressed yet. While pinned nothing stands at its place in the
// chat; answered, it is back there. This reverses the 2026-09-24 decision
// that took the strip away, and keeps its reasons: the area is
// height-limited and scrolls, so it never covers the chat, and nothing in it
// is focused from script (that raised the iPhone's keyboard over its fields).

/** An urgent alert's row whose Got it is not pressed yet: pinned. */
export function isAwaitingAlertRow(entry) {
  const alert = urgentAlertOfEntry(entry);
  const shared = mobileSharedRules();
  return Boolean(alert && shared && typeof shared.urgentAlertAwaitsGotIt === "function" && shared.urgentAlertAwaitsGotIt(alert));
}

/** What the dock shows, in the order asked: the cards and the alerts. In the
 *  sessions view a member's choice says who asks (`memberChoiceOf`), as the
 *  desktop's dock does (ChatSessionsChoiceRow). */
export function awaitingDockItems(cards, alertRows, memberChoiceOf) {
  return cards.map(function (card) {
    const memberChoice = memberChoiceOf ? memberChoiceOf(card) : undefined;
    return { key: "card:" + card.id, at: String(card.createdAt || ""), card: card, ...(memberChoice ? { memberChoice: memberChoice } : {}) };
  })
    .concat(alertRows.map(function (entry) { return { key: "alert:" + entry.urgentAlert.id, at: String(entry.createdAt || ""), entry: entry }; }))
    .sort(function (left, right) { return left.at.localeCompare(right.at); });
}

function itemSignature(item) {
  if (item.machine) return machineItemSignature(item);
  if (item.card) return controlCardSignature(item.card) + (item.memberChoice ? JSON.stringify(item.memberChoice) : "");
  return JSON.stringify([item.entry.urgentAlert, item.entry.participantLabel, item.entry.content]);
}

function itemElement(item) {
  if (item.machine) return machineCardElement(item);
  if (item.card && item.memberChoice) {
    // "… asks" over the card, opening the member's session, as on the timeline.
    const row = document.createElement("div");
    row.className = "message-row awaiting-member-choice";
    row.dataset.sessionsKind = "choice";
    const copy = sessionsChoiceElement({ memberChoice: item.memberChoice });
    copy.append(controlCardElement(item.card));
    row.append(copy);
    return row;
  }
  if (item.card) return controlCardElement(item.card);
  // A row as the chat's own, so Got it and its clock find it as they do there.
  const row = document.createElement("div");
  row.className = "message-row awaiting-alert";
  row.dataset.urgentAlert = "1";
  row.__urgentAlertEntry = item.entry;
  row.append(urgentAlertCardElement(item.entry));
  return row;
}

/** Draws the dock, over every composer of the chat (its threads and its
 *  members' sessions too): a card asked there waits for her there as well.
 *  New chat has a dock of its own for the machines' cards. */
export function renderAwaitingDock(items, dockId) {
  const dock = document.getElementById(dockId || "awaiting-dock");
  if (!dock) return;
  wireAwaitingDock(dock);
  const shown = items;
  // A card that has not changed keeps its node, so a pick, a note being
  // typed and the keyboard over it survive a reply arriving in the chat.
  const held = new Map();
  for (const node of Array.from(dock.children)) held.set(node.dataset.awaitingKey, node);
  const next = shown.map(function (item) {
    const signature = itemSignature(item);
    const node = held.get(item.key);
    if (node && node.dataset.signature === signature) return node;
    const fresh = itemElement(item);
    fresh.dataset.awaitingKey = item.key;
    fresh.dataset.signature = signature;
    return fresh;
  });
  const same = next.length === dock.children.length && next.every(function (node, index) { return dock.children[index] === node; });
  if (same) return;
  // The timeline gets shorter or longer: a reader at the latest message stays there.
  keepingReaderAtLatest(function () {
    const keep = new Set(next);
    for (const node of Array.from(dock.children)) {
      if (!keep.has(node)) node.remove();
    }
    let at = dock.firstChild;
    for (const node of next) {
      if (node === at) {
        at = at.nextSibling;
        continue;
      }
      dock.insertBefore(node, at);
    }
    dock.hidden = next.length === 0;
  });
  if (shown.some(function (item) { return item.entry; })) startUrgentAlertClock();
}

function wireAwaitingDock(dock) {
  if (dock.dataset.wired === "1") return;
  dock.dataset.wired = "1";
  dock.addEventListener("click", function (event) {
    const memberOpen = event.target.closest(".sessions-choice-from[data-open-member]");
    if (memberOpen) {
      openMemberSession(memberOpen.dataset.openMember);
      return;
    }
    const close = event.target.closest("[data-urgent-alert-close]");
    if (!close || close.disabled) return;
    void closeUrgentAlert(close.dataset.urgentAlertClose, close.closest(".message-row"));
  });
}
