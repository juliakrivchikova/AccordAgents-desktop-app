import { createEventId } from "../base/bytes.js";
import { OUTBOX_REFUSED } from "../outbox/hubOutbox.js";
import { listOutboxEntries } from "../outbox/outboxStore.js";
import { createOutboxEvent, persistOutboundEvent, sendNow, turnOfRun } from "../outbox/sending.js";
import { render } from "./render.js";

/**
 * The queue's pencil on the phone, as on the desktop (use-queued-message-edit.ts;
 * the User, 2026-12-18: while she edits a queued message, it and what she sent
 * after it do not go, and the order never changes; the edit where the message
 * stands, as Claude's). The device each member runs on holds it (turn.edit,
 * done by QueueEdits on that device) until she saves or cancels; a refusal,
 * or one taken meanwhile, says why and keeps her text to copy.
 */

const TOO_LATE = "It was already taken as it was: copy your edit to send it again.";
const SERVER_TOO_OLD = "Your server's program is older than this phone's: update it to edit queued messages here.";

/** { conversationId, messageId, editId, members, content, phase: editing | saving | refused, reason } */
let edit;

/** Her edit of this message, if she is editing it here. */
export function queueEditOf(conversationId, messageId) {
  return edit && edit.conversationId === conversationId && edit.messageId === messageId ? edit : undefined;
}

/** The pencil: held where it waits by each member's device; a second pencil ends the first edit. */
export async function startQueueEdit(conversationId, messageId, members, content) {
  if (edit && edit.phase !== "refused") await cancelQueueEdit();
  edit = { conversationId: conversationId, messageId: messageId, editId: createEventId(), members: members, content: content, phase: "editing" };
  const started = edit;
  await render();
  await ask(started, "hold");
}

/** Save: the text goes to each member's device; the edit stays until they answer. */
export async function saveQueueEdit(text) {
  const content = String(text || "").trim();
  if (!edit || edit.phase !== "editing" || !content) return;
  edit = { ...edit, phase: "saving", content: content };
  const saving = edit;
  await render();
  await ask(saving, "save", content);
}

/** Cancel: it goes as it was. Close: a refused one goes away. */
export async function cancelQueueEdit() {
  const done = edit;
  if (!done) return;
  edit = undefined;
  await render();
  if (done.phase === "editing") await ask(done, "cancel");
}

/** Read on every drawing of the chat: a saved edit the members' devices took ends; one they refused, or whose
 *  message was taken meanwhile, says why with her text kept; leaving the chat cancels it. `rows`: every row of the
 *  chat; `queued`: her messages still queued. */
export function watchQueueEdit(conversationId, rows, queued) {
  if (edit && edit.conversationId !== conversationId) {
    void cancelQueueEdit();
    return;
  }
  if (!edit || edit.phase === "refused") return;
  const watched = edit;
  const row = rows.find(function (item) { return (item.sourceId || item.id) === watched.messageId; });
  const answer = row && row.queueEdit && row.queueEdit.editId === watched.editId ? row.queueEdit : undefined;
  const states = answer ? Object.values(answer.states || {}) : [];
  if (watched.phase === "saving" && (states.includes("saved") || (row && String(row.content || "").trim() === watched.content))) edit = undefined;
  else if (states.includes("refused") || (watched.phase === "editing" && !queued.has(watched.messageId))) refused(watched, answer && answer.reason);
}

function refused(watched, reason) {
  if (watched !== edit) return;
  edit = { ...watched, phase: "refused", reason: reason === "Unknown operation kind." ? SERVER_TOO_OLD : reason && reason !== "This message was already taken." ? reason : TOO_LATE };
  if (watched.phase === "editing") void ask(watched, "cancel");
}

/** Asks each member's device, through her server; one it refuses ends the edit with why. */
async function ask(asked, action, content) {
  for (const member of asked.members) {
    const turn = await turnOfRun(asked.conversationId, member.runId, { messageId: asked.messageId, participantId: member.participantId });
    if (!turn) continue;
    await createOutboxEvent({
      conversationId: asked.conversationId,
      kind: "turn.edit",
      payload: { runId: turn.runId, messageId: turn.messageId, participantId: turn.participantId, editId: asked.editId, action: action, ...(content !== undefined ? { content: content } : {}) }
    }).then(persistOutboundEvent);
  }
  await sendNow();
  if (action === "cancel") return;
  const entries = await listOutboxEntries(asked.conversationId).catch(function () { return []; });
  const refusal = entries.find(function (entry) {
    return entry.kind === "turn.edit" && entry.payload && entry.payload.editId === asked.editId && entry.status === OUTBOX_REFUSED;
  });
  if (refusal && edit && edit.editId === asked.editId && edit.phase !== "refused") {
    refused(edit, refusal.lastError);
    await render();
  }
}
