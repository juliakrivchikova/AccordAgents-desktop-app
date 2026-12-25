import { useEffect, useReducer, useState } from "react";
import { firstAnswer, IDLE, type Load } from "./load";
import { createStore, useStore } from "./store";

interface Read<T> {
  /** What was read last. It stays while it is read again, and when that fails. */
  found?: T;
  askedAt: string;
  load: Load;
  /** How many of the reads she asked for have their first answer or failure. */
  ended: number;
}

/**
 * One thing of the server that only the screen showing it needs: `ask` is
 * about that thing for as long as the screen stands. It is read again when
 * `again` changes, and by `read`, her own wish: `isRefreshing` until its first answer or failure.
 */
export const useRead = <T>(ask: (held: T | undefined) => Promise<T>, again?: string): Pick<Read<T>, "found" | "load"> & { read: () => void; isRefreshing: boolean } => {
  const [store] = useState(() => createStore<Read<T>>({ askedAt: "", load: IDLE, ended: 0 }));
  const [asked, read] = useReducer((times: number) => times + 1, 0);
  useEffect(() => {
    let wanted = true;
    void firstAnswer({
      ask: () => ask(store.get().found),
      take: (found, askedAt) => {
        if (askedAt >= store.get().askedAt) store.set({ ...store.get(), found, askedAt });
      },
      load: () => store.get().load,
      show: (load) => store.set({ ...store.get(), load }),
      isWanted: () => wanted && document.visibilityState !== "hidden"
    }).then(() => store.set({ ...store.get(), ended: asked }));
    return () => { wanted = false; };
  }, [store, again, asked]);
  const { found, load, ended } = useStore(store);
  return { found, load, read, isRefreshing: ended < asked && load.state === "reading" };
};
