import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { pickedElementLabel, splitPickedElements } from "../../shared/pickedElements";
import { useNav } from "../app/nav";
import { AccordStart } from "../documents/accord-row";
import type { Chat } from "../protocol/chats";
import { launchOf } from "../view/documents";
import { authorOf } from "../view/names";
import type { Row } from "../view/rows";
import { clockOf } from "../view/time";
import { filesOf, isAtWork } from "../view/turn";
import { FilePicture, MessageFiles } from "./message-files";
import { Author, MessageHead } from "./message-head";
import { MessageLayer } from "./message-layer";
import { LiveReply } from "./message-live";
import { MessageText } from "./message-text";
import { Steps } from "./steps";
import { isOnRow } from "./tap";

interface MessageProps {
  row: Row;
  chat: Chat;
  /** A member's name and picture above its words, as in chats without a main session. */
  attributed?: boolean;
  /** At the start of its head line, where a name would stand: how long the turn takes. */
  head?: ReactNode;
  /** The screen says over its messages what `head` says. */
  isHeadAbove?: boolean;
  /** Under its head line, over what the turn did: whose message it handles. */
  handled?: ReactNode;
  /** The tasks given in it: between what a finished turn did and its answer, and under what a running one has written. */
  tasks?: ReactNode;
}

/** One message: the start of an Accord, hers, a member's with its words and steps as they are written, or a line of the app. */
export const Message = ({ row, chat, attributed = false, head, isHeadAbove, handled, tasks }: MessageProps): JSX.Element => {
  if (row.role === "system") return <div className="flex flex-col gap-2 text-note text-quiet"><MessageText chatId={chat.id} text={row.content} /><MessageFiles row={row} chatId={chat.id} files={filesOf(row)} /></div>;
  const launch = launchOf(row);
  if (launch) return <><AccordStart row={row} chat={chat} launch={launch} /><MessageFiles row={row} chatId={chat.id} files={filesOf(row)} /></>;
  if (row.role === "you") return <Own row={row} chatId={chat.id} />;
  return <Reply row={row} chat={chat} tasks={tasks} handled={handled} isHeadAbove={isHeadAbove} head={attributed ? <Author row={row} chat={chat} /> : head} />;
};

/** Hers: subdued until her server has it. One it did not take has the reason under it, not a time. */
const Own = ({ row, chatId }: { row: Row; chatId: string }): JSX.Element => {
  const { text, elements } = splitPickedElements(row.content);
  const onComments = row.comments?.flatMap(({ attachmentIds = [] }) => attachmentIds) ?? [];
  const files = (isHere: (id: string) => boolean) => <MessageFiles row={row} chatId={chatId} files={row.attachments?.filter(({ id }) => isHere(id)) ?? []} />;
  return (
    <article aria-label={row.sending?.status === "queued" ? "You, on its way" : "You"} className={cn("ms-auto flex w-fit max-w-6/7 flex-col gap-2 rounded-ui-12 border px-3 pt-2.5 pb-2 text-reading",
      row.sending?.status === "queued" ? "border-ui-border bg-ui-panel text-ui-text-2" : "border-transparent bg-ui-subtle")}>
      {row.comments ? row.comments.map(({ id, place, text: said, picture, attachmentIds }) => (
        <div key={id}>
          {(!picture || picture.paper) && <p className="text-caption wrap-anywhere text-quiet">{picture ? picture.paper : place}</p>}
          {picture && <div className="py-1"><FilePicture place="among" file={picture} chatId={chatId} messageId={picture.messageId} commentId={id} /></div>}
          {said && <MessageText chatId={chatId} text={said} />}
          {attachmentIds && <div className="pt-1">{files((id) => attachmentIds.includes(id))}</div>}
        </div>
      )) : text.trim() && <MessageText chatId={chatId} text={text} />}
      {elements.map((element, index) => {
        const { tag, words, page } = pickedElementLabel(element);
        return (
          <div key={index} className="rounded-ui-6 border border-ui-border px-2 py-1 text-caption">
            <p className="truncate"><code>{tag}</code> {words}</p>
            <p className="truncate text-quiet">{page}</p>
          </div>
        );
      })}
      {files((id) => !onComments.includes(id))}
      {row.sending?.status !== "refused" && <time dateTime={row.createdAt} className="-mt-1 text-end text-caption text-quiet">{clockOf(row.createdAt)}</time>}
    </article>
  );
};

const Reply = ({ row, chat, head, isHeadAbove, handled, tasks }: MessageProps): JSX.Element => {
  const isRunning = row.status === "pending";
  const { openLive, isSilent } = useLive(row);
  const files = filesOf(row);
  return (
    <article aria-label={authorOf(row, chat)} className="flex flex-col gap-3 text-reading" onClick={isRunning ? (event) => { if (isOnRow(event)) openLive(); } : undefined}>
      {(head || row.status === "error") && <MessageHead row={row} isSaidAbove={isHeadAbove && !isSilent}>{isSilent ? <span role="status">No live connection</span> : head}</MessageHead>}
      {handled}
      <Steps row={row} chat={chat} tasks={tasks} />
      {files.length > 0 && <MessageFiles row={row} chatId={chat.id} files={files} />}
      <MessageLayer name="live" id={row.id}><LiveReply row={row} chat={chat} /></MessageLayer>
    </article>
  );
};

const SAID_MS = 1_600;

/** A tap on an answer being written opens its words on a screen of their own. One that has done nothing yet says for a moment that there is nothing to follow. */
const useLive = (row: Row): { openLive: () => void; isSilent: boolean } => {
  const nav = useNav();
  const [isSilent, setSilent] = useState(false);
  useEffect(() => {
    if (!isSilent) return;
    const timer = setTimeout(() => setSilent(false), SAID_MS);
    return () => clearTimeout(timer);
  }, [isSilent]);
  return { isSilent, openLive: () => { if (isAtWork(row)) nav.show({ name: "live", id: row.id }); else setSilent(true); } };
};
