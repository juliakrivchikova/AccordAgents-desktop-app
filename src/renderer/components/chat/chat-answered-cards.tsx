import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { ChatAwaitingItem } from "../../../shared/awaitingItems";

const NONE: ReadonlySet<string> = new Set();

const AnsweredCardsContext = createContext<ReadonlySet<string>>(NONE);

/** What the card's line knows it by: its approval, its choice, its alert's message. */
const cardId = (item: ChatAwaitingItem): string => item.kind === "choice" ? item.choice.id : item.kind === "alert" ? item.message.id : item.id;

/** Longer than the line's fade, so that it is told only as the card is answered. */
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
  return <AnsweredCardsContext.Provider value={answered}>{props.children}</AnsweredCardsContext.Provider>;
};

/** The motion of the line a card leaves: only where it was put as its card was answered. */
export function useCardSettleClass(id: string): string {
  const answered = useContext(AnsweredCardsContext);
  const [settles] = useState(() => answered.has(id));
  return settles ? " ui-motion-rise" : "";
}
