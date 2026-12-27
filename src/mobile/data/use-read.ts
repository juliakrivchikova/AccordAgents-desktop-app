import { useEffect, useState } from "react";
import { firstAnswer, IDLE, type Load } from "./load";
import { createStore, useStore } from "./store";

/** One read she asked for. The first of a screen is nobody's wish. */
interface Wish {
  done?: () => void;
}

interface Read<T> {
  /** What was read last. It stays while it is read again, and when that fails. */
  found?: T;
  askedAt: string;
  load: Load;
  /** The last wish that has its first answer or failure. */
  ended: Wish;
}

/**
 * One thing of the server that only the screen showing it needs: `ask` is
 * about that thing for as long as the screen stands. It is read again when
 * `again` changes, and by `read`, her own wish: `isRefreshing`, and the promise unsettled, until its first answer or failure.
 */
export const useRead = <T>(ask: (held: T | undefined) => Promise<T>, again?: string): Pick<Read<T>, "found" | "load"> & { read: () => Promise<void>; isRefreshing: boolean } => {
  const [wish, setWish] = useState<Wish>({});
  const [store] = useState(() => createStore<Read<T>>({ askedAt: "", load: IDLE, ended: wish }));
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
    }).then(() => {
      store.set({ ...store.get(), ended: wish });
      wish.done?.();
    });
    return () => { wanted = false; };
  }, [store, again, wish]);
  const { found, load, ended } = useStore(store);
  return {
    found,
    load,
    read: () => new Promise((resolve) => setWish({ done: resolve })),
    isRefreshing: ended !== wish && load.state === "reading"
  };
};
