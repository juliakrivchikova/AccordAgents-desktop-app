import { useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { InfoIcon, PencilSimpleIcon, XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { canTakeBack } from "../../../shared/paperStatus";
import { queuedBeforeReply } from "../../../shared/timelineBottom";
import { splitPickedElements, withPickedElements } from "../../../shared/pickedElements";
import { userQueueOf, waitingMessagesOfAll } from "../../../shared/waitingMessages";
import type { ChatMessage } from "../../../shared/types";
import { IconButton } from "../primitives";
import { useStableMap } from "./chat-sessions-links";
import { useSendSpoken } from "./speaking-field";
import { useAttachedFiles } from "./use-attached-files";
import { ChatQueueEditContext, type QueueEdit } from "./use-queued-message-edit";
import { WritingField } from "./writing-field";

/** One of her messages in the queue (userQueueOf), as Claude desktop shows its
 *  queue (the User, 2026-12-18: «сделай все как в клоде»): faded at the bottom
 *  of the timeline, copy, the pencil and × on hover, Send now (Send N now for several) under the last. */
export interface ChatQueuedRow {
  /** × takes it back from every member it waits for. */
  runIds: readonly string[];
  /** It carries comments: they are not one text to edit. */
  comments?: true;
  /** It cannot be taken back (canTakeBack): what it published stays published (the User, 2027-01-01). */
  kept?: true;
  /** On the last one: each queued message here given at once to the member
   *  whose reply it waits behind (its run, then the message's). */
  sendAll?: { count: number; runs: readonly (readonly [string, string])[] };
}

const NO_QUEUED_ROWS: ReadonlyMap<string, ChatQueuedRow> = new Map();

/** Her queued messages among `shown`, oldest first; `only`: a member's own
 *  session, its queue alone. */
export function queuedRowsOf(shown: readonly ChatMessage[], messages: readonly ChatMessage[], only?: string): ReadonlyMap<string, ChatQueuedRow> {
  const { queued } = userQueueOf(messages), unreplied = queuedBeforeReply(messages, only); // no reply yet: in it at once, controls off
  if (queued.size === 0 && unreplied.size === 0) return NO_QUEUED_ROWS;
  const waiting = waitingMessagesOfAll(messages);
  const items = shown.flatMap((message) => {
    const members = queued.has(message.id) ? waiting.get(message.id) ?? [] : [];
    const here = only ? members.filter((member) => member.participantId === only) : members;
    return here.length > 0 || unreplied.has(message.id) ? [{ id: message.id, members, here, ...(message.metadata?.comments ? { comments: true as const } : {}), ...(canTakeBack(message) ? {} : { kept: true as const }) }] : [];
  });
  const runs = items.flatMap((item) => item.here.flatMap((member) => (member.behind ? [[member.behind.runId, member.runId] as const] : [])));
  // Send now stays under the last while it cannot send (no reply yet, a turn ending): it came and went with them.
  const count = Math.max(1, items.filter((item) => item.here.some((member) => member.behind)).length);
  return new Map(items.map((item, index) => [item.id, { runIds: item.members.map((member) => member.runId), ...(item.comments ? { comments: true as const } : {}), ...(item.kept ? { kept: true as const } : {}), ...(index === items.length - 1 ? { sendAll: { count, runs } } : {}) }]));
}

/** The rows keeping their identity while unchanged: a queued message's row is
 *  not drawn again on every update while members work. */
export function useQueuedRows(rows: ReadonlyMap<string, ChatQueuedRow>): ReadonlyMap<string, ChatQueuedRow> {
  const kept = useRef(new Map<string, { signature: string; row: ChatQueuedRow }>());
  const stable = useMemo(() => {
    const next = new Map<string, { signature: string; row: ChatQueuedRow }>();
    for (const [id, row] of rows) {
      const signature = JSON.stringify(row);
      const before = kept.current.get(id);
      next.set(id, before?.signature === signature ? before : { signature, row });
    }
    kept.current = next;
    return new Map([...next].map(([id, entry]) => [id, entry.row]));
  }, [rows]);
  return useStableMap(stable);
}

/** One of her messages the pencil watches (QueueEditor.watch): whether it is still queued, and a member's device's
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

/** A queued message's controls on hover, as Claude's (copy and ×) with the
 *  pencil: edit it where it stands (ChatQueuedMessageEditor). */
export function ChatQueuedActions({ messageId, row, copy, onTakeBack }: {
  messageId: string;
  row: ChatQueuedRow;
  copy: ReactNode;
  onTakeBack?: (runId: string) => void;
}): JSX.Element {
  useLocale();
  const editor = useContext(ChatQueueEditContext);
  const [removed, setRemoved] = useState(false);
  return (
    <>
      {copy}
      {editor && !row.comments && (
        <IconButton size="xs" icon={PencilSimpleIcon} label={t("Edit")} tooltip={t("Edit")} disabled={removed || row.runIds.length === 0} data-testid="chat-queued-edit"
          onClick={() => void editor.start(messageId)} />
      )}
      {onTakeBack && !row.kept && (
        <IconButton size="xs" icon={XIcon} label={t("Remove from queue")} tooltip={t("Remove from queue")} disabled={removed || row.runIds.length === 0} data-testid="chat-queued-remove"
          onClick={() => {
            setRemoved(true);
            row.runIds.forEach(onTakeBack);
          }} />
      )}
    </>
  );
}

/** Send now (Send N now for several), quiet text under the last queued message (the User, 2026-12-19): every
 *  queued message joins the running reply it waits behind (the CLI's send-now). */
export function ChatQueueSendAll({ sendAll, onSendNow }: {
  sendAll: NonNullable<ChatQueuedRow["sendAll"]>;
  onSendNow: (runId: string, waitingRunId?: string) => void;
}): JSX.Element {
  useLocale();
  // What was pressed: what waits behind another reply later can be sent now again.
  const [pressed, setPressed] = useState<string>();
  const key = sendAll.runs.join();
  return (
    <Button variant="ghost" size="xs" className="chat-queue-send-all text-ui-text-2" disabled={pressed === key || sendAll.runs.length === 0} data-testid="chat-queue-send-all"
      onClick={() => {
        setPressed(key);
        sendAll.runs.forEach(([runId, waitingRunId]) => onSendNow(runId, waitingRunId));
      }}>
      {sendAll.count === 1 ? t("Send now") : t("Send {count} now", { count: sendAll.count })}
    </Button>
  );
}

/** Her queued message edited where it stands, as Claude's edit box: the text,
 *  then ⓘ, Cancel and Save. Enter saves, Esc cancels. Refused, it says why and
 *  keeps her text to copy. */
export function ChatQueuedMessageEditor({ edit, original }: { edit: QueueEdit; original: string }): JSX.Element {
  useLocale();
  const editor = useContext(ChatQueueEditContext);
  // The elements she picked stay with the message: its chips are under the edit.
  const { text: words, elements } = splitPickedElements(edit.content || original);
  const [text, setText] = useState(words);
  const name = useId();
  const { files, attached, isReady } = useAttachedFiles();
  const spoken = useSendSpoken(name, () => { if ((text.trim() || elements.length) && isReady) void editor?.save(withPickedElements(text, elements), attached); });
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const open = edit.phase === "editing";
  useEffect(() => {
    if (!open || !field.current) return;
    field.current.focus();
    field.current.setSelectionRange(field.current.value.length, field.current.value.length);
  }, [open]);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      editor?.cancel();
    } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      spoken.send();
    }
  };
  return (
    <div data-testid="chat-queued-editor" data-phase={edit.phase}>
      <WritingField ref={field} frameClassName="chat-queued-editor" className="min-h-0 text-ui-14" value={text} readOnly={!open} aria-label={t("Edit queued message")}
        data-testid="chat-queued-editor-text" names={[name]} files={files} onValueChange={setText} onKeyDown={onKeyDown}>
        {edit.phase === "refused" ? (
          <>
            <span className="chat-queued-editor-reason" data-testid="chat-queued-editor-reason">{edit.reason ? tMessage(edit.reason) : undefined}</span>
            <Button variant="ghost" size="xs" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}>{t(copied ? "Copied" : "Copy")}</Button>
            <Button variant="ghost" size="xs" data-testid="chat-queued-editor-close" onClick={() => editor?.cancel()}>{t("Close")}</Button>
          </>
        ) : (
          <>
            <IconButton size="xs" icon={InfoIcon} label={t("About editing a queued message")} tooltip={t(HELD_NOTE)} />
            <Button variant="ghost" size="xs" disabled={edit.phase === "saving"} data-testid="chat-queued-editor-cancel" onClick={() => editor?.cancel()}>{t("Cancel")}</Button>
            <Button size="xs" disabled={!open || !isReady || !(text.trim() || elements.length || spoken.isSpeaking)} data-testid="chat-queued-editor-save" onClick={spoken.send}>
              {t(edit.phase === "saving" ? "Saving…" : "Save")}
            </Button>
          </>
        )}
      </WritingField>
    </div>
  );
}

const HELD_NOTE = "While you edit it, this message and those sent after it wait: they go in the same order once you save or cancel.";
