import { useState } from "react";
import { PencilSimpleIcon, XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { userQueueOf, waitingMessagesOfAll, type WaitingMessage } from "../../../shared/waitingMessages";
import type { ChatMessage } from "../../../shared/types";
import { IconButton } from "../primitives";

/** One of her messages in the queue above the composer. */
export interface ChatQueuedMessage {
  id: string;
  content: string;
  /** Every member it waits for: removed from the queue, it is taken back from each. */
  waiting: readonly WaitingMessage[];
  /** Those Send now gives it to at once (in a member's session, that member). */
  sendNow: readonly WaitingMessage[];
  /** Whom it waits for besides the composer's own member, as the view names
   *  members (a handle, or in the sessions view a task's title). */
  to?: string;
}

/**
 * Her messages no member has taken yet among `shown`, oldest first: the
 * timeline above the composer leaves them out (shared/timelineBottom.ts) and
 * they wait here, as in Claude Code desktop's queue above its composer (the
 * User, 2026-12-18: «сделай как в десктопе claude code»). `nameOf`: a
 * member's name, "" for one named by nothing; `only`: a member's own
 * session, its queue alone.
 */
export function composerQueue(
  shown: readonly ChatMessage[],
  messages: readonly ChatMessage[],
  nameOf: (participantId: string) => string | undefined,
  only?: string
): ChatQueuedMessage[] {
  const { queued } = userQueueOf(messages);
  if (queued.size === 0) return [];
  const waiting = waitingMessagesOfAll(messages);
  return shown.flatMap((message) => {
    const members = queued.has(message.id) ? waiting.get(message.id) ?? [] : [];
    const sendNow = only ? members.filter((member) => member.participantId === only) : members;
    if (sendNow.length === 0) return [];
    const to = members.filter((member) => member.participantId !== only).map((member) => nameOf(member.participantId)).filter(Boolean).join(", ");
    return [{ id: message.id, content: message.content.trim() || "Attachment", waiting: members, sendNow, ...(to ? { to } : {}) }];
  });
}

/** One of her messages the pencil watches (useQueuedMessageEdit): whether it is still queued, and a member's device's
 *  answer to her edit of it (her server writes it on the message). */
export interface QueueEditState {
  id: string;
  queued: boolean;
  answer?: NonNullable<ChatMessage["metadata"]>["queueEdit"];
}

export const NO_QUEUE_EDITS: readonly QueueEditState[] = [];

/** Her messages that are queued or that a member's device answered an edit of. */
export function queueEditStates(messages: readonly ChatMessage[]): QueueEditState[] {
  const { queued } = userQueueOf(messages);
  return messages.flatMap((message) => queued.has(message.id) || message.metadata?.queueEdit
    ? [{ id: message.id, queued: queued.has(message.id), ...(message.metadata?.queueEdit ? { answer: message.metadata.queueEdit } : {}) }] : []);
}

/** The pencil (useQueuedMessageEdit): her message edited in the composer. */
export interface ChatQueueEdit {
  editing?: string;
  refusal?: string;
  onEdit: (messageId: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

/** The queue above the composer: each message with Send now (it joins the
 *  member's running turn, as the composer's own send-now), the pencil (edit
 *  it in the composer while it and what follows wait) and Remove from queue
 *  (taken back from every member it waits for, it leaves the chat). */
export const ChatComposerQueue = ({ items, onTakeBack, onSendNow, edit }: {
  items: readonly ChatQueuedMessage[];
  onTakeBack?: (runId: string) => void;
  onSendNow?: (runId: string, waitingRunId?: string) => void;
  edit?: ChatQueueEdit;
}): JSX.Element | null => {
  // What was pressed: a message waiting behind another reply later can be sent now again.
  const [pressed, setPressed] = useState<ReadonlySet<string>>(() => new Set());
  if (items.length === 0 && !edit?.refusal) return null;
  const press = (key: string, action: () => void): void => {
    setPressed((current) => new Set([...current, key]));
    action();
  };
  const editing = edit?.editing !== undefined;
  return (
    <div className="chat-composer-queue" data-testid="chat-composer-queue">
      <div className="chat-composer-queue-status">
        {edit?.refusal ?? (editing ? "Editing a queued message: it and what was sent after it wait until you save."
          : `${items.length === 1 ? "1 message queued." : `${items.length} messages queued.`} Will send after the current response.`)}
        {editing && <>
          <Button variant="ghost" size="xs" data-testid="chat-composer-queued-save" onClick={edit!.onSave}>Save</Button>
          <Button variant="ghost" size="xs" className="text-ui-text-2" data-testid="chat-composer-queued-cancel" onClick={edit!.onCancel}>Cancel</Button>
        </>}
      </div>
      {items.map((item) => {
        const behind = item.sendNow.filter((member) => member.behind);
        const sendKey = `send:${behind.map((member) => member.behind!.runId).join()}`;
        const done = pressed.has(`remove:${item.id}`) || pressed.has(sendKey) || edit?.editing === item.id;
        return (
          <div key={item.id} className="chat-composer-queued" data-testid="chat-composer-queued" data-editing={edit?.editing === item.id ? "true" : undefined}>
            <span className="chat-composer-queued-text" title={item.content}>{item.content}</span>
            {item.to && <span className="chat-composer-queued-to">{item.to}</span>}
            {onSendNow && behind.length > 0 && (
              <Button variant="ghost" size="xs" className="text-ui-text-2" disabled={done} data-testid="chat-composer-queued-send-now"
                onClick={() => press(sendKey, () => behind.forEach((member) => onSendNow(member.behind!.runId, member.runId)))}>
                Send now
              </Button>
            )}
            {edit && (
              <IconButton size="xs" icon={PencilSimpleIcon} label="Edit in composer" tooltip="Edit in composer" disabled={done || editing} data-testid="chat-composer-queued-edit"
                onClick={() => edit.onEdit(item.id)} />
            )}
            {onTakeBack && (
              <IconButton size="xs" icon={XIcon} label="Remove from queue" tooltip="Remove from queue" disabled={done} data-testid="chat-composer-queued-remove"
                onClick={() => press(`remove:${item.id}`, () => item.waiting.forEach((member) => onTakeBack(member.runId)))} />
            )}
          </div>
        );
      })}
    </div>
  );
};
