import { failureOf, nextPause, worthAnotherTry, type Failure } from "../protocol/failures";

/**
 * Where a read of the server stands. What was read before stays on screen
 * meanwhile, and after a failure. `reading` keeps the failure it follows:
 * what says so on screen does not come and go with each try.
 */
export type Load = { state: "idle" } | { state: "reading"; failure?: Failure } | { state: "failed"; failure: Failure };

export const IDLE: Load = { state: "idle" };

/** Why the last read failed, also while it is tried again. */
export const failureIn = (load: Load): Failure | undefined => "failure" in load ? load.failure : undefined;

interface Read<T> {
  ask(): Promise<T>;
  /** `askedAt`: by this phone's clock. An answer that a later one overtook comes here too. */
  take(answer: T, askedAt: string): void;
  load(): Load;
  show(load: Load): void;
  /** Whether she still looks at it: only then is it tried again. */
  isWanted(): boolean;
  pauses?: { first: number; longest: number };
}

/**
 * One read, repeated after a failure that may pass. Only the latest read of a
 * thing says where it stands and goes on: `load` gives back the very object
 * `show` was last given.
 */
export const readInto = async <T>(read: Read<T>): Promise<void> => {
  let pause = 0;
  let mine: Load;
  do {
    const last = read.load();
    mine = last.state === "idle" ? { state: "reading" } : { ...last, state: "reading" };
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

/** The same, resolving with the first answer or failure: what is tried after it goes on by itself. */
export const firstAnswer = <T>(read: Read<T>): Promise<void> => new Promise((resolve) => {
  const show = (load: Load): void => {
    read.show(load);
    if (load.state !== "reading") resolve();
  };
  void readInto({ ...read, show }).then(resolve);
});
