import { CardsIcon, ChatCircleDotsIcon, CheckIcon, ClipboardTextIcon, ListChecksIcon, TerminalWindowIcon, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { sessionsMentionText, sessionsViewSummaryText } from "../../shared/sessionsViewText";
import type { Attached } from "../../shared/types";
import type { UsedCardOption, UsedCardQuestion } from "../../shared/usedCards";
import { usePhone } from "../app/nav";
import { FileParts } from "../chat/message-files";
import { MessageText } from "../chat/message-text";
import { OptionPicture, type PicturedOption } from "../chat/option-picture";
import { useStore } from "../data/store";
import { Record as RecordLine } from "../kit/record";
import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import { answerLabel, askerOf, cardLabel } from "../view/cards";
import { clockOf, dayAndClockOf } from "../view/time";
import { visible } from "../view/visible";
import { Quote } from "./quote";
import { useNames } from "../app/use-names";

const MARKS: Record<NonNullable<Card["usedIcon"]> | "choice", { icon: Icon; name: string }> = {
  question: { icon: ChatCircleDotsIcon, name: "Question" },
  plan: { icon: ClipboardTextIcon, name: "Plan" },
  terminal: { icon: TerminalWindowIcon, name: "Command" },
  card: { icon: CardsIcon, name: "Request" },
  choice: { icon: ListChecksIcon, name: "Choice" }
};

/** A used card in its place: what was asked, by whom, how it ended and when. It opens to the whole of it, to be read only. */
export const CardRecord = ({ card, chat }: { card: Card; chat: Chat }): JSX.Element => {
  const { folds } = usePhone();
  const isOpen = useStore(folds.opened, (opened) => opened[card.id] === true);
  const names = useNames(chat);
  const { used, outcome = "Answered" } = card;
  const { icon: Mark, name } = MARKS[card.usedIcon ?? (card.kind === "choice" ? "choice" : "card")];
  const asked = used?.questions?.length === 1 ? used.questions[0]!.question : cardLabel(card, names);
  const summary = used?.summary && visible((card.kind === "choice" ? sessionsMentionText : sessionsViewSummaryText)(used.summary, names));
  const isAnyAnswered = used?.questions?.some(isAnswered) === true;
  const labelOf = (label: string): string => answerLabel(card, label, names);
  return (
    <RecordLine icon={<Mark size={16} role="img" aria-label={name} />} open={isOpen} onToggle={() => folds.toggle(card.id)} title={
      <>
        <span className={isOpen ? "whitespace-pre-wrap" : undefined}>{asked}</span>
        <span className={cn("block text-caption text-quiet", used?.notReceived ? "whitespace-normal" : "truncate")}>{[askerOf(card, chat, names), labelOf(outcome), clockOf(card.decidedAt ?? "")].filter(Boolean).join(", ")}</span>
      </>
    }>
      {/* A server before 1.11.23 keeps nothing of an answered choice but its outcome. */}
      {used && <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5">
        {summary && summary !== asked && <p className="text-body whitespace-pre-wrap wrap-anywhere">{summary}</p>}
        {used?.details && used.details.length > 0 && <Quote>{used.details.join("\n")}</Quote>}
        {used?.plan && (
          <>
            {used.plan.text ? <MessageText chatId={chat.id} text={used.plan.text} asWritten /> : <p className="text-note text-ui-text-2">The plan was not kept with this card.</p>}
            {used.plan.cut && <p className="text-note text-ui-warning">The plan is cut here.</p>}
            {used.plan.path && <p className="text-caption text-quiet wrap-anywhere">Plan file: {used.plan.path}</p>}
          </>
        )}
        {used?.questions?.map((question, index) => (
          <section key={question.id} className="grid grid-cols-[minmax(0,1fr)] gap-1">
            {question.header && <p className="text-caption text-quiet">{question.header}</p>}
            {(index > 0 || question.question !== asked) && <h3 className="text-label whitespace-pre-wrap">{question.question}</h3>}
            <PickedOptions options={question.options} question={question.question} chatId={chat.id} place={card.id} />
            {question.ownHidden && <p className="text-note text-ui-text-2">Hidden: a secret answer is not kept.</p>}
            {question.own && <Words label="Your answer" text={question.own} />}
            {question.note && <Words label="Note" text={question.note} />}
            <Attachments chatId={chat.id} attached={question.attached} />
            {isAnyAnswered && !isAnswered(question) && <p className="text-note text-ui-text-2">Not answered</p>}
          </section>
        ))}
        {used?.options && <PickedOptions options={used.options.map((option) => ({ ...option, label: labelOf(option.label) }))} />}
        {used?.words?.map(({ label, text }) => <Words key={label} label={label} text={text} />)}
        <Attachments chatId={chat.id} attached={used?.attached} />
        <p className="text-caption text-quiet">{[labelOf(endingOf(card)), dayAndClockOf(used?.at ?? card.decidedAt ?? "")].filter(Boolean).join(", ")}</p>
      </div>}
    </RecordLine>
  );
};

/** How it ended, for the line under what was asked: in one word where the picks above say the rest. */
const endingOf = ({ kind, outcome = "Answered", used }: Card): string => {
  const isGiven = kind === "choice" ? outcome !== "Cancelled" && outcome !== "Expired" : used?.questions?.some(isAnswered);
  const ended = used?.ended ?? (isGiven ? "Answered" : outcome);
  const by = used?.by === "you" ? " by you" : used?.by === "main" && !ended.includes("by the main session") ? " by the main session" : "";
  return ended + by;
};

const isAnswered = ({ options, own, ownHidden, attached }: UsedCardQuestion): boolean => options.some(({ picked }) => picked) || own !== undefined || ownHidden === true || attached !== undefined;

/** What she attached to the answer. */
const Attachments = ({ chatId, attached: { imageAttachments = [], fileAttachments = [] } = {} }: { chatId: string; attached: Attached | undefined }): JSX.Element => (
  <FileParts pictures={imageAttachments.map((file) => ({ file, chatId }))} others={fileAttachments.map((file) => ({ file, chatId }))} />
);

const Words = ({ label, text }: { label: string; text: string }): JSX.Element => (
  <p className="text-note whitespace-pre-wrap wrap-anywhere"><span className="text-quiet">{label}: </span>{text}</p>
);

const PickedOptions = ({ options, question = "", chatId = "", place }: { options: readonly UsedCardOption[]; question?: string; chatId?: string; place?: string }): JSX.Element | null => {
  if (options.length === 0) return null;
  const pictured = options.flatMap(({ id, label, description, picture, picked }): PicturedOption[] => (picture ? [{ id, label, description, file: picture, isChosen: picked === true }] : []));
  return (
    <ol className="grid grid-cols-1 gap-1">
      {options.map(({ id, label, description, picked, recommended }, index) => (
        <li key={id} className={cn("flex gap-2 text-note", !picked && "text-ui-text-2")}>
          <span className="mt-0.5 w-4 shrink-0">{picked && <CheckIcon size={16} weight="bold" role="img" aria-label="Picked" className="text-ui-link" />}</span>
          <span className="min-w-0">
            {pictured.filter((option) => option.id === id).map((option) => <span key={id} className="mt-0.5 mb-1 block"><OptionPicture chatId={chatId} place={place} question={question} options={pictured} option={option} /></span>)}
            <span className={cn(picked && "font-medium")}><span className="text-quiet">{index + 1}.</span> {label}</span>
            {recommended && <span className="ms-2 text-caption text-quiet">Recommended</span>}
            {description && <span className="block text-caption text-quiet">{description}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
};
