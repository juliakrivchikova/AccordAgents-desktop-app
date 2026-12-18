import { createEventId } from "../base/bytes.js";
import { selectedConversationId } from "../chats/openChat.js";
import { pendingAttachments } from "../composer/pickedImages.js";
import { OUTBOX_REFUSED } from "../outbox/hubOutbox.js";
import { listOutboxEntries } from "../outbox/outboxStore.js";
import { createOutboxEvent, persistOutboundEvent, sendNow, turnOfRun } from "../outbox/sending.js";
import { render } from "./render.js";

/**
 * The queue's pencil on the phone, as on the desktop (use-queued-message-edit.ts;
 * the User, 2026-12-18: while she edits a queued message, it and what she sent
 * after it do not go, and the order never changes). Her message goes into the
 * composer; the device each member runs on holds it there (turn.edit, done by
 * QueueEdits on that device) until she saves or cancels. What she was typing
 * comes back after; an edit that came too late stays in the composer, with why.
 */

const EDITING = "Editing a queued message: it and what was sent after it wait until you save.";
const TOO_LATE = "It was already taken as it was: your edit stays in the composer.";
const ONLY_TEXT = "Only the text of a queued message can be changed: send files and pictures in a new message.";
const SERVER_TOO_OLD = "Your server's program is older than this phone's: update it to edit queued messages here.";
const NOTICE_SHOWN_MS = 10_000;

/** { conversationId, messageId, editId, stash, members, content } while she edits; `saved` once she saved, until answered. */
let editing;
let saved;
let notice;

function composer() {
  return document.getElementById("composer-input");
}

/** What the queue says above the composer for this chat, if anything: her edit, or why one did not take. */
export function queueEditLine(conversationId) {
  if (editing && editing.conversationId === conversationId) return { text: EDITING, editing: editing.messageId };
  if (notice && notice.conversationId === conversationId && notice.until > Date.now()) return { text: notice.text };
  return undefined;
}

/** The pencil: her message into the composer, held where it waits by each member's device. */
export async function startQueueEdit(conversationId, item) {
  if (editing || !composer()) return;
  const input = composer();
  editing = { conversationId: conversationId, messageId: item.id, editId: createEventId(), stash: input.value, members: item.members, content: item.content };
  notice = undefined;
  input.value = item.content;
  input.dispatchEvent(new Event("input"));
  await render();
  await ask(editing, "hold");
}

/** Whether Send saves her edit instead (it does while she edits one). */
export function editingQueuedMessage() {
  return Boolean(editing) && editing.conversationId === selectedConversationId();
}

/** Save (Send while editing): the text goes to each member's device, and her draft comes back. */
export async function saveQueueEdit() {
  const input = composer();
  const content = input ? input.value.trim() : "";
  if (!editing || !content) return;
  if (pendingAttachments.length > 0) return say(editing.conversationId, ONLY_TEXT);
  const done = editing;
  editing = undefined;
  saved = { ...done, content: content };
  input.value = done.stash;
  input.dispatchEvent(new Event("input"));
  await render();
  await ask(done, "save", content);
}

/** Cancel: it goes as it was, and her draft comes back. */
export async function cancelQueueEdit() {
  const done = editing;
  if (!done) return;
  editing = undefined;
  const input = composer();
  if (input) {
    input.value = done.stash;
    input.dispatchEvent(new Event("input"));
  }
  await render();
  await ask(done, "cancel");
}

/** Read on every drawing of the chat: an edit whose message was taken meanwhile, or that a member's device refused,
 *  ends with why, her edit kept in the composer; leaving the chat cancels it. `rows`: every row of the chat;
 *  `queued`: her messages still queued. */
export function watchQueueEdit(conversationId, rows, queued) {
  if (editing && editing.conversationId !== conversationId) {
    void cancelQueueEdit();
    return;
  }
  for (const watched of [editing, saved]) {
    if (!watched || watched.conversationId !== conversationId) continue;
    const row = rows.find(function (item) { return (item.sourceId || item.id) === watched.messageId; });
    const answer = row && row.queueEdit && row.queueEdit.editId === watched.editId ? row.queueEdit : undefined;
    const states = answer ? Object.values(answer.states || {}) : [];
    if (watched === saved && (states.includes("saved") || (row && String(row.content || "").trim() === watched.content))) saved = undefined;
    else if (states.includes("refused") || !queued.has(watched.messageId)) refused(watched, answer && answer.reason);
  }
}

function refused(watched, reason) {
  const input = composer();
  if (watched === editing) editing = undefined;
  if (watched === saved) {
    saved = undefined;
    if (input && !input.value.trim()) {
      input.value = watched.content;
      input.dispatchEvent(new Event("input"));
    }
  }
  say(watched.conversationId, reason === "Unknown operation kind." ? SERVER_TOO_OLD : reason && reason !== "This message was already taken." ? reason : TOO_LATE);
}

function say(conversationId, text) {
  notice = { conversationId: conversationId, text: text, until: Date.now() + NOTICE_SHOWN_MS };
  setTimeout(function () { void render(); }, NOTICE_SHOWN_MS + 50);
}

/** Asks each member's device, through her server; one it refuses ends the edit with why. */
async function ask(edit, action, content) {
  for (const member of edit.members) {
    const turn = await turnOfRun(edit.conversationId, member.runId, { messageId: edit.messageId, participantId: member.participantId });
    if (!turn) continue;
    await createOutboxEvent({
      conversationId: edit.conversationId,
      kind: "turn.edit",
      payload: { runId: turn.runId, messageId: turn.messageId, participantId: turn.participantId, editId: edit.editId, action: action, ...(content !== undefined ? { content: content } : {}) }
    }).then(persistOutboundEvent);
  }
  await sendNow();
  if (action === "cancel") return;
  const entries = await listOutboxEntries(edit.conversationId).catch(function () { return []; });
  const refusal = entries.find(function (entry) {
    return entry.kind === "turn.edit" && entry.payload && entry.payload.editId === edit.editId && entry.status === OUTBOX_REFUSED;
  });
  if (refusal && (edit === editing || edit.editId === (saved && saved.editId))) {
    refused(edit === editing ? editing : saved, refusal.lastError);
    await sendNow();
  }
}
