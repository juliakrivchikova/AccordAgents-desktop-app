/**
 * Writes what was marked, one write at a time and always as it stands at that
 * moment: a slow write never puts an old state over a newer one, and what
 * changed several times meanwhile is written once.
 */
export const createWrites = <K>(write: (marked: readonly K[]) => Promise<void>, failed: string): ((key: K) => void) => {
  const marked = new Set<K>();
  let isWriting = false;
  const writeAll = async (): Promise<void> => {
    if (isWriting) return;
    isWriting = true;
    while (marked.size > 0) {
      const keys = [...marked];
      marked.clear();
      await write(keys).catch((error: unknown) => console.warn(failed, error));
    }
    isWriting = false;
  };
  return (key) => {
    marked.add(key);
    void writeAll();
  };
};
