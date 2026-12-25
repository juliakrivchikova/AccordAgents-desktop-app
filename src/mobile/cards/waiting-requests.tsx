import { useRef } from "react";
import { machineStartTitle } from "../../shared/machineStartTexts";
import { sessionsViewSummaryText, type SessionsViewNames } from "../../shared/sessionsViewText";
import { useNav } from "../app/nav";
import { Layer } from "../app/layer";
import type { OpenLayer } from "../app/places";
import { Button } from "../kit/button";
import { ProviderMark, SignalMark } from "../kit/marks";
import { Row, Rows } from "../kit/row";
import { Sheet, type Reading } from "../kit/sheet";
import { MACHINE_START } from "../data/machine-starts";
import type { Chat } from "../protocol/chats";
import { askerOf, cardLabel, requesterOf } from "../view/cards";
import { namesIn } from "../view/names";
import { MachineSheet } from "./machine-sheet";
import { PlanWordsSheet } from "./plan-words-sheet";
import { ClosedSheet, RequestSheet } from "./request-sheet";
import { useRequests, type Requests } from "./use-requests";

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
}

const itemsOf = ({ asking, asksToStart }: Requests, chat: Chat | undefined): Item[] => [
  ...(chat ? asking : []).map((card) => {
    const member = requesterOf(card, chat!);
    return { id: card.id, label: cardLabel(card, namesIn(chat!)), note: askerOf(card, chat!), start: member && <ProviderMark provider={member.kind} size={18} /> };
  }),
  ...asksToStart.map((start) => ({ id: MACHINE_START + start.requestId, label: machineStartTitle(start.machineName), note: "Remote VM" }))
];

/** What waits for her: one line above the composer, and the sheet it opens. Nothing while nothing waits. */
export const WaitingRequests = ({ chat, memberId }: WaitingRequestsProps): JSX.Element => {
  const nav = useNav();
  const requests = useRequests(chat);
  const items = itemsOf(requests, chat);
  const [first] = items;
  const settling = requests.settling.at(-1);
  // Where each request was read, for as long as its chat is on the screen.
  const readings = useRef<Record<string, Reading>>({});
  const review = (id?: string) => (): void => nav.show({ name: "requests", id });

  const draw = ({ name, id }: OpenLayer): JSX.Element => {
    if (!id) return <IndexSheet items={items} chat={chat} requests={requests} onOpen={(item) => review(item)()} />;
    if (id.startsWith(MACHINE_START)) {
      const start = requests.starts.find(({ requestId }) => (MACHINE_START + requestId).startsWith(id));
      return start ? <MachineSheet key={start.requestId} start={start} inChat={chat !== undefined} /> : <ClosedSheet title="Machine start" chat={chat} requests={requests} />;
    }
    const card = requests.cards?.find((one) => one.id === id);
    if (!card || !chat) return <ClosedSheet title="Request" chat={chat} requests={requests} answer={requests.answered(id)} isReading={chat !== undefined && !requests.cards} />;
    if (name === "request-words" && card.plan) return <PlanWordsSheet card={card} give={requests.give} />;
    return <RequestSheet key={id} card={card} chat={chat} memberId={memberId} requests={requests} reading={readings.current[id] ??= { current: [] }} />;
  };
  return (
    <>
      {(first || settling) && (
        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)] gap-1 px-4 py-1">
          {first && (
            <div className="flex divide-x divide-ui-border rounded-ui-8 border border-ui-border bg-ui-panel">
              <Button variant="text" className="min-w-0 flex-1 justify-start gap-2 px-3 py-2 text-note text-ui-text" onClick={review(first.id)}>
                <SignalMark signal="waiting" />
                <span className="min-w-0 flex-1 truncate text-start">{first.label}</span>
                <span className="font-medium text-ui-link">Review</span>
              </Button>
              {items.length > 1 && (
                <Button variant="text" className="min-w-11 px-2 text-label" aria-label={`All ${items.length} requests`} onClick={review()}>+{items.length - 1}</Button>
              )}
            </div>
          )}
          {settling && <SettlingLine requests={requests} names={chat && namesIn(chat)} onOpen={review(settling.id)} />}
        </div>
      )}
      <Layer name="requests">{(layer, over) => draw(over ?? layer)}</Layer>
    </>
  );
};

/** What she has answered and nobody has applied yet: quiet, and gone with the keyboard up. */
const SettlingLine = ({ requests: { settling, standing }, names, onOpen }: { requests: Requests; names: SessionsViewNames | undefined; onOpen: () => void }): JSX.Element | null => {
  const last = settling.at(-1);
  const stands = last && standing(last);
  if (stands?.kind !== "sent" && stands?.kind !== "waiting") return null;
  const label = cardLabel(last!, names);
  return (
    <Button variant="text" className="min-w-0 justify-start gap-2 px-3 py-0 text-note text-quiet short:hidden" onClick={onOpen}>
      <span className="min-w-0 truncate" aria-live="polite">
        {stands.kind === "sent" ? <>Your answer: {stands.answer}<span className="sr-only">. Your answer is on its way.</span></> : `${label}${/[.?!…]$/.test(label) ? "" : "."} ${sessionsViewSummaryText(stands.words, names)}`}
      </span>
      {settling.length > 1 && <span className="shrink-0">and {settling.length - 1} more</span>}
    </Button>
  );
};

interface IndexSheetProps {
  items: readonly Item[];
  chat: Chat | undefined;
  requests: Requests;
  onOpen: (id: string) => void;
}

/** Everything that waits, to be taken in any order. */
const IndexSheet = ({ items, chat, requests, onOpen }: IndexSheetProps): JSX.Element => {
  if (items.length === 0) return <ClosedSheet title="Requests" chat={chat} requests={requests} />;
  return (
    <Sheet title={items.length === 1 ? "1 request" : `${items.length} requests`}>
      <Rows label="Requests">
        {items.map(({ id, label, note, start }) => <Row key={id} title={<span className="line-clamp-2">{label}</span>} note={note} start={start} onClick={() => onOpen(id)} />)}
      </Rows>
    </Sheet>
  );
};
