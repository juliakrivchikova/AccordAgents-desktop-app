import { failureOf, worthAnotherTry } from "../protocol/failures";
import { list, moment, name, shape } from "../protocol/read";
import type { Server } from "../protocol/server";
import { readEvent, type TimelineEvent } from "../protocol/timeline";
import { isRunning, type ChatPage } from "./page";
import { createStore, keepSame, type ReadableStore } from "./store";

const POLL_MS = 1_500;

/** The answers being written in the open chat, as last heard. */
export interface LiveAnswers {
  conversationId: string;
  events: readonly TimelineEvent[];
  askedAt: string;
}

export const readLive = shape<LiveAnswers>({ conversationId: name, events: list(readEvent), askedAt: moment }, {});

export interface Live {
  answers: ReadableStore<LiveAnswers | undefined>;
  /** Asks while the open chat has an answer in progress and the app is in front. Returns how to stop. */
  start(): () => void;
}

/** `kept`: what was heard before the app was closed. */
export const createLive = (deps: { server: Pick<Server, "progress">; kept?: LiveAnswers; openPage(): ChatPage | undefined; isVisible(): boolean }): Live => {
  const answers = createStore<LiveAnswers | undefined>(deps.kept);
  let asking = false;
  /** The server would not answer about this one: it is asked again once the chat was read anew. */
  let refused: ChatPage | undefined;
  const ask = async (): Promise<void> => {
    const page = deps.openPage();
    if (asking || !page?.events.some(isRunning) || page === refused || !deps.isVisible()) return;
    asking = true;
    const askedAt = new Date().toISOString();
    try {
      const frame = await deps.server.progress(page.conversationId);
      answers.set(withFrame(answers.get(), { conversationId: page.conversationId, events: frame, askedAt }, page));
    } catch (error) {
      // The words heard so far stay; the next one comes in a moment.
      if (!worthAnotherTry(failureOf(error))) refused = page;
    } finally {
      asking = false;
    }
  };
  return {
    answers,
    start: () => {
      const timer = setInterval(() => void ask(), POLL_MS);
      return () => clearInterval(timer);
    }
  };
};

/**
 * A new frame replaces the one before. An answer it no longer names (a run
 * that was silent for long) keeps its words while the page says it runs, and
 * so does one it names without words. A frame that says nothing new is the
 * one before.
 */
export const withFrame = (held: LiveAnswers | undefined, frame: LiveAnswers, page: ChatPage): LiveAnswers => {
  const known = held?.conversationId === frame.conversationId ? held.events : undefined;
  const named = new Set(frame.events.map((event) => event.id));
  const running = new Set(page.events.filter(isRunning).map((event) => event.id));
  const silent = known?.filter((event) => running.has(event.id) && !named.has(event.id)) ?? [];
  const events = keepSame(known, [...frame.events.map((event) => keepingWords(known?.find((item) => item.id === event.id), event)), ...silent]);
  return held && events === known ? held : { ...frame, events };
};

/** What is said later of a running answer, with the words shown before when it brings only a line in their place. */
export const keepingWords = (before: TimelineEvent | undefined, next: TimelineEvent): TimelineEvent =>
  next.liveStatus && before && !before.liveStatus ? { ...next, content: before.content, activityOrder: before.activityOrder, liveStatus: undefined } : next;
