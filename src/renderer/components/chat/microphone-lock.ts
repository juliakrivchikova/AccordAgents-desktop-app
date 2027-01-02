/** Held while a window of the app dictates; with a name after it, while it dictates into what has that name. */
const LOCK = "accordagents-dictation";
/** One that was just given back is free a moment later. */
const GIVEN_BACK_MS = 100;

// Component tests have one window, and no locks.
const windowLocks = (): LockManager | undefined => (navigator as Partial<Navigator>).locks;

/** The microphone for this window, until what is returned is called or the window is gone; none while another window of the app dictates. */
export function takeMicrophone(): Promise<(() => void) | undefined> {
  const locks = windowLocks();
  if (!locks) return Promise.resolve(() => undefined);
  return new Promise((resolve, reject) => {
    locks.request(LOCK, { signal: AbortSignal.timeout(GIVEN_BACK_MS) }, () => new Promise<void>(resolve))
      .catch((cause: unknown) => (cause instanceof DOMException && cause.name === "TimeoutError" ? resolve(undefined) : reject(cause)));
  });
}

/** Lets the other windows know what this one dictates into, until what is returned is called. */
export function tellSpeaking(names: readonly string[]): () => void {
  let end = (): void => undefined;
  const ended = new Promise<void>((resolve) => { end = resolve; });
  for (const name of names) void windowLocks()?.request(`${LOCK} ${name}`, { mode: "shared" }, () => ended);
  return end;
}

/** What the windows of the app dictate into now: whether that is what has this name. */
export async function spokenInto(): Promise<(name: string) => boolean> {
  const held = new Set((await windowLocks()?.query())?.held?.map(({ name }) => name));
  return (name) => held.has(`${LOCK} ${name}`);
}
