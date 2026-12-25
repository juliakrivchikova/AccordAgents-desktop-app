import { cn } from "@/lib/utils";
import { AccordMergeIcon } from "@/renderer/components/chat/accord-merge-icon";
import { accordLaunchTitleAndBody, type AccordLaunchCard } from "../../shared/accordLaunchCard";
import { accordLineOutcome } from "../../shared/accordProgress";
import { usePhone } from "../app/nav";
import { useNames } from "../app/use-names";
import { useStore } from "../data/store";
import { Record } from "../kit/record";
import type { Chat } from "../protocol/chats";
import { wordsIn } from "../view/names";
import type { Row } from "../view/rows";
import { clockOf } from "../view/time";
import { AccordPeople, AccordSteps } from "./accord-steps";
import { LinkedText } from "./linked-text";

/** The words of a message that starts an Accord: what it is about, who leads it and who is in it. */
export const AccordStart = ({ row, chat, launch }: { row: Row; chat: Chat; launch: AccordLaunchCard }): JSX.Element => {
  const { title, body } = accordLaunchTitleAndBody(launch.subject);
  return (
    <section aria-label="Accord" className={cn("flex gap-3 rounded-ui-12 border border-ui-border bg-ui-panel p-3", row.sending?.status === "queued" && "text-ui-text-2")}>
      <AccordMergeIcon className="h-lh shrink-0 text-caption" />
      <div className="min-w-0 flex-1">
        <div className="flex justify-between gap-x-3 text-caption text-quiet">
          <AccordPeople chat={chat} card={launch} />
          {row.sending?.status !== "refused" && <time dateTime={row.createdAt} className="shrink-0">{clockOf(row.createdAt)}</time>}
        </div>
        <h2 dir="auto" className="text-row wrap-anywhere"><LinkedText text={title} chatId={chat.id} /></h2>
        {body && <p dir="auto" className="whitespace-pre-wrap text-note text-ui-text-2 wrap-anywhere"><LinkedText text={body} chatId={chat.id} /></p>}
      </div>
    </section>
  );
};

/** The line an Accord left where it was closed. Without the notes of its document on the phone it only names it. */
export const ClosedAccord = ({ row, chat }: { row: Row; chat: Chat }): JSX.Element => {
  const { documents, folds } = usePhone();
  const names = useNames();
  const { launchMessageId, title } = row.accordClosed!;
  const accord = useStore(documents, ({ accords }) => accords[launchMessageId]);
  const open = useStore(folds.opened, (opened) => opened[row.id] === true);
  return (
    <Record icon={<span role="img" aria-label="Accord"><AccordMergeIcon /></span>} title={accord?.progress.title ?? title ?? "Accord"}
      outcome={accord && { text: wordsIn(names, accordLineOutcome(accord.progress)), tone: accord.progress.reached ? "success" : "quiet" }}
      open={open} onToggle={() => folds.toggle(row.id)}>
      {accord && <AccordSteps accord={accord} chat={chat} />}
    </Record>
  );
};
