import { useEffect, useState } from "react";
import { usePhone } from "../app/nav";
import type { Offer } from "../data/catalog";
import { onForeground } from "../data/foreground";
import { failureIn } from "../data/load";
import { useStore } from "../data/store";
import { isUnreached, worthAnotherTry } from "../protocol/failures";
import type { Offered } from "./lead";

const FRESH_MS = 5 * 60_000;

interface OfferOnScreen {
  /** What a chat can be started from. */
  offered?: Offered;
  /** Why there is nothing to start from; beside `offered`, why it is one of before. */
  problem?: string;
}

/** What was read last stands while it is read anew, and after a failure that may pass: she can start a chat without a connection. A refusal takes its place. */
export const offerOnScreen = ({ answer, load }: Offer): OfferOnScreen => {
  const failure = failureIn(load);
  if (failure && !worthAnotherTry(failure)) {
    return { problem: failure.status === 404 ? "Your server does not start chats from the phone yet. It will once AccordAgents on your computer has updated." : failure.reason };
  }
  if (answer?.unavailable !== undefined) return { problem: answer.unavailable };
  if (answer?.options.unavailable) return { problem: answer.options.unavailable };
  if (!failure) return { offered: answer };
  const why = isUnreached(failure) ? failure.reason : `Could not reach your server: it answered ${failure.status}.`;
  return { offered: answer, problem: `${why} ${answer ? "This is what your computer offered before." : "This phone keeps trying."}` };
};

/**
 * What her computer offers, read as New chat opens, and again when she comes
 * back to one that has lain long. Once she has begun on it (`isTouched`) it
 * stays the one she began on: nothing changes under her hands.
 */
export const useOffer = (isTouched: boolean): OfferOnScreen & { isReading: boolean; readAgain: () => void } => {
  const { catalog } = usePhone();
  const offer = useStore(catalog.offer);
  const [askedAt, setAskedAt] = useState(() => performance.now());
  useEffect(() => catalog.followOffer(), [catalog, askedAt]);
  const { offered, problem } = offerOnScreen(offer);
  const [begunOn, setBegunOn] = useState<Offered>();
  const isKept = isTouched && offered !== undefined;
  if (isKept !== (begunOn !== undefined)) setBegunOn(isKept ? offered : undefined);
  useEffect(() => isKept ? undefined : onForeground(() => {
    if (document.visibilityState !== "hidden" && performance.now() - askedAt > FRESH_MS) setAskedAt(performance.now());
  }), [isKept, askedAt]);
  return { offered: offered && (begunOn ?? offered), problem, isReading: offer.load.state === "reading", readAgain: () => setAskedAt(performance.now()) };
};
