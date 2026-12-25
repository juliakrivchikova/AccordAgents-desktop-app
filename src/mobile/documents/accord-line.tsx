import { CaretRightIcon, XIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { AccordMergeIcon } from "@/renderer/components/chat/accord-merge-icon";
import { FoldCaret } from "@/components/ui/fold";
import { accordLineOutcome, accordProgressStatus } from "../../shared/accordProgress";
import { accordLaunchTitleAndBody, type AccordLaunchCard } from "../../shared/accordLaunchCard";
import { useNav, usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { IconButton } from "../kit/button";
import { Record } from "../kit/record";
import { StatusLine } from "../kit/status";
import type { Chat } from "../protocol/chats";
import { closeAccord } from "../queue/operations";
import { launchOf, type Accord } from "../view/documents";
import { wordsIn } from "../view/names";
import type { Row } from "../view/rows";
import { clockOf } from "../view/time";
import { accordPeople, AccordSteps } from "./accord-steps";
import { LinkedText } from "./linked-text";

const FRAME = "mx-4 my-1 shrink-0 rounded-ui-8 border border-ui-border bg-ui-panel";
const HEAD = "flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 py-2 text-start active:bg-ui-row-active";

/** The open Accord of this chat: one line above the composer that opens it. Nothing without one. */
export const AccordLine = ({ chat }: { chat: Chat }): JSX.Element | null => {
  const nav = useNav();
  const accord = useStore(usePhone().documents, ({ pinned }) => pinned);
  if (!accord) return null;
  if (!chat.mainSessionParticipantId) return <AccordDock accord={accord} chat={chat} />;
  return (
    <div className={FRAME}>
      <button type="button" className={`${HEAD} w-full`} onClick={() => nav.go({ kind: "accord", chatId: chat.id })}>
        <Head accord={accord} chat={chat} />
        <CaretRightIcon size={16} aria-hidden className="shrink-0 text-ui-text-2" />
      </button>
    </div>
  );
};

const Head = ({ accord: { progress }, chat }: { accord: Accord; chat: Chat }): JSX.Element => (
  <>
    <AccordMergeIcon className="shrink-0" />
    <span className="sr-only">Accord:</span>
    <span className="flex min-w-0 flex-1 items-center gap-x-2 narrow:block">
      <span dir="auto" className="block min-w-0 flex-1 truncate text-label">{progress.title}</span>
      <span className={cn("shrink-0 text-note", progress.reached ? "text-ui-success" : "text-ui-text-2")}>{wordsIn(chat, accordProgressStatus(progress))}</span>
    </span>
  </>
);

/** While she types only its first line stays: the conversation needs the room. */
const AccordDock = ({ accord, chat }: { accord: Accord; chat: Chat }): JSX.Element => {
  const { folds, queue } = usePhone();
  const { launchId, progress: { title } } = accord;
  const folded = useStore(folds.foldedAccords, (kept) => kept[chat.id] === launchId);
  return (
    <section aria-label="Accord" className={`${FRAME} flex max-h-[36cqh] flex-col overflow-clip`}>
      <div className="flex shrink-0 items-center">
        <button type="button" aria-expanded={!folded} className={HEAD} onClick={() => folds.foldAccord(chat.id, launchId, !folded)}>
          <Head accord={accord} chat={chat} />
          <FoldCaret size={16} />
        </button>
        <IconButton icon={XIcon} label="Close Accord on every device" onClick={() => void queue.add(closeAccord(chat.id, { launchId, title }))} />
      </div>
      {!folded && <div className="phone-scroll border-t border-ui-border-subtle p-3 keyboard:hidden"><AccordSteps accord={accord} chat={chat} /></div>}
    </section>
  );
};

/** An Accord's start or closing line in its place in the chat. */
export const AccordRow = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element => {
  const launch = launchOf(row);
  return launch ? <AccordStart row={row} chat={chat} launch={launch} /> : <ClosedAccord row={row} chat={chat} />;
};

const AccordStart = ({ row, chat, launch }: { row: Row; chat: Chat; launch: AccordLaunchCard }): JSX.Element => {
  const { title, body } = accordLaunchTitleAndBody(launch.subject);
  const { status, lastError } = row.sending ?? {};
  return (
    <section aria-label="Accord" className="flex gap-3 rounded-ui-12 border border-ui-border bg-ui-panel p-3">
      <AccordMergeIcon className="h-lh shrink-0 text-caption" />
      <div className="min-w-0 flex-1">
        <p className="flex justify-between gap-x-3 text-caption text-quiet">
          <span className="min-w-0 wrap-anywhere">{accordPeople(chat, launch)}</span>
          <span className="shrink-0">{status === "queued" ? "Waiting to send" : clockOf(row.createdAt)}</span>
        </p>
        <h2 dir="auto" className="text-row wrap-anywhere"><LinkedText text={title} chatId={chat.id} /></h2>
        {body && <p dir="auto" className="whitespace-pre-wrap text-note text-ui-text-2 wrap-anywhere"><LinkedText text={body} chatId={chat.id} /></p>}
        {status === "refused" && <div className="pt-1 wrap-anywhere"><StatusLine tone="danger">{lastError ?? "Your server refused it."}</StatusLine></div>}
      </div>
    </section>
  );
};

/** Without the notes of its document on the phone the line only names it. */
const ClosedAccord = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element => {
  const { documents, folds } = usePhone();
  const { launchMessageId, title } = row.accordClosed!;
  const accord = useStore(documents, ({ accords }) => accords[launchMessageId]);
  const open = useStore(folds.opened, (opened) => opened[row.id] === true);
  return (
    <Record icon={<AccordMergeIcon />} title={accord?.progress.title ?? title ?? "Accord"}
      outcome={accord && { text: wordsIn(chat, accordLineOutcome(accord.progress)), tone: accord.progress.reached ? "success" : "quiet" }}
      open={open} onToggle={() => folds.toggle(row.id)}>
      {accord && <AccordSteps accord={accord} chat={chat} />}
    </Record>
  );
};
