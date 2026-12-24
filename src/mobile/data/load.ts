import { failureOf, nextPause, worthAnotherTry, type Failure } from "../protocol/failures";

/** Where a read of the server stands. What was read before stays on screen meanwhile, and after a failure. */
export type Load = { state: "idle" } | { state: "reading" } | { state: "failed"; failure: Failure };

export const IDLE: Load = { state: "idle" };

/**
 * One read, repeated after a failure that may pass. Only the latest read of a
 * thing says where it stands and goes on: `load` gives back the very object
 * `show` was last given.
 */
export const readInto = async <T>(read: {
  ask(): Promise<T>;
  /** `askedAt`: by this phone's clock. An answer that a later one overtook comes here too. */
  take(answer: T, askedAt: string): void;
  load(): Load;
  show(load: Load): void;
  /** Whether she still looks at it: only then is it tried again. */
  isWanted(): boolean;
  pauses?: { first: number; longest: number };
}): Promise<void> => {
  let pause = 0;
  let mine: Load;
  do {
    mine = { state: "reading" };
    read.show(mine);
    const askedAt = new Date().toISOString();
    try {
      read.take(await read.ask(), askedAt);
      if (read.load() === mine) read.show(IDLE);
      return;
    } catch (error) {
      if (read.load() !== mine) return;
      const failure = failureOf(error);
      mine = { state: "failed", failure };
      read.show(mine);
      if (!worthAnotherTry(failure)) return;
    }
    pause = nextPause(pause, read.pauses);
    await new Promise((resolve) => setTimeout(resolve, pause));
  } while (read.load() === mine && read.isWanted());
};
