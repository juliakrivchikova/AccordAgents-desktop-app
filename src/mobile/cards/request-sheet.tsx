import { ArrowRightIcon } from "@phosphor-icons/react";
import { useState, type MouseEvent } from "react";
import { cn } from "@/lib/utils";
import { signInReturnAddress } from "../../shared/connectorSignIn";
import { sessionsViewSummaryText, type SessionsViewNames } from "../../shared/sessionsViewText";
import { useNav, usePhone } from "../app/nav";
import { ReadState } from "../app/read-state";
import { useNames } from "../app/use-names";
import type { Draft } from "../data/drafts";
import { IDLE } from "../data/load";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { ProviderMark } from "../kit/marks";
import { Sheet, type Reading } from "../kit/sheet";
import { Empty, StatusLine } from "../kit/status";
import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import { sentence } from "../protocol/failures";
import type { CardAnswer } from "../queue/card-answer";
import { answerLabel, approves, askerOf, cardLabel, requesterOf, type Standing, startingOption, textOf } from "../view/cards";
import { givenBy, picksOf } from "../view/picks";
import { clockOf } from "../view/time";
import { visible } from "../view/visible";
import { NoteButton } from "./picks";
import { RequestBody } from "./request-body";
import { useCardDraft, type ChangeDraft } from "./use-card-draft";
import type { Requests } from "./use-requests";

interface RequestSheetProps {
  id: string;
  chat: Chat;
  memberId?: string;
  requests: Requests;
  reading: Reading;
}

/** One request: what is asked, who asks, and the answers it offers. Closing it answers nothing. */
export const RequestSheet = ({ id, chat, memberId, requests, reading }: RequestSheetProps): JSX.Element => {
  const names = useNames(chat);
  const { draft, change } = useCardDraft(id, chat.id);
  const card = requests.card(id);
  // Its question stands over the answer too: of an answered card the server says less, and of one that is done nothing.
  const [asked, setAsked] = useState(card);
  if (card && card !== asked && (card.status === "pending" || !asked)) setAsked(card);
  const [answersHeight, setAnswersHeight] = useState(0);
  if (!asked) return <ClosedSheet title="Request" chat={chat} requests={requests} answer={answerIn(requests.standing(id))} isReading={!requests.isRead} />;
  const member = requesterOf(asked, chat);
  const text = textOf(asked, chat, names);
  const standing = requests.standing(id);
  const isOpen = standing.kind === "open";
  const give = (given: CardAnswer, { currentTarget }: MouseEvent<HTMLElement>): void => {
    const buttons = [...currentTarget.parentElement!.children] as HTMLElement[];
    setAnswersHeight(buttons.at(-1)!.offsetTop - buttons[0]!.offsetTop);
    requests.give(asked, given);
  };
  return (
    <Sheet title={<span className="whitespace-pre-wrap">{text.heading}</span>} reading={reading} fill={isOpen && asked.plan?.isPlan} start={member && <ProviderMark provider={member.kind} size={18} />}
      footer={isOpen ? <Answers card={asked} draft={draft} names={names} onChange={change} onGive={give} /> : <BackToChat isInChat />}>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5">
        <Asker card={asked} chat={chat} memberId={memberId} names={names} heading={text.heading} />
        {standing.kind === "open" ? (
          <>
            {standing.failure && <StatusLine tone="danger">{standing.failure}</StatusLine>}
            <RequestBody card={asked} text={text} draft={draft} onChange={change} />
          </>
        ) : (
          <>
            <Outcome card={card ?? asked} asked={asked} names={names} standing={standing} />
            <NextRequest id={id} requests={requests} names={names} isReady={standing.kind !== "sent"} room={answersHeight} />
          </>
        )}
      </div>
    </Sheet>
  );
};

const answerIn = (standing: Standing): string | undefined => "answer" in standing ? standing.answer : undefined;

interface AskerProps {
  card: Card;
  chat: Chat;
  /** The member in whose session this stands: it need not be named there. */
  memberId?: string;
  names: SessionsViewNames | undefined;
  heading: string;
}

/** Who asks and where it runs. A task's name leads to its session; a handle is not said twice. */
const Asker = ({ card, chat, memberId, names, heading }: AskerProps): JSX.Element | null => {
  const nav = useNav();
  const member = requesterOf(card, chat);
  const asker = askerOf(card, chat, names);
  const session = names && member;
  const shown = asker && (session ? session.id !== memberId : !heading.includes(asker)) ? asker : undefined;
  if (!shown && !card.machineName) return null;
  return (
    <p className="text-note text-ui-text-2">
      {shown && session
        ? <button type="button" className="relative text-start font-medium text-ui-link active:opacity-60 after:absolute after:-inset-x-2 after:-inset-y-3" onClick={() => nav.go({ kind: "session", chatId: chat.id, memberId: session.id })}>{shown}</button>
        : shown}
      {shown && card.machineName && ", "}
      {card.machineName && `on ${card.machineName}`}
    </p>
  );
};

interface AnswersProps {
  card: Card;
  draft: Draft | undefined;
  names: SessionsViewNames | undefined;
  onChange: ChangeDraft;
  onGive: (given: CardAnswer, event: MouseEvent<HTMLElement>) => void;
}

/** The answers in the words and the order the request gives them. The one its provider starts with is filled. */
const Answers = ({ card, draft, names, onChange, onGive }: AnswersProps): JSX.Element => {
  const nav = useNav();
  const cancel = card.allowsCancel && <Button className="text-answer" onClick={(event) => onGive({ cancel: true }, event)}>Cancel</Button>;
  if (card.kind === "choice" || card.questions) {
    const given = givenBy(card, picksOf(card, draft));
    return (
      <>
        {cancel}
        {card.kind === "choice" && <NoteButton card={card} draft={draft} onChange={onChange} />}
        <Button variant="primary" className="text-answer" disabled={!given} onClick={(event) => given && onGive(given, event)}>Submit</Button>
      </>
    );
  }
  const starting = startingOption(card);
  const landed = card.signInReturnTo === undefined ? undefined : signInReturnAddress(card.signInUrl, draft?.signInUrl);
  const isWaitingForAddress = (option: string): boolean => option === "allow" && card.signInReturnTo !== undefined && !landed;
  const choose = (option: string, event: MouseEvent<HTMLElement>): void => option === card.plan?.feedbackOptionId
    ? nav.show({ name: "request-words", id: card.id })
    : onGive({ option, ...(draft?.chatScope ? { chatScope: true } : {}), ...(landed ? { signInCallbackUrl: landed } : {}) }, event);
  return (
    <>
      {card.options.map(({ id, label, description }) => (
        <Button key={id} variant={id === starting ? "primary" : "outline"} disabled={isWaitingForAddress(id)} onClick={(event) => choose(id, event)}
          className={cn("text-answer whitespace-pre-wrap", (approves(card, id) || description) && "w-full", description && "flex-col gap-0.5")}>
          {answerLabel(card, label, names)}
          {description && <span className={cn("text-note", id !== starting && "text-ui-text-2")}>{visible(description)}</span>}
        </Button>
      ))}
      {cancel}
      {card.options.length === 0 && !card.allowsCancel && <BackToChat isInChat />}
    </>
  );
};

const GONE = "It was answered elsewhere, or is no longer asked.";

interface OutcomeProps {
  card: Card;
  /** As it asked. */
  asked: Card;
  names: SessionsViewNames | undefined;
  standing: Exclude<Standing, { kind: "open" }>;
}

/** What came of it, in one line: her answer from the tap on, then what the server says. */
const Outcome = ({ card, asked, names, standing }: OutcomeProps): JSX.Element => {
  // An approved change is called so by the card itself: "Removal approved".
  const title = card.title === asked.title ? "" : `${sentence(sessionsViewSummaryText(card.title, names))} `;
  const answer = answerIn(standing);
  const given = answer && `Your answer: ${answerLabel(card, answer, names)}`;
  const words = {
    sent: given,
    waiting: "words" in standing && title + sessionsViewSummaryText(standing.words, names),
    over: [answerLabel(card, card.outcome ?? "Answered", names), clockOf(card.decidedAt ?? "")].filter(Boolean).join(", "),
    gone: given ? `${given}. This request is done.` : GONE
  }[standing.kind];
  return (
    <StatusLine mark={standing.kind === "waiting" ? "busy" : undefined}>
      <span className="whitespace-pre-wrap wrap-anywhere">{words}</span>
      {standing.kind === "sent" && <span className="sr-only">. Your answer is on its way.</span>}
    </StatusLine>
  );
};

interface NextRequestProps {
  /** The one she comes from. */
  id?: string;
  requests: Requests;
  names?: SessionsViewNames;
  /** Her server has the answer: she can go on. Until then its place is kept. */
  isReady: boolean;
  /** Left free under it: where the answers stood, a finger that taps on does not reach the next request. */
  room?: number;
}

/** On to what else waits: in this chat, else in the one with the newest activity, which takes the place of this one. */
const NextRequest = ({ id, requests: { asking, elsewhere }, names, isReady, room }: NextRequestProps): JSX.Element | null => {
  const nav = useNav();
  const here = asking.find((card) => card.id !== id);
  const there = here ? undefined : elsewhere[0];
  const next = here ?? there?.card;
  if (!next) return null;
  const goOn = (): void => {
    if (there) nav.open([{ kind: "chat", chatId: there.chat.id }]);
    else nav.close();
    nav.show({ name: "requests", id: next.id });
  };
  return (
    <div className={isReady ? undefined : "invisible"} style={{ paddingBottom: room }}>
      <Button variant="text" className="w-full min-w-0 justify-start px-0 text-ui-link" onClick={goOn}>
        <span className="min-w-0 truncate">Next: {there ? there.chat.title : cardLabel(next, names)}</span><ArrowRightIcon />
      </Button>
    </div>
  );
};

const BackToChat = ({ isInChat }: { isInChat: boolean }): JSX.Element => <Button className="w-full text-answer" onClick={useNav().close}>{isInChat ? "Back to chat" : "Close"}</Button>;

interface ClosedSheetProps {
  title: string;
  chat: Chat | undefined;
  requests: Requests;
  /** Her own answer to it, from this phone. */
  answer?: string;
  isReading?: boolean;
}

/** A request of which nothing is left to show: done, answered on another device, or taken back. */
export const ClosedSheet = ({ title, chat, requests, answer, isReading = false }: ClosedSheetProps): JSX.Element => {
  const { data } = usePhone();
  const names = useNames(chat);
  const load = useStore(data.opened, (opened) => chat && opened[chat.id]?.newest) ?? IDLE;
  const read = async (): Promise<void> => {
    if (chat) await data.readNewest(chat.id);
  };
  return (
    <Sheet title={title} footer={<BackToChat isInChat={chat !== undefined} />}>
      {isReading ? <ReadState loading="Reading the request" failed="The request could not be read" load={load} onRetry={read} /> : (
        <>
          <Empty title={answer ? "This request is done" : "Nothing to answer here"} note={answer ? `Your answer: ${visible(sessionsViewSummaryText(answer, names))}` : GONE} />
          <NextRequest requests={requests} names={names} isReady />
        </>
      )}
    </Sheet>
  );
};
