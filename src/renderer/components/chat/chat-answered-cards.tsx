import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { ChatAwaitingItem } from "../../../shared/awaitingItems";

const NONE: ReadonlySet<string> = new Set();

interface AnsweredCards {
  ids: ReadonlySet<string>;
  /** The card's line has come into the timeline: put there again, it stands. */
  onArrived: (id: string) => void;
}

const AnsweredCardsContext = createContext<AnsweredCards>({ ids: NONE, onArrived: () => undefined });

/** What the card's line knows it by: its approval, its choice, its alert's message. */
const cardId = (item: ChatAwaitingItem): string => item.kind === "choice" ? item.choice.id : item.kind === "alert" ? item.message.id : item.id;

/** How long a line may take to come after its card was answered. */
const JUST_ANSWERED_MS = 400;

/**
 * Knows the cards just answered above the composer, so that the line each
 * leaves in the timeline settles in there (useCardSettleClass). A line that
 * mounts otherwise (the chat opened, its row scrolled back) stands at once.
 */
export const ChatAnsweredCardsProvider = (props: { items: readonly ChatAwaitingItem[]; children: ReactNode }): JSX.Element => {
  const [state, setState] = useState({ items: props.items, answered: NONE });
  if (state.items !== props.items) {
    const waiting = new Set(props.items.map(cardId));
    const gone = state.items.map(cardId).filter((id) => !waiting.has(id));
    setState({ items: props.items, answered: gone.length > 0 ? new Set([...state.answered, ...gone]) : state.answered });
  }
  const { answered } = state;
  useEffect(() => {
    if (answered.size === 0) return undefined;
    const timer = setTimeout(() => setState((current) => ({ ...current, answered: NONE })), JUST_ANSWERED_MS);
    return () => clearTimeout(timer);
  }, [answered]);
  const onArrived = useCallback((id: string) => setState((current) => current.answered.has(id)
    ? { ...current, answered: new Set([...current.answered].filter((other) => other !== id)) }
    : current), []);
  const cards = useMemo(() => ({ ids: answered, onArrived }), [answered, onArrived]);
  return <AnsweredCardsContext.Provider value={cards}>{props.children}</AnsweredCardsContext.Provider>;
};

/** The motion of the line a card leaves: only where it was put as its card was answered. */
export function useCardSettleClass(id: string): string {
  const { ids, onArrived } = useContext(AnsweredCardsContext);
  const [settles] = useState(() => ids.has(id));
  useLayoutEffect(() => {
    if (settles) onArrived(id);
  }, [settles, onArrived, id]);
  return settles ? " ui-motion-rise" : "";
}
