import { CaretRightIcon, XIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { AccordMergeIcon } from "@/renderer/components/chat/accord-merge-icon";
import { FoldCaret } from "@/components/ui/fold";
import { accordProgressStatus } from "../../shared/accordProgress";
import { useNav, usePhone } from "../app/nav";
import { useNames } from "../app/use-names";
import { useAct } from "../chat/use-act";
import { useStore } from "../data/store";
import { IconButton } from "../kit/button";
import { typedField, useTyping } from "../kit/typing";
import type { Chat } from "../protocol/chats";
import { closeAccord } from "../queue/operations";
import type { Accord } from "../view/documents";
import { wordsIn } from "../view/names";
import { AccordSteps } from "./accord-steps";

const FRAME = "mx-4 my-1 rounded-ui-8 border border-ui-border bg-ui-panel";
const HEAD = "flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 py-2 text-start active:bg-ui-row-active";

/** The open Accord of this chat: one line above the composer that opens it. Nothing without one. */
export const AccordLine = ({ chat }: { chat: Chat }): JSX.Element | null => {
  const nav = useNav();
  const accord = useStore(usePhone().documents, ({ pinned }) => pinned);
  if (!accord) return null;
  if (!chat.mainSessionParticipantId) return <AccordDock accord={accord} chat={chat} />;
  return (
    <div className={FRAME}>
      <button type="button" className={`${HEAD} w-full`} onClick={() => nav.go({ kind: "accord", chatId: chat.id, launchId: accord.launchId })}>
        <Head accord={accord} />
        <CaretRightIcon size={16} aria-hidden className="shrink-0 text-ui-text-2" />
      </button>
    </div>
  );
};

const Head = ({ accord: { progress }, open = false }: { accord: Accord; open?: boolean }): JSX.Element => {
  const names = useNames();
  return (
    <>
      <AccordMergeIcon className="shrink-0" />
      <span className="sr-only">Accord:</span>
      <span className="flex min-w-0 flex-1 items-center gap-x-2 narrow:block">
        <span dir="auto" className={cn("block min-w-0 flex-1 text-label", open ? "wrap-anywhere" : "truncate")}>{progress.title}</span>
        <span className={cn("shrink-0 text-note", progress.reached ? "text-ui-success" : "text-ui-text-2")}>{wordsIn(names, accordProgressStatus(progress))}</span>
      </span>
    </>
  );
};

/** While she types only its first line stays, for the conversation needs the room; a tap on it ends the typing and opens it. */
const AccordDock = ({ accord, chat }: { accord: Accord; chat: Chat }): JSX.Element => {
  const { folds } = usePhone();
  const { busy, act } = useAct();
  const isTyping = useTyping();
  const { launchId, progress: { title } } = accord;
  const isFolded = useStore(folds.foldedAccords, (kept) => kept[chat.id] === launchId);
  const open = !isFolded && !isTyping;
  const toggle = (): void => {
    typedField()?.blur();
    folds.foldAccord(chat.id, launchId, open);
  };
  return (
    <section aria-label="Accord" className={`${FRAME} phone-scroll max-h-[36cqh]`}>
      <div className={cn("top-0 flex items-center bg-ui-panel tall:sticky", open && "border-b border-ui-border-subtle")}>
        <button type="button" aria-expanded={open} className={HEAD} onClick={toggle}>
          <Head accord={accord} open={open} />
          <FoldCaret size={16} />
        </button>
        <IconButton icon={XIcon} label="Close Accord on every device" busy={busy} onClick={() => act(closeAccord(chat.id, { launchId, title }))} />
      </div>
      {open && <div className="p-3"><AccordSteps accord={accord} chat={chat} /></div>}
    </section>
  );
};
