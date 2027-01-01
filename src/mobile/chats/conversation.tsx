import { PushPinIcon, PushPinSlashIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { formatCompactRelativeTime } from "../../shared/timeWords";
import { Layer } from "../app/layer";
import { useNav, usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { lastMovedAt } from "../data/unread";
import { Button } from "../kit/button";
import { SignalMark } from "../kit/marks";
import { Sheet } from "../kit/sheet";
import { StatusLine } from "../kit/status";
import { useLongPress } from "../kit/touch";
import type { Chat } from "../protocol/chats";
import { failureOf } from "../protocol/failures";
import { pinChat } from "../queue/operations";
import { askedLabel } from "../view/cards";
import { previewOf, signalOf, type ListedChat } from "../view/chats";
import { namesIn } from "../view/names";
import { useEnter } from "./use-chats";

interface ConversationProps {
  listed: ListedChat;
  now: number;
  /** Says what it asks her in place of its last words. */
  asking?: boolean;
}

const Asked = ({ listed: { chat, requests, alerts } }: { listed: ListedChat }): JSX.Element => {
  const labels = [...alerts.map(() => "Urgent alert"), ...requests.map((asked) => askedLabel(asked, namesIn(chat)))];
  return <span className={alerts.length > 0 ? "text-ui-danger" : "text-ui-warning"}>{labels[0] ?? "Waiting for you"}{labels.length > 1 && ` +${labels.length - 1}`}</span>;
};

const LastWords = ({ chat }: { chat: Chat }): JSX.Element => {
  const draft = useStore(usePhone().drafts.all, (drafts) => drafts[`chat:${chat.id}`]?.text?.trim());
  const { who, text } = previewOf(chat);
  return draft ? <><span className="me-1 text-ui-warning">Draft</span> {draft}</> : <>{who && `${who}: `}{text}</>;
};

/** A chat in the list, in a filter and among what a search found. */
export const Conversation = ({ listed, now, asking = false }: ConversationProps): JSX.Element => {
  const { chat, unread, pinRefused } = listed;
  const nav = useNav();
  const enter = useEnter();
  const signal = signalOf(listed);
  const moved = lastMovedAt(chat);
  const hold = useLongPress(() => {
    navigator.vibrate?.(10);
    nav.show({ name: "chat-actions", id: chat.id });
  });
  return (
    <button type="button" onClick={() => enter(listed)} {...hold} className="group mx-1 flex min-w-0 rounded-ui-8 text-start active:bg-ui-row-active">
      <span className="mt-2 flex h-lh w-8 shrink-0 items-center justify-center text-row">{signal && <SignalMark signal={signal} />}</span>
      <span className="me-3 min-w-0 flex-1 border-t border-ui-border-subtle py-2 group-first:border-transparent">
        <span className="flex items-baseline gap-2">
          <span dir="auto" className={cn("min-w-0 flex-1 truncate text-row", unread && "font-semibold")}>{chat.title}</span>
          <time dateTime={moved} className="shrink-0 text-caption text-quiet">{formatCompactRelativeTime(moved, now)}</time>
        </span>
        <span dir="auto" className="mt-0.5 block truncate text-note text-ui-text-2">{asking ? <Asked listed={listed} /> : <LastWords chat={chat} />}</span>
        {pinRefused && <span className="mt-0.5 block text-note text-ui-danger">{pinRefused}</span>}
      </span>
    </button>
  );
};

const Actions = ({ chat }: { chat: Chat }): JSX.Element => {
  const nav = useNav();
  const { queue } = usePhone();
  // The sheet leaves with the words she tapped, though the chat is pinned by then.
  const [pinned] = useState(chat.pinned === true);
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const pin = (): void => {
    setBusy(true);
    queue.add(pinChat(chat.id, !pinned)).then(nav.close, (error: unknown) => setFailure(failureOf(error).reason)).finally(() => setBusy(false));
  };
  return (
    <Sheet title={chat.title}>
      <div className="flex flex-col gap-2">
        {failure && <StatusLine tone="danger">{failure}</StatusLine>}
        <Button busy={busy} onClick={pin}>{pinned ? <><PushPinSlashIcon />Unpin</> : <><PushPinIcon />Pin</>}</Button>
        <Button variant="text" onClick={nav.close}>Cancel</Button>
      </div>
    </Sheet>
  );
};

/** What a long press on a chat offers. */
export const ChatActions = ({ listed }: { listed: readonly ListedChat[] }): JSX.Element => (
  <Layer name="chat-actions">
    {({ id }) => {
      const held = listed.find(({ chat }) => chat.id === id);
      return held && <Actions key={id} chat={held.chat} />;
    }}
  </Layer>
);
