import { useEffect, useState, type KeyboardEvent } from "react";
import { useStore, type ReadableStore } from "../data/store";
import type { ComposerAnswer } from "../protocol/answers";
import type { Member } from "../protocol/chats";
import { commandsOffered, membersNamed, narrowed, tokenAt, type Suggestion, type Token } from "./suggestions";

/** Between two letters of a word she types. */
const TYPING_MS = 120;

/** What the server offers for "/" and these letters after it, in a message that says this so far. */
export type AskCommands = (query: string, text: string) => Promise<ComposerAnswer>;

type Offered = { state: "asking" } | { state: "unreachable" } | { state: "ready"; suggestions: readonly Suggestion[] };

/** Asked anew at every letter. What an earlier letter brought stays meanwhile, less what these letters leave out. */
const useCommands = (ask: AskCommands | undefined, token: Token | undefined, text: string, connected: boolean): Offered => {
  const query = token?.query;
  // Whom the message is for may stand before the command.
  const before = text.slice(0, token?.start);
  const [answer, setAnswer] = useState<{ query: string; before: string; suggestions?: readonly Suggestion[] }>();
  useEffect(() => {
    if (!ask || query === undefined || !connected) return undefined;
    let isStale = false;
    const keep = (suggestions?: readonly Suggestion[]): void => { if (!isStale) setAnswer({ query, before, suggestions }); };
    const timer = setTimeout(() => {
      ask(query, text).then((offered) => {
        const suggestions = commandsOffered(offered);
        keep(offered.catalogMissing && suggestions.length === 0 ? undefined : suggestions);
      }, () => keep());
    }, TYPING_MS);
    return () => {
      isStale = true;
      clearTimeout(timer);
    };
  }, [ask, query, before, text, connected]);

  const isSameMessage = answer?.before === before;
  if (isSameMessage && answer.suggestions) {
    const suggestions = answer.query === query ? answer.suggestions : narrowed(answer.suggestions, query ?? "");
    if (suggestions.length > 0 || answer.query === query) return { state: "ready", suggestions };
  }
  return !connected || (isSameMessage && answer.query === query && !answer.suggestions) ? { state: "unreachable" } : { state: "asking" };
};

interface SuggestionsOptions {
  text: string;
  /** Without them "@" is a letter like any other. */
  members?: readonly Member[];
  /** Without it "/" is one. */
  commands?: AskCommands;
  connected: ReadableStore<boolean>;
  /** Puts it where the token stands: from `start` to `end`. */
  onPick: (suggestion: Suggestion, start: number, end: number) => void;
}

/** The menu over the field while the caret stands after "@" or "/" and some letters, and the keys it takes. */
export const useSuggestions = ({ text, members, commands, connected, onPick }: SuggestionsOptions) => {
  /** Undefined while she is not in the field, or has marked words in it. */
  const [caret, setCaret] = useState<number>();
  const [active, setActive] = useState({ of: "", index: 0 });
  /** Where the token stands whose menu she has closed. */
  const [closedAt, setClosedAt] = useState<number>();
  const token = caret === undefined ? undefined : tokenAt(text, caret);
  if (!token && closedAt !== undefined) setClosedAt(undefined);

  const slash = token?.sign === "/" && commands ? token : undefined;
  const offered = useCommands(commands, slash, text, useStore(connected));
  const suggestions = slash ? offered.state === "ready" ? offered.suggestions : [] : token?.sign === "@" && members ? membersNamed(members, token.query) : [];
  const notice = slash && offered.state !== "ready" ? offered.state : undefined;
  const isOpen = token !== undefined && token.start !== closedAt && (suggestions.length > 0 || notice !== undefined);

  const of = `${token?.start} ${token?.query}`;
  const index = active.of === of ? Math.min(active.index, suggestions.length - 1) : 0;
  const pick = (suggestion: Suggestion): void => { if (token && caret !== undefined) onPick(suggestion, token.start, caret); };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!isOpen || event.nativeEvent.isComposing) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (event.key === "Escape") setClosedAt(token.start);
    else if (suggestions.length === 0) return;
    else if (step) setActive({ of, index: (index + step + suggestions.length) % suggestions.length });
    else if (event.key === "Enter" || event.key === "Tab") pick(suggestions[index]!);
    else return;
    // The app's own Escape leaves the screen.
    event.preventDefault();
  };
  return { menu: isOpen ? { suggestions, index, notice, onPick: pick } : undefined, onKeyDown, setCaret };
};
