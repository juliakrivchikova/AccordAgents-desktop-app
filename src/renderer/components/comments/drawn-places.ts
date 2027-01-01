import { useEffect, useRef } from "react";

/** How long a comment is waited for while its file is read and drawn: of an old reply's change, the reply is looked for on her server first. One whose lines are gone is not there by then. */
const WAIT_MS = 30_000;
/** Long enough for an editor that scrolls to it (`reveal`) to have done so. */
const AGAIN_MS = 50;

interface DrawnPlace {
  find: () => Element | null | undefined;
  /** Scrolls to it where only what is in view is drawn; false when it has no place there. */
  reveal?: () => boolean;
}

/** What draws each comment and question on screen, by its id. */
const drawn = new Map<string, DrawnPlace>();
let last = 0;

/** Lets the User be taken to this comment or question. */
export function useDrawnPlace(id: string, place: DrawnPlace): void {
  const latest = useRef(place);
  latest.current = place;
  useEffect(() => {
    const now: DrawnPlace = { find: () => latest.current.find(), reveal: () => latest.current.reveal?.() ?? false };
    drawn.set(id, now);
    return () => { if (drawn.get(id) === now) drawn.delete(id); };
  }, [id]);
}

/** Brings a comment or a question that is drawn into view and marks it for a moment. */
export function showPlace(id: string): boolean {
  const element = drawn.get(id)?.find();
  if (!element?.isConnected) return false;
  element.scrollIntoView({ block: "center" });
  // Again for a second press while the first still shows.
  element.classList.remove("place-flash");
  void element.getBoundingClientRect();
  element.classList.add("place-flash");
  element.addEventListener("animationend", () => element.classList.remove("place-flash"), { once: true });
  return true;
}

/** Shows a comment on a file, as soon as it is drawn. False: nothing on screen has it, and it is waited for while the User's press opens its file. */
export function goToPlace(id: string): boolean {
  const press = last += 1;
  const until = Date.now() + WAIT_MS;
  // Once: she may scroll on from there.
  let isRevealed = false;
  const attempt = (): boolean => {
    if (press !== last) return false;
    if (showPlace(id)) return true;
    isRevealed ||= drawn.get(id)?.reveal?.() ?? false;
    if (Date.now() < until) window.setTimeout(attempt, AGAIN_MS);
    return isRevealed;
  };
  return attempt();
}
