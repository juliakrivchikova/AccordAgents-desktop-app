// Component tests have one window, and no locks.
export const windowLocks = (): LockManager | undefined => (navigator as Partial<Navigator>).locks;

/** Lets the other windows of the app know that these names are held here, until what is returned is called or the window is gone. */
export function holdNames(names: readonly string[]): () => void {
  let end = (): void => undefined;
  const ended = new Promise<void>((resolve) => { end = resolve; });
  for (const name of names) void windowLocks()?.request(name, { mode: "shared" }, () => ended);
  return end;
}

/** What the windows of the app hold now: whether this name is among it. */
export async function heldNames(): Promise<(name: string) => boolean> {
  const held = new Set((await windowLocks()?.query())?.held?.map(({ name }) => name));
  return (name) => held.has(name);
}
