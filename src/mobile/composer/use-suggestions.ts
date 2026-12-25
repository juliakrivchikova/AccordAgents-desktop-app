import { useEffect, useState, type KeyboardEvent, type RefObject } from "react";
import { useStore, type ReadableStore } from "../data/store";
import type { ComposerAnswer } from "../protocol/answers";
import type { Member } from "../protocol/chats";
import { commandsOffered, membersNamed, offeredNow, tokenAt, type Asked, type Offered, type Suggestion, type Token } from "./suggestions";

/** Between two letters of a word she types. */
const TYPING_MS = 120;

/** What "/" offers, which depends on whom the message is for. */
export interface Commands {
  /** Whom a message with these words goes to, said so that the server understands it. */
  audienceOf: (text: string) => string;
  /** For these letters after "/". The same function for as long as it asks the same server about the same chat. */
  ask: (query: string, audience: string) => Promise<ComposerAnswer>;
}

/** Asked anew at every letter and for every other member. */
const useCommands = (commands: Commands | undefined, token: Token | undefined, text: string, connected: boolean): Offered | undefined => {
  const ask = commands?.ask;
  const query = token?.query;
  const audience = token && commands?.audienceOf(text.slice(0, token.start) + text.slice(token.start + 1 + token.query.length));
  const [answer, setAnswer] = useState<Asked & { suggestions?: readonly Suggestion[] }>();
  useEffect(() => {
    if (!ask || query === undefined || audience === undefined || !connected) return undefined;
    let isStale = false;
    const keep = (suggestions?: readonly Suggestion[]): void => { if (!isStale) setAnswer({ query, audience, suggestions }); };
    const timer = setTimeout(() => {
      ask(query, audience).then((offered) => {
        const suggestions = commandsOffered(offered);
        keep(offered.catalogMissing && suggestions.length === 0 ? undefined : suggestions);
      }, () => keep());
    }, TYPING_MS);
    return () => {
      isStale = true;
      clearTimeout(timer);
    };
  }, [ask, query, audience, connected]);

  return query === undefined || audience === undefined ? undefined : offeredNow({ query, audience }, answer, connected);
};

/** Where she writes: undefined while she is not in the field, or has marked words in it. */
const useCaret = (field: RefObject<HTMLTextAreaElement>) => {
  const [caret, setCaret] = useState<number>();
  useEffect(() => {
    const follow = (): void => {
      if (!field.current || document.activeElement !== field.current) return;
      const { selectionStart, selectionEnd } = field.current;
      setCaret(selectionStart === selectionEnd ? selectionStart : undefined);
    };
    // React's onSelect misses a caret that neither a key nor a tap has moved: the space bar of an iPhone does.
    document.addEventListener("selectionchange", follow);
    return () => document.removeEventListener("selectionchange", follow);
  }, [field]);
  return [caret, setCaret] as const;
};

interface SuggestionsOptions {
  field: RefObject<HTMLTextAreaElement>;
  text: string;
  /** Without them "@" is a letter like any other. */
  members?: readonly Member[];
  /** Without them "/" is one. */
  commands?: Commands;
  connected: ReadableStore<boolean>;
  /** Puts it where the token stands: from `start` to `end`. */
  onPick: (suggestion: Suggestion, start: number, end: number) => void;
}

/** The menu over the field while the caret stands after "@" or "/" and some letters, and the keys it takes. */
export const useSuggestions = ({ field, text, members, commands, connected, onPick }: SuggestionsOptions) => {
  const [caret, setCaret] = useCaret(field);
  /** What her keys did to the menu of the token that starts here. */
  const [keyed, setKeyed] = useState<{ start: number; query: string; index: number; isClosed: boolean }>();
  const token = caret === undefined ? undefined : tokenAt(text, caret);
  // The next one begins afresh, also in the same place.
  if (keyed && keyed.start !== token?.start) setKeyed(undefined);

  const offered = useCommands(commands, token?.sign === "/" ? token : undefined, text, useStore(connected));
  const suggestions = offered?.state === "ready" ? offered.suggestions : token?.sign === "@" && members ? membersNamed(members, token.query) : [];
  const notice = offered && offered.state !== "ready" ? offered.state : undefined;
  const isOpen = token !== undefined && !keyed?.isClosed && (suggestions.length > 0 || notice !== undefined);

  const index = keyed && keyed.query === token?.query ? Math.min(keyed.index, suggestions.length - 1) : 0;
  const pick = (suggestion: Suggestion): void => { if (token && caret !== undefined) onPick(suggestion, token.start, caret); };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!isOpen || event.nativeEvent.isComposing) return;
    const { start, query } = token;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (event.key === "Escape") setKeyed({ start, query, index, isClosed: true });
    else if (suggestions.length === 0) return;
    else if (step) setKeyed({ start, query, index: (index + step + suggestions.length) % suggestions.length, isClosed: false });
    else if (event.key === "Enter" || event.key === "Tab") pick(suggestions[index]!);
    else return;
    // The app's own Escape leaves the screen.
    event.preventDefault();
  };
  return { menu: isOpen ? { query: token.query, suggestions, index, notice, onPick: pick } : undefined, onKeyDown, setCaret };
};
