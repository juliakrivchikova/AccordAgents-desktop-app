import { useEffect, useState } from "react";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { worthAnotherTry, type Failure } from "../protocol/failures";
import type { Offered } from "./lead";

const FRESH_MS = 5 * 60_000;

export interface OfferOnScreen {
  /** What a chat can be started from. */
  offered?: Offered;
  /** Why there is nothing to start from. Undefined while it is read for the first time. */
  refusal?: string;
  isReading: boolean;
  readAgain: () => void;
}

const wordsOf = (failure: Failure): string => {
  if (failure.status === 404) return "Your server does not start chats from the phone yet. It will once AccordAgents on your computer has updated.";
  return worthAnotherTry(failure) ? `${failure.reason} This phone keeps trying.` : failure.reason;
};

/**
 * What her computer offers, read as New chat opens and again when she comes
 * back to it. Once she has begun (`isTouched`), what she began on stays: a
 * later answer changes nothing under her hands.
 */
export const useOffer = (isTouched: boolean): OfferOnScreen => {
  const { catalog } = usePhone();
  const { answer, load } = useStore(catalog.offer);
  const [askedAt, setAskedAt] = useState(Date.now);
  const [held, setHeld] = useState<Offered>();
  // Said until something else is known: a new try does not take the words away.
  const [failure, setFailure] = useState<Failure>();
  if (load.state === "failed" && load.failure !== failure) setFailure(load.failure);
  const said = answer && (answer.unavailable ?? answer.options.unavailable);
  const usable = answer?.unavailable === undefined && !said ? answer : undefined;
  if (isTouched && usable && !held) setHeld(usable);

  useEffect(() => catalog.followOffer(), [catalog, askedAt]);

  const isSettled = usable !== undefined && load.state === "idle";
  useEffect(() => {
    const comeBack = (): void => {
      if (document.visibilityState === "hidden" || held) return;
      if (!isSettled || Date.now() - askedAt > FRESH_MS) setAskedAt(Date.now());
    };
    document.addEventListener("visibilitychange", comeBack);
    window.addEventListener("online", comeBack);
    return () => {
      document.removeEventListener("visibilitychange", comeBack);
      window.removeEventListener("online", comeBack);
    };
  }, [held, isSettled, askedAt]);

  const offered = held ?? usable;
  return {
    offered,
    refusal: offered ? undefined : said ?? (failure && wordsOf(failure)),
    isReading: load.state === "reading",
    readAgain: () => setAskedAt(Date.now())
  };
};
