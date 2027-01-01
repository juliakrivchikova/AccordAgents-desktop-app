import { FileTextIcon } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import { machineStartTitle } from "../../shared/machineStartTexts";
import { sessionsViewSummaryText, type SessionsViewNames } from "../../shared/sessionsViewText";
import { useNav, usePhone } from "../app/nav";
import { Layer } from "../app/layer";
import { later } from "../app/later";
import { NOTIFIED, type OpenLayer } from "../app/places";
import { MACHINE_START, type MachineStart } from "../data/machine-starts";
import { useStore } from "../data/store";
import { Button } from "../kit/button";
import { ProviderMark, SignalMark } from "../kit/marks";
import { Row, Rows } from "../kit/row";
import { Sheet, type Reading } from "../kit/sheet";
import { Loading } from "../kit/status";
import type { Card } from "../protocol/cards";
import type { Chat } from "../protocol/chats";
import { sentence } from "../protocol/failures";
import { answerLabel, askedLabel, askerOf, cardLabel, requesterOf, waitsOf, waitsSince, type Asked, type Standing } from "../view/cards";
import { MachineSheet } from "./machine-sheet";
import { openAsked, TO_SIGN } from "./open-asked";
import { ClosedSheet, RequestSheet } from "./request-sheet";
import { useNames } from "../app/use-names";
import { useRequests, type Requests } from "./use-requests";
import { ownWordsOf, WordsSheet } from "./words-sheet";

const Sign = later(<Sheet title="Sign a paper"><Loading label="Loading" /></Sheet>, async () => (await import("../documents/papers")).SignSheet);

interface WaitingRequestsProps {
  /** None on New chat: only the machines that ask to be started. */
  chat?: Chat;
  /** The member whose session this is: its requests need not say so. */
  memberId?: string;
}

interface Item {
  id: string;
  label: string;
  start?: JSX.Element;
  note?: string;
  /** It holds a task: the line above the composer says who asked and how long it waits. */
  isHolding?: boolean;
  /** What waits; none for a machine, and for what she answered. */
  asked?: Asked;
}

const cardItem = (card: Card, chat: Chat, names: SessionsViewNames | undefined, now: number): Item => {
  const member = requesterOf(card, chat);
  const waits = waitsOf(card, now);
  return {
    id: card.id, label: cardLabel(card, names), note: [askerOf(card, chat, names), waits].filter(Boolean).join(" · ") || undefined, isHolding: waits !== undefined,
    start: member && <ProviderMark provider={member.kind} size={18} />
  };
};

const askedItem = (asked: Asked, chat: Chat, names: SessionsViewNames | undefined, now: number): Item => {
  const { paper, card, sign } = asked;
  if (sign) return { id: sign.id, label: askedLabel(asked, names), note: waitsSince(sign.at, now), isHolding: true, asked, start: <FileTextIcon size={18} aria-hidden className="text-ui-warning" /> };
  if (!paper) return { ...cardItem(card, chat, names, now), asked };
  return { id: card.id, label: paper.name, note: waitsOf(card, now), isHolding: true, asked, start: <FileTextIcon size={18} aria-hidden className="text-ui-warning" /> };
};

/** Under what it is about: how much a paper asks, who asked, how long it waits. */
const ItemNote = ({ item: { asked, note } }: { item: Item }): JSX.Element => <>{asked?.paper && <span className="text-ui-warning">{asked.paper.asks}</span>}{asked?.paper && note && " · "}{note}</>;

const machineItem = ({ requestId, machineName }: MachineStart): Item => ({ id: MACHINE_START + requestId, label: machineStartTitle(machineName), note: "Remote VM" });

/** What came of an answer that nobody has applied yet. */
const settlingWords = (card: Card, standing: Standing, names: SessionsViewNames | undefined): string => {
  if (standing.kind === "waiting") return sessionsViewSummaryText(standing.words, names);
  return standing.kind === "sent" ? `Your answer: ${answerLabel(card, standing.answer, names)}` : "";
};

/** What waits for her: one line above the composer, and the sheet it opens. Nothing while nothing waits. */
export const WaitingRequests = ({ chat, memberId }: WaitingRequestsProps): JSX.Element => {
  const nav = useNav();
  const names = useNames(chat);
  const requests = useRequests(chat);
  const { asking, settling, asksToStart, standing, now } = requests;
  const items = [...(chat ? asking.map((asked) => askedItem(asked, chat, names, now)) : []), ...asksToStart.map(machineItem)];
  const answered = chat ? settling.map((card) => ({ ...cardItem(card, chat, names, now), note: settlingWords(card, standing(card.id), names) })) : [];
  const [first] = items;
  const last = settling.at(-1);
  // Where each request was read, for as long as its chat is on the screen.
  const readings = useRef<Record<string, Reading>>({});
  const review = (id?: string): void => nav.show({ name: "requests", id });
  const open = ({ id, asked }: Item): void => asked ? openAsked(nav, asked) : review(id);

  const draw = ({ name, id }: OpenLayer): JSX.Element => {
    if (!id) return <IndexSheet items={items} answered={answered} chat={chat} requests={requests} onOpen={open} />;
    if (id.startsWith(MACHINE_START)) {
      return <MachineRequest key={id} id={id.slice(MACHINE_START.length)} removes={name === "machine-remove"} chat={chat} requests={requests} onOpen={review} />;
    }
    if (chat && id.startsWith(NOTIFIED)) return <NotifiedRequest key={id} id={id.slice(NOTIFIED.length)} chat={chat} requests={requests} draw={(found) => draw({ name, id: found })} />;
    if (chat && id.startsWith(TO_SIGN)) return <Sign.Screen key={id} id={id.slice(TO_SIGN.length)} chat={chat} requests={requests} />;
    const card = requests.card(id);
    // Forward of the browser leads to words for a request that is answered too.
    const words = name === "request-words" && standing(id).kind === "open" && card && ownWordsOf(card);
    if (words) return <WordsSheet card={card} words={words} give={requests.give} />;
    return chat
      ? <RequestSheet key={id} id={id} chat={chat} memberId={memberId} requests={requests} reading={readings.current[id] ??= { current: [] }} />
      : <ClosedSheet title="Request" chat={chat} requests={requests} />;
  };
  return (
    <>
      {(first || last) && (
        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)] gap-1 px-4 py-1">
          {first && (
            <div className="flex divide-x divide-ui-border rounded-ui-8 border border-ui-border bg-ui-panel">
              <Button variant="text" className="min-w-0 flex-1 justify-start gap-2 px-3 py-2 text-note text-ui-text" onClick={() => open(first)}>
                <SignalMark signal="waiting" />
                <span className="min-w-0 flex-1 text-start">
                  <span className="line-clamp-2">{first.label}</span>
                  {first.isHolding && <span className="block truncate text-caption text-quiet"><ItemNote item={first} /></span>}
                </span>
                <span className="font-medium text-ui-link">{first.asked?.paper ? "Open" : "Review"}</span>
              </Button>
              {items.length > 1 && (
                <Button variant="text" className="min-w-11 px-2 text-label" aria-label={`All ${items.length} requests`} onClick={() => review()}>+{items.length - 1}</Button>
              )}
            </div>
          )}
          {last && <SettlingLine label={cardLabel(last, names)} standing={standing(last.id)} words={answered.at(-1)!.note} more={answered.length - 1} onOpen={() => review(answered.length > 1 ? undefined : last.id)} />}
        </div>
      )}
      <Layer name="requests">{(layer, over) => draw(over ?? layer)}</Layer>
    </>
  );
};

interface SettlingLineProps {
  label: string;
  standing: Standing;
  words: string;
  more: number;
  onOpen: () => void;
}

/** What she has answered and nobody has applied yet: quiet, and gone with the keyboard up. */
const SettlingLine = ({ label, standing, words, more, onOpen }: SettlingLineProps): JSX.Element => (
  <Button variant="text" className="min-w-0 justify-start gap-2 px-3 py-0 text-note text-quiet short:hidden" onClick={onOpen}>
    <span className="min-w-0 truncate" aria-live="polite">
      {standing.kind === "sent" ? <>{words}<span className="sr-only">. Your answer is on its way.</span></> : `${sentence(label)} ${words}`}
    </span>
    {more > 0 && <span className="shrink-0">and {more} more</span>}
  </Button>
);

interface IndexSheetProps {
  items: readonly Item[];
  /** Answered by her and not applied yet: only to be read. */
  answered?: readonly Item[];
  chat: Chat | undefined;
  requests: Requests;
  onOpen: (item: Item) => void;
}

/** Everything that waits, to be taken in any order. */
const IndexSheet = ({ items, answered = [], chat, requests, onOpen }: IndexSheetProps): JSX.Element => {
  if (items.length + answered.length === 0) return <ClosedSheet title="Requests" chat={chat} requests={requests} />;
  const rowsOf = (label: string, rows: readonly Item[]): JSX.Element | false => rows.length > 0 && (
    <Rows label={label}>
      {rows.map((item) => <Row key={item.id} title={<span className="line-clamp-2">{item.label}</span>} note={(item.asked?.paper || item.note) && <ItemNote item={item} />} start={item.start} onClick={() => onOpen(item)} />)}
    </Rows>
  );
  return (
    <Sheet title={items.length === 0 ? "Answered" : items.length === 1 ? "1 request" : `${items.length} requests`}>
      {rowsOf("Requests", items)}
      {items.length > 0 && answered.length > 0 && <h3 className="pt-4 pb-1.5 text-label text-ui-text-2">Answered</h3>}
      {rowsOf("Answered", answered)}
    </Sheet>
  );
};

interface NotifiedRequestProps {
  /** Empty: a permission, and the notification does not say which. */
  id: string;
  chat: Chat;
  requests: Requests;
  /** Without an id: everything that waits. */
  draw: (id?: string) => JSX.Element;
}

/** What a notification said waits here, once the phone has heard of it: the one it names, else the only one, which it then stays. */
const NotifiedRequest = ({ id, chat, requests, draw }: NotifiedRequestProps): JSX.Element => {
  const { data } = usePhone();
  const isHeard = useStore(data.opened, (opened) => opened[chat.id]?.newest.state === "idle");
  const [held, hold] = useState<string>();
  const { asking } = requests;
  // A paper that asks has no sheet: it stands as a row among what waits.
  const only = isHeard && asking.length === 1 && !asking[0]!.paper ? asking[0]! : undefined;
  const found = id ? requests.card(id)?.id : only && (only.sign ? TO_SIGN : "") + only.id;
  if (!held && found) hold(found);
  if (!held && !found && !isHeard && (id || asking.length === 0)) return <ClosedSheet title="Request" chat={chat} requests={requests} isReading />;
  return draw(held ?? found ?? (id || undefined));
};

interface MachineRequestProps {
  /** Empty: whichever asks. A notification does not say which. */
  id: string;
  removes: boolean;
  chat: Chat | undefined;
  requests: Requests;
  onOpen: (id: string) => void;
}

/** One machine that asks to be started: the one it opened with, also when the server names it no more or others ask too. */
const MachineRequest = ({ id, removes, chat, requests, onOpen }: MachineRequestProps): JSX.Element => {
  const { starts, asksToStart } = requests;
  const [held, hold] = useState<MachineStart>();
  const wanted = id || held?.requestId || (asksToStart.length === 1 ? asksToStart[0]!.requestId : undefined);
  const start = starts?.find(({ requestId }) => requestId === wanted);
  if (start && start !== held) hold(start);
  // Named no more after her answer, it is done, whatever becomes of the call that brought it.
  const shown = start ?? (held?.answer && "act" in held.answer ? { ...held, answer: { ...held.answer, state: "taken" as const } } : undefined);
  if (shown) return <MachineSheet start={shown} removes={removes} inChat={chat !== undefined} />;
  if (!wanted && asksToStart.length > 1) return <IndexSheet items={asksToStart.map(machineItem)} chat={chat} requests={requests} onOpen={({ id: start }) => onOpen(start)} />;
  return <ClosedSheet title="Machine start" chat={chat} requests={requests} isReading={!starts} />;
};
