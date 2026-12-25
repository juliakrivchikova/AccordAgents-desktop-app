import { ArrowRightIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { signInReturnAddress } from "../../shared/connectorSignIn";
import { sessionsViewSummaryText } from "../../shared/sessionsViewText";
import { useNav, usePhone } from "../app/nav";
import type { Draft } from "../data/drafts";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { ProviderMark } from "../kit/marks";
import { Sheet, type Reading } from "../kit/sheet";
import { Empty, Loading, StatusLine } from "../kit/status";
import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import type { CardAnswer } from "../queue/card-answer";
import { approves, askerOf, cardLabel, requesterOf, type Standing, startingOption, textOf } from "../view/cards";
import { namesIn } from "../view/names";
import { givenBy, picksOf } from "../view/picks";
import { NoteButton } from "./picks";
import { RecordBody } from "./record";
import { RequestBody } from "./request-body";
import type { Requests } from "./use-requests";

interface RequestSheetProps {
  card: Card;
  chat: Chat;
  memberId?: string;
  requests: Requests;
  reading: Reading;
}

/** One request: what is asked, who asks, and the answers it offers. Closing it answers nothing. */
export const RequestSheet = ({ card, chat, memberId, requests, reading }: RequestSheetProps): JSX.Element => {
  const { drafts } = usePhone();
  const draft = useStore(drafts.all)[`card:${card.id}`];
  const onChange = (change: Partial<Draft>): void => drafts.change(`card:${card.id}`, change);
  const member = requesterOf(card, chat);
  const text = textOf(card, chat);
  const standing = requests.standing(card);
  const isOpen = standing.kind === "open";
  return (
    <Sheet title={text.heading} reading={reading} fill={isOpen && card.plan?.isPlan} start={member && <ProviderMark provider={member.kind} size={18} />}
      footer={isOpen
        ? <Answers card={card} draft={draft} onChange={onChange} onGive={(given) => requests.give(card, given)} />
        : <AfterAnswer card={card} chat={chat} requests={requests} isTaken={standing.kind !== "sent" || card.status === "answered"} />}>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5">
        <Asker card={card} chat={chat} memberId={memberId} heading={text.heading} />
        {standing.kind === "open" && standing.failure && <StatusLine tone="danger">{standing.failure}</StatusLine>}
        {isOpen ? <RequestBody card={card} text={text} draft={draft} onChange={onChange} /> : <Outcome card={card} chat={chat} heading={text.heading} standing={standing} />}
      </div>
    </Sheet>
  );
};

/** Who asks and where it runs, as far as the title does not say it. A task's name leads to its session. */
const Asker = ({ card, chat, memberId, heading }: Omit<RequestSheetProps, "requests" | "reading"> & { heading: string }): JSX.Element | null => {
  const nav = useNav();
  const member = requesterOf(card, chat);
  const asker = askerOf(card, chat);
  const isTask = chat.mainSessionParticipantId !== undefined && member !== undefined;
  const shown = asker && !heading.includes(asker) && !(isTask && member.id === memberId) ? asker : undefined;
  if (!shown && !card.machineName) return null;
  return (
    <p className="text-note text-ui-text-2">
      {shown && isTask
        ? <button type="button" className="relative text-start font-medium text-ui-link active:opacity-60 after:absolute after:-inset-x-2 after:-inset-y-3" onClick={() => nav.go({ kind: "session", chatId: chat.id, memberId: member.id })}>{shown}</button>
        : shown}
      {shown && card.machineName && ", "}
      {card.machineName && `on ${card.machineName}`}
    </p>
  );
};

interface AnswersProps {
  card: Card;
  draft: Draft | undefined;
  onChange: (change: Partial<Draft>) => void;
  onGive: (given: CardAnswer) => void;
}

/** The answers in the words and the order the request gives them. The one its provider starts with is filled. */
const Answers = ({ card, draft, onChange, onGive }: AnswersProps): JSX.Element => {
  const nav = useNav();
  if (card.kind === "choice" || card.questions) {
    const given = givenBy(card, picksOf(card, draft));
    return (
      <>
        {card.allowsCancel && <Button className="text-answer" onClick={() => onGive({ cancel: true })}>Cancel</Button>}
        {card.kind === "choice" && <NoteButton card={card} draft={draft} onChange={onChange} />}
        <Button variant="primary" className="text-answer" disabled={!given} onClick={() => given && onGive(given)}>Submit</Button>
      </>
    );
  }
  const starting = startingOption(card);
  const landed = card.signInReturnTo === undefined ? undefined : signInReturnAddress(card.signInUrl, draft?.signInUrl);
  const isWaitingForAddress = (option: string): boolean => option === "allow" && card.signInReturnTo !== undefined && !landed;
  const choose = (option: string): void => option === card.plan?.feedbackOptionId
    ? nav.show({ name: "request-words", id: card.id })
    : onGive({ option, ...(draft?.chatScope ? { chatScope: true } : {}), ...(landed ? { signInCallbackUrl: landed } : {}) });
  return (
    <>
      {card.options.map(({ id, label, description }) => (
        <Button key={id} variant={id === starting ? "primary" : "outline"} disabled={isWaitingForAddress(id)} onClick={() => choose(id)}
          className={cn("text-answer", (approves(card, id) || description) && "w-full", description && "flex-col gap-0.5")}>
          {label}
          {description && <span className={cn("text-note", id !== starting && "text-ui-text-2")}>{description}</span>}
        </Button>
      ))}
      {card.allowsCancel && <Button className="text-answer" onClick={() => onGive({ cancel: true })}>Cancel</Button>}
      {card.options.length === 0 && !card.allowsCancel && <Button className="text-answer" onClick={nav.close}>Back to chat</Button>}
    </>
  );
};

/** What came of it: her answer from the tap on, then what the server says. */
const Outcome = ({ card, chat, heading, standing }: { card: Card; chat: Chat; heading: string; standing: Exclude<Standing, { kind: "open" }> }): JSX.Element => {
  switch (standing.kind) {
    case "sent":
      return <p role="status" className="text-body whitespace-pre-wrap text-ui-text-2 wrap-anywhere">Your answer: {standing.answer}<span className="sr-only">. Your answer is on its way.</span></p>;
    case "waiting":
      return <StatusLine mark="busy">{sessionsViewSummaryText(standing.words, namesIn(chat))}</StatusLine>;
    case "over":
      return <RecordBody card={card} chat={chat} heading={heading} />;
  }
};

interface AfterAnswerProps {
  /** Absent for a request this chat has no more. */
  card?: Card;
  chat?: Chat;
  requests: Requests;
  /** Her server has the answer: she can go on. */
  isTaken: boolean;
}

/** On to what else waits: in this chat, else in the one with the newest activity, which takes the place of this one. */
const AfterAnswer = ({ card, chat, requests: { asking, elsewhere }, isTaken }: AfterAnswerProps): JSX.Element => {
  const nav = useNav();
  const here = asking.find(({ id }) => id !== card?.id);
  const there = here ? undefined : elsewhere[0];
  const goOn = (id: string): void => {
    if (there) nav.open([{ kind: "chat", chatId: there.chat.id }]);
    else nav.close();
    nav.show({ name: "requests", id });
  };
  const next = here ?? there?.card;
  return (
    <>
      {isTaken && next && (
        <Button variant="text" className="w-full min-w-0 text-ui-link" onClick={() => goOn(next.id)}>
          <span className="min-w-0 truncate">Next: {here ? cardLabel(here, chat && namesIn(chat)) : there?.chat.title}</span><ArrowRightIcon />
        </Button>
      )}
      <Button className="w-full text-answer" onClick={nav.close}>{chat ? "Back to chat" : "Close"}</Button>
    </>
  );
};

interface ClosedSheetProps {
  title: string;
  chat: Chat | undefined;
  requests: Requests;
  /** Her own answer to it, from this phone. */
  answer?: string;
  isReading?: boolean;
}

/** A request that is gone: done, answered on another device, or taken back. */
export const ClosedSheet = ({ title, chat, requests, answer, isReading = false }: ClosedSheetProps): JSX.Element => (
  <Sheet title={title} footer={<AfterAnswer chat={chat} requests={requests} isTaken={!isReading} />}>
    {isReading ? <Loading label="Reading the request" />
      : answer ? <Empty title="This request is done" note={`Your answer: ${answer}`} />
        : <Empty title="Nothing to answer here" note="It was answered elsewhere, or is no longer asked." />}
  </Sheet>
);
