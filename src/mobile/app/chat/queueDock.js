import { keepingReaderAtLatest } from "./chatScroll.js";
import { cancelQueueEdit, queueEditLine, saveQueueEdit, startQueueEdit, watchQueueEdit } from "./queueEdit.js";
import { selectedConversationId } from "../chats/openChat.js";
import { sendNowPressedRunIds, stopRequestedRunIds, stopRunFromPhone } from "../outbox/sending.js";
import { sessionsMessageOf, sessionsRules } from "../sessions/sessionsState.js";

/**
 * Her queue above the composer, as on the desktop (chat-composer-queue.tsx;
 * the User, 2026-12-18: «сделай как в десктопе claude code»): her messages no
 * member has taken yet leave the timeline and wait here, with Send now, Edit
 * in composer (queueEdit.js) and Remove from queue; those she removed from it
 * are gone. `rows`: what the
 * screen would draw; `all`: every row of the chat, which says who took what;
 * `screen`: null on a screen with no queue (a thread, an Accord), else the
 * member whose session it is ("" for the chat); `nameOf`: a member's name as
 * the view says it ("" for one named by nothing), else its handle. Returns
 * the rows to draw.
 */
export function withQueueDock(rows, all, screen, nameOf) {
  const shared = sessionsRules();
  const conversationId = selectedConversationId();
  if (screen === null || !shared || typeof shared.withoutUserQueue !== "function") {
    renderQueueDock([], conversationId);
    return rows;
  }
  const messages = all.map(sessionsMessageOf);
  const { queued } = shared.userQueueOf(messages);
  watchQueueEdit(conversationId, all, queued);
  const waiting = shared.waitingMessagesOfAll(messages);
  const labels = new Map(messages.map(function (message) { return [message.participantId, message.participantLabel]; }));
  const items = [];
  for (const row of rows) {
    const message = sessionsMessageOf(row);
    const members = queued.has(message.id) ? waiting.get(message.id) || [] : [];
    const sendNow = screen ? members.filter(function (member) { return member.participantId === screen; }) : members;
    if (sendNow.length === 0 || items.some(function (item) { return item.id === message.id; })) continue;
    const to = members.filter(function (member) { return member.participantId !== screen; })
      .map(function (member) { return nameOf ? nameOf(member.participantId) : labels.get(member.participantId) || ""; }).filter(Boolean).join(", ");
    items.push({ id: message.id, content: String(row.content || "").trim() || "Attachment", members: members, sendNow: sendNow, to: to });
  }
  renderQueueDock(items, conversationId);
  return shared.withoutUserQueue(rows, sessionsMessageOf, messages);
}

function pressed(runId) {
  return stopRequestedRunIds.has(runId) || sendNowPressedRunIds.has(runId);
}

function renderQueueDock(items, conversationId) {
  const dock = document.getElementById("queue-dock");
  if (!dock) return;
  const edit = queueEditLine(conversationId);
  const signature = JSON.stringify([edit, items.map(function (item) {
    return [item.id, item.content, item.to, item.members.map(function (member) {
      return [member.runId, member.behind ? member.behind.runId : "", pressed(member.runId), member.behind ? pressed(member.behind.runId) : false];
    })];
  })]);
  if (dock.dataset.signature === signature) return;
  keepingReaderAtLatest(function () {
    dock.dataset.signature = signature;
    dock.replaceChildren();
    dock.hidden = items.length === 0 && !edit;
    if (dock.hidden) return;
    const status = document.createElement("div");
    status.className = "queue-dock-status";
    status.textContent = edit ? edit.text : (items.length === 1 ? "1 message queued." : items.length + " messages queued.") + " Will send after the current response.";
    if (edit) status.classList.add("is-edit");
    if (edit && edit.editing) {
      const actions = document.createElement("span");
      actions.className = "queue-dock-edit-actions";
      actions.append(queueButton("is-save", "Save", "Save the edit", false, saveQueueEdit), queueButton("is-cancel", "Cancel", "Cancel the edit", false, cancelQueueEdit));
      status.append(actions);
    }
    dock.append(status, ...items.map(function (item) { return queuedItem(item, conversationId, edit && edit.editing); }));
  });
}

function queuedItem(item, conversationId, editing) {
  const line = document.createElement("div");
  line.className = "queue-dock-item";
  if (editing === item.id) line.dataset.editing = "true";
  const text = document.createElement("span");
  text.className = "queue-dock-text";
  text.textContent = item.content;
  line.append(text);
  if (item.to) {
    const to = document.createElement("span");
    to.className = "queue-dock-to";
    to.textContent = item.to;
    line.append(to);
  }
  const behind = item.sendNow.filter(function (member) { return member.behind; });
  const sent = behind.length > 0 && behind.every(function (member) { return pressed(member.behind.runId); });
  const removing = sent || item.members.some(function (member) { return stopRequestedRunIds.has(member.runId); });
  if (behind.length > 0) {
    line.append(queueButton("is-send-now", "Send now", "Send this message now", removing, async function () {
      for (const member of behind) {
        await stopRunFromPhone(member.behind.runId, undefined, { messageId: member.behind.messageId, participantId: member.participantId, sendNow: true, waitingRunId: member.runId });
      }
    }));
  }
  line.append(queueButton("is-edit", "\u270E", "Edit in composer", removing || Boolean(editing), function () {
    return startQueueEdit(conversationId, item);
  }));
  line.append(queueButton("is-take-back", "×", "Remove from queue", removing || editing === item.id, async function () {
    for (const member of item.members) {
      await stopRunFromPhone(member.runId, undefined, { messageId: item.id, participantId: member.participantId });
    }
  }));
  return line;
}

function queueButton(className, text, label, disabled, press) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "message-waiting-action " + className;
  button.textContent = text;
  button.setAttribute("aria-label", label);
  button.disabled = disabled;
  button.addEventListener("click", function (event) {
    event.preventDefault();
    if (button.disabled) return;
    for (const other of button.parentElement.querySelectorAll("button")) other.disabled = true;
    void press();
  });
  return button;
}
