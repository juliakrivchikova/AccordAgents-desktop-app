import { HUB_PHONE_PROTOCOL_VERSION } from "../../shared/hubProtocol";
import type { ChangesAnswer } from "../protocol/answers";
import { failureOf, isUnreached, needsPairing, nextPause } from "../protocol/failures";
import type { Server } from "../protocol/server";
import type { Queue } from "../queue/queue";
import { onForeground } from "./foreground";
import type { ServerData } from "./server";
import { createStore, derive, type ReadableStore } from "./store";
import type { Unread } from "./unread";
import { onWorkerMessage } from "./worker";

/** The server may ask for patience, but not for longer than this. */
const PATIENCE_MAX_MS = 60_000;
const SEEN_EVERY_MS = 10_000;

export interface Sync {
  connected: ReadableStore<boolean>;
  /** Her server's program is older than this app works with. Asked at each return until it is not. */
  outdated: ReadableStore<boolean>;
  /** Reads everything, then goes on reading what changes while the app is in front. Returns how to stop. */
  start(): () => void;
}

export const createSync = (deps: {
  server: Pick<Server, "changes" | "health" | "notices" | "markSeen">;
  data: ServerData;
  queue: Queue;
  unread: Unread;
  isVisible(): boolean;
}): Sync => {
  /** The changes get through. */
  const heard = createStore(navigator.onLine);
  const outdated = createStore(false);
  let isCurrent = false;
  /** Where in the server's order of changes this phone is. */
  let place: ChangesAnswer | undefined;
  /** Ends with the app put away: the server counts a phone whose request it holds as one she looks at, and does not ring it. */
  let round = new AbortController();
  let seenAt = 0;

  /** Resolves once both were answered, or failed: a read that failed is repeated by itself. */
  const read = async (conversationId: string | undefined): Promise<void> => {
    void markSeen();
    await Promise.all([deps.data.readList(), conversationId && deps.data.readNewest(conversationId)]);
  };

  /** What she can see now does not ring on her phone later. */
  const markSeen = async (): Promise<void> => {
    if (!deps.isVisible() || Date.now() - seenAt < SEEN_EVERY_MS) return;
    seenAt = Date.now();
    try {
      const { head, seen } = await deps.server.notices();
      if (head > seen) await deps.server.markSeen(head);
    } catch {
      // Asked again with the next change.
    }
  };

  const follow = async (): Promise<void> => {
    round.abort();
    round = new AbortController();
    const { signal } = round;
    // The place first, then the data: what changes between the two is told again, not lost.
    place ??= await deps.server.changes(signal).catch(() => undefined);
    if (signal.aborted) return;
    void read(deps.data.openId.get());
    let pause = 0;
    // The first answer, and the first after a failure, has to come at once: it is what says the server is there.
    let hold = false;
    while (!signal.aborted) {
      try {
        const answer = await deps.server.changes(signal, place, hold);
        // The app was away meanwhile, and another round has begun.
        if (signal.aborted) return;
        pause = 0;
        hold = true;
        heard.set(true);
        const open = deps.data.openId.get();
        const anything = !place || answer.reset;
        place = answer;
        // What changes meanwhile is told after it, all at once: a busy chat never has more than one of each on its way.
        if (anything || answer.conversationIds.length > 0) await read(anything || answer.conversationIds.some((id) => id === open) ? open : undefined);
        if (answer.retryAfterMs > 0) await wait(Math.min(PATIENCE_MAX_MS, answer.retryAfterMs));
      } catch (error) {
        if (signal.aborted) return;
        const failure = failureOf(error);
        // This server will not tell: a return to the app reads everything anyway. Why (the phone was removed, say) stands with the list.
        if (needsPairing(failure) || failure.status === 401 || failure.status === 403 || failure.status === 404) return void deps.data.readList();
        hold = false;
        // The first one is often only a connection that died while the phone slept.
        if (pause > 0 && isUnreached(failure)) heard.set(false);
        pause = nextPause(pause);
        await wait(pause);
      }
    }
  };

  const checkProgram = async (): Promise<void> => {
    try {
      isCurrent = (await deps.server.health()).protocol >= HUB_PHONE_PROTOCOL_VERSION;
      outdated.set(!isCurrent);
    } catch {
      // No answer says nothing about its age.
    }
  };

  const goOn = (): void => {
    if (!deps.isVisible()) return round.abort();
    if (!isCurrent) void checkProgram();
    deps.queue.send();
    void follow();
  };
  const comeBack = (): void => {
    goOn();
    if (!deps.isVisible()) return;
    // What the worker counted first: her own marks are written over its copy.
    void deps.unread.adoptWorkers().then(deps.unread.markRead);
  };

  const lose = (): void => heard.set(false);

  return {
    connected: derive([heard, deps.queue.state], () => {
      const { failure } = deps.queue.state.get();
      return heard.get() && !(failure && isUnreached(failure));
    }),
    outdated,
    start: () => {
      const stopReturning = onForeground(comeBack);
      window.addEventListener("offline", lose);
      const stopHearing = onWorkerMessage((message) => {
        if (message.type === "accord-unread-changed") void deps.unread.adoptWorkers();
      });
      goOn();
      return () => {
        round.abort();
        stopHearing();
        stopReturning();
        window.removeEventListener("offline", lose);
      };
    }
  };
};

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
