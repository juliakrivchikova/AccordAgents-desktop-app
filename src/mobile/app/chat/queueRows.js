import { cancelQueueEdit, queueEditOf, saveQueueEdit, startQueueEdit, watchQueueEdit } from "./queueEdit.js";
import { lineIcon } from "../base/icons.js";
import { selectedConversationId } from "../chats/openChat.js";
import { mobileSharedRules } from "../members/avatars.js";
import { sendNowPressedRunIds, stopRequestedRunIds, stopRunFromPhone } from "../outbox/sending.js";
import { pickedElementChips } from "../media/attachments.js";
import { sessionsMessageOf, sessionsRules } from "../sessions/sessionsState.js";
import { displayedMessageText } from "../text/messageText.js";

/**
 * Her queue, as Claude desktop's and the desktop app's (chat-queue.tsx; the
 * User, 2026-12-18: «сделай все как в клоде, но с возможностью редактировать
 * еще не отправленное»): her messages no member has taken yet stand faded at
 * the bottom of the timeline; a tap shows copy, the pencil (edit it where it
 * stands, queueEdit.js) and ×, Send N now is under the last one. Those she
 * removed from it are gone. `rows`: what the screen would draw; `all`: every
 * row of the chat, which says who took what; `screen`: null on a screen with
 * no queue (a thread, an Accord), else the member whose session it is ("" for
 * the chat). Returns the rows to draw.
 */
export function withQueue(rows, all, screen) {
  const shared = sessionsRules();
  if (!shared || typeof shared.withoutRemovedMessages !== "function") return rows;
  const conversationId = selectedConversationId();
  const messages = all.map(sessionsMessageOf);
  const { queued } = shared.userQueueOf(messages);
  watchQueueEdit(conversationId, all, queued);
  const shown = shared.withoutRemovedMessages(rows, sessionsMessageOf, messages);
  const waiting = screen === null ? new Map() : shared.waitingMessagesOfAll(messages);
  // No reply made yet: in it at once, controls off (queuedBeforeReply); Send now stays under the last while it cannot send.
  const unreplied = screen === null || typeof shared.queuedBeforeReply !== "function" ? new Set() : shared.queuedBeforeReply(messages, screen || undefined);
  const items = [];
  for (const row of shown) {
    const id = sessionsMessageOf(row).id;
    const members = queued.has(id) ? waiting.get(id) || [] : [];
    const here = screen ? members.filter(function (member) { return member.participantId === screen; }) : members;
    if ((here.length > 0 || unreplied.has(id)) && !items.some(function (item) { return item.id === id; })) items.push({ id: id, members: members, here: here });
  }
  const behind = items.flatMap(function (item) { return item.here.filter(function (member) { return member.behind; }); });
  const last = items.length > 0 ? items[items.length - 1].id : undefined;
  return shown.map(function (row) {
    const id = sessionsMessageOf(row).id;
    const item = items.find(function (candidate) { return candidate.id === id; });
    const edit = queueEditOf(conversationId, id);
    if (!item && !edit) return row;
    return { ...row, waiting: item ? undefined : row.waiting, queuedEdit: edit,
      ...(item ? { queued: { id: id, members: item.members, ...(id === last ? { sendAll: { count: Math.max(1, items.filter(function (item) { return item.here.some(function (member) { return member.behind; }); }).length), behind: behind } } : {}) } } : {}) };
  });
}

/** What a row of her queue shows, for the row's change check. */
export function queuedSignature(entry) {
  const queued = entry.queued;
  const edit = entry.queuedEdit;
  if (!queued && !edit) return undefined;
  return JSON.stringify([
    queued ? queued.members.map(function (member) { return [member.runId, stopRequestedRunIds.has(member.runId)]; }) : null,
    queued && queued.sendAll ? [queued.sendAll.count, queued.sendAll.behind.map(function (member) { return [member.runId, member.behind.runId, pressed(member.behind.runId)]; })] : null,
    edit ? [edit.messageId, edit.phase, edit.reason || ""] : null,
    // Copy and Edit take her text, which an edit on another device changes.
    edit ? null : entry.content
  ]);
}

const pressed = (runId) => stopRequestedRunIds.has(runId) || sendNowPressedRunIds.has(runId);

/** A row of her queue: faded, its controls on a tap, Send N now under the
 *  last, her edit where it stands. False for a row not in it. */
export function syncQueuedRow(item, entry) {
  const signature = queuedSignature(entry) || "";
  item.classList.toggle("is-queued", Boolean(entry.queued));
  item.classList.toggle("is-editing", Boolean(entry.queuedEdit));
  if ((item.dataset.queued || "") === signature) return Boolean(signature);
  item.dataset.queued = signature;
  for (const old of item.querySelectorAll(":scope > .message-queued-actions, :scope > .message-queued-send")) old.remove();
  syncEditor(item, entry);
  if (!signature) return false;
  for (const line of item.querySelectorAll(":scope > .message-waiting")) line.remove();
  if (entry.queued && !entry.queuedEdit) {
    item.append(actionsLine(entry));
    if (entry.queued.sendAll) item.append(sendAllButton(entry.queued.sendAll));
  }
  if (!item.dataset.queuedTap) {
    item.dataset.queuedTap = "1";
    item.addEventListener("click", function (event) {
      if (!item.classList.contains("is-queued") || item.classList.contains("is-editing") || event.target.closest("button, textarea, a")) return;
      item.classList.toggle("is-open");
    });
  }
  return true;
}

function actionsLine(entry) {
  const { id, members } = entry.queued;
  const words = displayedMessageText(entry.content, "you");
  const removing = members.length === 0 || members.some(function (member) { return stopRequestedRunIds.has(member.runId); });
  const line = document.createElement("div");
  line.className = "message-queued-actions";
  line.append(
    queueButton("is-copy", lineIcon(COPY_ICON, 16), "Copy message", !words.trim(), function () { return navigator.clipboard.writeText(words); }, true),
    queueButton("is-edit", lineIcon(PENCIL_ICON, 16), "Edit", removing, function () { return startQueueEdit(selectedConversationId(), id, members, String(entry.content || "").trim()); }),
    queueButton("is-take-back", lineIcon(X_ICON, 16), "Remove from queue", removing, async function () {
      for (const member of members) await stopRunFromPhone(member.runId, undefined, { messageId: id, participantId: member.participantId });
    })
  );
  return line;
}

function sendAllButton(sendAll) {
  const sent = sendAll.behind.every(function (member) { return pressed(member.behind.runId); });
  const button = queueButton("is-send-all", sendAll.count === 1 ? "Send now" : "Send " + sendAll.count + " now", sendAll.count === 1 ? "Send the queued message now" : "Send the queued messages now", sent, async function () {
    for (const member of sendAll.behind) {
      await stopRunFromPhone(member.behind.runId, undefined, { messageId: member.behind.messageId, participantId: member.participantId, sendNow: true, waitingRunId: member.runId });
    }
  });
  const line = document.createElement("div");
  line.className = "message-queued-send";
  line.append(button);
  return line;
}

/** Her edit where the message stands, as Claude's edit box: the text, then
 *  ⓘ, Cancel and Save; refused, why, Copy and Close. */
function syncEditor(item, entry) {
  const edit = entry.queuedEdit;
  let box = item.querySelector(":scope > .message-queued-editor");
  if (!edit) {
    if (box) box.remove();
    return;
  }
  if (!box || box.dataset.messageId !== edit.messageId) {
    if (box) box.remove();
    box = editorBox(edit, String(entry.content || ""));
    item.append(box);
  }
  const field = box.querySelector("textarea");
  field.readOnly = edit.phase !== "editing";
  const hint = box.querySelector(".message-queued-editor-hint");
  const actions = box.querySelector(".message-queued-editor-actions");
  actions.replaceChildren();
  if (edit.phase === "refused") {
    const reason = document.createElement("span");
    reason.className = "message-queued-editor-reason";
    reason.textContent = edit.reason || "";
    actions.append(reason, queueButton("is-copy", "Copy", "Copy your edit", false, function () { return navigator.clipboard.writeText(field.value); }, true),
      queueButton("is-close", "Close", "Close", false, cancelQueueEdit));
    return;
  }
  const about = queueButton("is-about", "ⓘ", "About editing a queued message", false, function () { hint.hidden = !hint.hidden; }, true);
  actions.append(about, queueButton("is-cancel", "Cancel", "Cancel the edit", edit.phase === "saving", cancelQueueEdit),
    queueButton("is-save", edit.phase === "saving" ? "Saving…" : "Save", "Save the edit", edit.phase !== "editing", function () { return saveQueueEdit(withElementsOf(edit.content || String(entry.content || ""), field.value)); }));
}

/** Her edit with the page elements the message had: they are not hers to edit as text. */
function withElementsOf(original, text) {
  const shared = mobileSharedRules();
  return shared && typeof shared.withPickedElements === "function" ? shared.withPickedElements(text, shared.splitPickedElements(original).elements) : text;
}

function editorBox(edit, original) {
  const box = document.createElement("div");
  box.className = "message-queued-editor";
  box.dataset.messageId = edit.messageId;
  const field = document.createElement("textarea");
  field.className = "message-queued-editor-text";
  field.value = displayedMessageText(edit.content || original, "you");
  field.setAttribute("aria-label", "Edit queued message");
  const hint = document.createElement("div");
  hint.className = "message-queued-editor-hint";
  hint.textContent = HELD_NOTE;
  hint.hidden = true;
  const actions = document.createElement("div");
  actions.className = "message-queued-editor-actions";
  // Its bubble is hidden meanwhile: the elements that go with her words are shown here.
  box.append(field, ...pickedElementChips({ author: "you", content: edit.content || original }), hint, actions);
  requestAnimationFrame(function () {
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  });
  return box;
}

function queueButton(className, text, label, disabled, press, keepOthers) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "message-waiting-action " + className;
  button.append(text);
  button.setAttribute("aria-label", label);
  button.disabled = disabled;
  button.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
    if (button.disabled) return;
    if (!keepOthers) for (const other of button.parentElement.querySelectorAll("button")) other.disabled = true;
    void press();
  });
  return button;
}

const HELD_NOTE = "While you edit it, this message and those sent after it wait: they go in the same order once you save or cancel.";
// The desktop's copy, pencil and × (chat-queue.tsx), drawn as lineIcon draws.
const COPY_ICON = ["M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2Z", "M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"];
const PENCIL_ICON = ["M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z", "m15 5 4 4"];
const X_ICON = ["M18 6 6 18", "m6 6 12 12"];
