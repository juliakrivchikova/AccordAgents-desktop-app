import { IDLE, readInto, type Load } from "./load";
import type { ReadableStore } from "./store";

/** One can be megabytes: a chat of many would have iOS end the app. */
const KEPT_MAX = 24;

interface Followed<T> {
  isHeld(): boolean;
  ask(): Promise<T>;
  take(answer: T): void;
  /** No answer came this time. */
  onMissed?(): void;
}

/**
 * Things read from the server one by one, each while it is drawn. What did not
 * come is asked for again after a pause, and at once when it is drawn anew or
 * the server answers again. A server out of reach holds a request open for its
 * whole wait: until it answers, drawing anew asks for nothing.
 */
export const createFollows = (connected: ReadableStore<boolean>, pauses: { first: number; longest: number }) => {
  const loads = new Map<string, Load>();
  const drawn = new Map<string, number>();
  const count = (id: string, by: 1 | -1): void => void drawn.set(id, (drawn.get(id) ?? 0) + by);
  const isDrawn = (id: string): boolean => (drawn.get(id) ?? 0) > 0;
  return {
    /** `held` with one more. The oldest of them make room, those that are drawn now excepted. */
    withOne: <T>(held: Readonly<Record<string, T>>, id: string, one: T): Record<string, T> => {
      const others = Object.entries(held).filter(([other]) => other !== id);
      const spare = others.map(([other]) => other).filter((other) => !isDrawn(other)).slice(0, Math.max(0, others.length + 1 - KEPT_MAX));
      return Object.fromEntries([...others.filter(([other]) => !spare.includes(other)), [id, one]]);
    },
    /** Returns how to stop. */
    follow: <T>(id: string, { isHeld, ask, take, onMissed }: Followed<T>): (() => void) => {
      const read = (): void => {
        if (isHeld() || loads.get(id)?.state === "reading") return;
        void readInto({
          ask,
          take,
          load: () => loads.get(id) ?? IDLE,
          show: (load) => {
            loads.set(id, load);
            if (load.state === "failed") onMissed?.();
          },
          isWanted: () => isDrawn(id),
          pauses
        });
      };
      count(id, 1);
      if (connected.get() || !loads.has(id)) read();
      const stop = connected.subscribe(() => { if (connected.get()) read(); });
      return () => {
        stop();
        count(id, -1);
      };
    }
  };
};
