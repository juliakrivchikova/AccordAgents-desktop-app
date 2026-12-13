import { createContext, useContext, useMemo, useRef, type ReactNode } from "react";

import { chatReplyCardPlacement, isReplyCardEvent, replyCardApprovalId, withReplyCardEvents } from "../../../shared/replyCards";
import type { ChatAgentActivityEvent, ChatAppToolApproval, ChatMessage } from "../../../shared/types";
import { ChatAppToolApprovalList } from "./chat-app-tool-approvals";
import type { ChatMessageItemProps } from "./chat-message-item-props";

/*
 * The answered cards a reply's turn asked, drawn inside the reply where they
 * were asked (shared/replyCards.ts): its steps carry a step for each, and
 * wherever the reply's steps are drawn, that step is the card.
 */

type ReplyCardsValue = Pick<ChatMessageItemProps, "participants" | "savedParticipants" | "cliProviderHosts" | "roles" | "submittingApprovalIds" | "onRespondToAppToolApproval"> & {
  cards: readonly ChatAppToolApproval[];
};

const ChatReplyCardsContext = createContext<ReplyCardsValue | undefined>(undefined);

/** Gives the reply's steps its cards to draw. */
export function ChatReplyCardsProvider(props: { item: ChatMessageItemProps; children: ReactNode }): JSX.Element {
  const { item } = props;
  if (!item.replyCards?.length) return <>{props.children}</>;
  const value: ReplyCardsValue = {
    cards: item.replyCards,
    participants: item.participants,
    savedParticipants: item.savedParticipants,
    cliProviderHosts: item.cliProviderHosts,
    roles: item.roles,
    submittingApprovalIds: item.submittingApprovalIds,
    onRespondToAppToolApproval: item.onRespondToAppToolApproval
  };
  return <ChatReplyCardsContext.Provider value={value}>{props.children}</ChatReplyCardsContext.Provider>;
}

/** A card's step: the card, answered, as the timeline drew it before. */
export function ChatReplyCard(props: { event: ChatAgentActivityEvent }): JSX.Element | null {
  const value = useContext(ChatReplyCardsContext);
  const id = replyCardApprovalId(props.event);
  const card = id ? value?.cards.find((item) => item.id === id) : undefined;
  if (!value || !card) return null;
  return (
    <div className="chat-reply-card" data-testid="chat-reply-card">
      <ChatAppToolApprovalList
        approvals={[card]}
        participants={value.participants ?? []}
        savedParticipants={value.savedParticipants ?? []}
        cliProviderHosts={value.cliProviderHosts}
        roles={value.roles ?? []}
        submittingIds={value.submittingApprovalIds ?? NO_IDS}
        onRespond={value.onRespondToAppToolApproval ?? noRespond}
      />
    </div>
  );
}

const NO_IDS: ReadonlySet<string> = new Set();
const noRespond = async (): Promise<void> => undefined;

/** Each of a reply's cards on its own, in the order asked (a finished
 *  reply's classic view, above its final text, which came after them). */
export function ChatReplyCardList(props: { events: readonly ChatAgentActivityEvent[] }): JSX.Element | null {
  const cards = props.events.filter(isReplyCardEvent);
  if (cards.length === 0) return null;
  return <>{cards.map((event) => <ChatReplyCard event={event} key={event.id} />)}</>;
}

// One placed list per list of steps and its cards: what draws it compares
// it between renders and sees no change while there is none.
const placedCache = new WeakMap<readonly ChatAppToolApproval[], WeakMap<readonly ChatAgentActivityEvent[], ChatAgentActivityEvent[]>>();

/** A reply's steps with its cards among them (withReplyCardEvents), the
 *  same list while neither changed. */
export function placedReplyCardEvents(
  events: readonly ChatAgentActivityEvent[],
  cards: readonly ChatAppToolApproval[] | undefined
): ChatAgentActivityEvent[] {
  if (!cards?.length) return events as ChatAgentActivityEvent[];
  let byEvents = placedCache.get(cards);
  if (!byEvents) placedCache.set(cards, byEvents = new WeakMap());
  const cached = byEvents.get(events);
  if (cached) return cached;
  const placed = withReplyCardEvents(events, cards);
  byEvents.set(events, placed);
  return placed;
}

/**
 * The timeline's answered cards: those its replies hold, by reply (each
 * reply's list the same object while its cards are the same, so a reply is
 * not drawn again when another's card changes), and the rest, still rows of
 * their own.
 */
export function useReplyCardPlacement(
  messages: readonly ChatMessage[],
  approvals: readonly ChatAppToolApproval[],
  keepsCardsUnder?: ReadonlyMap<string, unknown>
): { byMessageId: ReadonlyMap<string, readonly ChatAppToolApproval[]>; unplaced: readonly ChatAppToolApproval[] } {
  const previous = useRef<Map<string, { signature: string; cards: ChatAppToolApproval[] }>>(new Map());
  return useMemo(() => {
    const { byMessageId, unplaced } = chatReplyCardPlacement(messages, approvals, keepsCardsUnder);
    const kept = new Map<string, { signature: string; cards: ChatAppToolApproval[] }>();
    const stable = new Map<string, readonly ChatAppToolApproval[]>();
    for (const [messageId, cards] of byMessageId) {
      const signature = JSON.stringify(cards);
      const before = previous.current.get(messageId);
      const entry = before?.signature === signature ? before : { signature, cards };
      kept.set(messageId, entry);
      stable.set(messageId, entry.cards);
    }
    previous.current = kept;
    return { byMessageId: stable, unplaced: unplaced.length === approvals.length ? approvals : unplaced };
  }, [approvals, keepsCardsUnder, messages]);
}
