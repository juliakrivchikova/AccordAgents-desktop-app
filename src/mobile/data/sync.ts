import { HUB_PHONE_PROTOCOL_VERSION } from "../../shared/hubProtocol";
import type { ChangesAnswer } from "../protocol/answers";
import { failureOf, isUnreached, needsPairing, nextPause } from "../protocol/failures";
import type { Server } from "../protocol/server";
import type { Queue } from "../queue/queue";
import type { ServerData } from "./server";
import { createStore, type ReadableStore } from "./store";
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
  const connected = createStore(navigator.onLine);
  const outdated = createStore(false);
  let isCurrent = false;
  /** Where in the server's order of changes this phone is. */
  let place: ChangesAnswer | undefined;
  let round = 0;
  let seenAt = 0;

  const read = (conversationId: string | undefined): void => {
    deps.data.readList();
    if (conversationId) deps.data.readNewest(conversationId);
    void markSeen();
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
    const mine = ++round;
    // The place first, then the data: what changes between the two is told again, not lost.
    place ??= await deps.server.changes().catch(() => undefined);
    if (mine !== round) return;
    read(deps.data.openId.get());
    let pause = 0;
    // The first answer, and the first after a failure, has to come at once: it is what says the server is there.
    let hold = false;
    while (mine === round) {
      try {
        const answer = await deps.server.changes(place, hold);
        // The app was away meanwhile, and another round has begun.
        if (mine !== round) return;
        pause = 0;
        hold = true;
        connected.set(true);
        const open = deps.data.openId.get();
        const anything = !place || answer.reset;
        // A read that fails is repeated by itself: the place moves on.
        if (anything || answer.conversationIds.length > 0) read(anything || answer.conversationIds.some((id) => id === open) ? open : undefined);
        place = answer;
        if (answer.retryAfterMs > 0) await wait(Math.min(PATIENCE_MAX_MS, answer.retryAfterMs));
      } catch (error) {
        if (mine !== round) return;
        const failure = failureOf(error);
        // This server will not tell: a return to the app reads everything anyway.
        if (needsPairing(failure) || failure.status === 401 || failure.status === 403 || failure.status === 404) return;
        hold = false;
        // The first one is often only a connection that died while the phone slept.
        if (pause > 0 && isUnreached(failure)) connected.set(false);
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
    if (!deps.isVisible()) {
      round += 1;
      return;
    }
    if (!isCurrent) void checkProgram();
    deps.queue.send();
    void follow();
  };
  const comeBack = (): void => {
    goOn();
    if (!deps.isVisible()) return;
    deps.unread.markRead();
    void deps.unread.adoptWorkers();
  };

  const lose = (): void => connected.set(false);

  return {
    connected,
    outdated,
    start: () => {
      const restored = (event: PageTransitionEvent): void => {
        if (event.persisted) comeBack();
      };
      let unsent = false;
      const unsubscribe = deps.queue.state.subscribe(() => {
        const { failure } = deps.queue.state.get();
        const unreached = failure !== undefined && isUnreached(failure);
        if (unreached !== unsent) connected.set(!unreached);
        unsent = unreached;
      });
      document.addEventListener("visibilitychange", comeBack);
      window.addEventListener("pageshow", restored);
      window.addEventListener("online", comeBack);
      window.addEventListener("offline", lose);
      const stopHearing = onWorkerMessage((message) => {
        if (message.type === "accord-unread-changed") void deps.unread.adoptWorkers();
      });
      goOn();
      return () => {
        round += 1;
        stopHearing();
        unsubscribe();
        document.removeEventListener("visibilitychange", comeBack);
        window.removeEventListener("pageshow", restored);
        window.removeEventListener("online", comeBack);
        window.removeEventListener("offline", lose);
      };
    }
  };
};

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
