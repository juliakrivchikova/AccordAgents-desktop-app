import { CardsIcon, ChatCircleDotsIcon, CheckIcon, ClipboardTextIcon, ListChecksIcon, TerminalWindowIcon, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { sessionsMentionText, sessionsViewSummaryText } from "../../shared/sessionsViewText";
import type { UsedCardOption, UsedCardQuestion } from "../../shared/usedCards";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Disclosure } from "../kit/disclosure";
import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import { askerOf, cardLabel } from "../view/cards";
import { namesIn } from "../view/names";
import { clockOf, dayAndClockOf } from "../view/time";
import { Quote } from "./quote";
import { PlanText } from "./request-body";

const ICONS: Record<NonNullable<Card["usedIcon"]>, Icon> = { question: ChatCircleDotsIcon, plan: ClipboardTextIcon, terminal: TerminalWindowIcon, card: CardsIcon };

/** A used card in its place: what was asked, by whom, how it ended and when. It opens to the whole of it, to be read only. */
export const CardRecord = ({ card, chat }: { card: Card; chat: Chat }): JSX.Element => {
  const { folds } = usePhone();
  const isOpen = useStore(folds.opened, (opened) => opened[card.id] === true);
  const Mark = card.usedIcon ? ICONS[card.usedIcon] : card.kind === "choice" ? ListChecksIcon : CardsIcon;
  const names = namesIn(chat);
  const asked = card.used?.questions?.[0]?.question ?? cardLabel(card, names);
  return (
    <div className="rounded-ui-8 border border-ui-border">
      <Disclosure still open={isOpen} onToggle={() => folds.toggle(card.id)} className="rounded-ui-8 px-3 py-1" label={
        <>
          <Mark size={16} aria-hidden className="shrink-0" />
          <span className="min-w-0 flex-1">
            <span className={cn("block text-note text-ui-text", isOpen ? "wrap-anywhere" : "truncate")}>{asked}</span>
            <span className="block truncate text-caption text-quiet">
              {[askerOf(card, chat), card.outcome ? sessionsViewSummaryText(card.outcome, names) : "Answered", clockOf(card.decidedAt ?? "")].filter(Boolean).join(", ")}
            </span>
          </span>
        </>
      }>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5 border-t border-ui-border px-3 py-2.5"><RecordBody card={card} chat={chat} heading={asked} /></div>
      </Disclosure>
    </div>
  );
};

/** How it ended, for the line under what was asked: in one word where the picks above say the rest. */
const endingOf = ({ kind, outcome = "Answered", used }: Card): string => {
  const ended = used?.ended ?? (kind === "choice" && outcome !== "Cancelled" && outcome !== "Expired" ? "Answered" : outcome);
  const by = used?.by === "you" ? " by you" : used?.by === "main" && !ended.includes("by the main session") ? " by the main session" : "";
  return ended + by;
};

interface RecordBodyProps {
  card: Card;
  chat: Chat;
  /** What stands above it, not to be said twice. */
  heading: string;
}

export const RecordBody = ({ card, chat, heading }: RecordBodyProps): JSX.Element => {
  const names = namesIn(chat);
  const { used } = card;
  const summary = (card.kind === "choice" ? sessionsMentionText : sessionsViewSummaryText)(used?.summary ?? "", names);
  const at = used?.at ?? card.decidedAt;
  const isAnyAnswered = used?.questions?.some(isAnswered) === true;
  return (
    <>
      {summary && summary !== heading && <p className="text-body whitespace-pre-wrap wrap-anywhere">{summary}</p>}
      {used?.details && used.details.length > 0 && <Quote>{used.details.join("\n")}</Quote>}
      {used?.plan && (
        <>
          {used.plan.text ? <PlanText>{used.plan.text}</PlanText> : <p className="text-note text-ui-text-2">The plan was not kept with this card.</p>}
          {used.plan.cut && <p className="text-note text-ui-warning">The plan is cut here.</p>}
          {used.plan.path && <p className="text-caption text-quiet wrap-anywhere">Plan file: {used.plan.path}</p>}
        </>
      )}
      {used?.questions?.map((question) => (
        <section key={question.id} className="grid gap-1">
          {question.question !== heading && <h3 className="text-label">{question.question}</h3>}
          <PickedOptions options={question.options} />
          {question.ownHidden && <p className="text-note text-ui-text-2">Hidden: a secret answer is not kept.</p>}
          {question.own && <Words label="Your answer" text={question.own} />}
          {question.note && <Words label="Note" text={question.note} />}
          {isAnyAnswered && !isAnswered(question) && <p className="text-note text-ui-text-2">Not answered</p>}
        </section>
      ))}
      {used?.options && <PickedOptions options={used.options} />}
      {used?.words?.map(({ label, text }) => <Words key={label} label={label} text={text} />)}
      <p className="text-caption text-quiet">{[sessionsViewSummaryText(endingOf(card), names), dayAndClockOf(at ?? "")].filter(Boolean).join(", ")}</p>
    </>
  );
};

const isAnswered = ({ options, own, ownHidden }: UsedCardQuestion): boolean => options.some(({ picked }) => picked) || own !== undefined || ownHidden === true;

const Words = ({ label, text }: { label: string; text: string }): JSX.Element => (
  <p className="text-note whitespace-pre-wrap wrap-anywhere"><span className="text-quiet">{label}: </span>{text}</p>
);

const PickedOptions = ({ options }: { options: readonly UsedCardOption[] }): JSX.Element | null => options.length === 0 ? null : (
  <ul className="grid gap-1">
    {options.map(({ id, label, description, picked, recommended }) => (
      <li key={id} className={cn("flex gap-2 text-note", !picked && "text-ui-text-2")}>
        <span className="mt-0.5 w-4 shrink-0">{picked && <CheckIcon size={16} weight="bold" role="img" aria-label="Picked" className="text-ui-link" />}</span>
        <span className="min-w-0">
          <span className={cn(picked && "font-medium")}>{label}</span>
          {recommended && <span className="ms-2 text-caption text-quiet">Recommended</span>}
          {description && <span className="block text-caption text-quiet">{description}</span>}
        </span>
      </li>
    ))}
  </ul>
);
