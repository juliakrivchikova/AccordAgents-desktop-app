import type { Server } from "../protocol/server";
import { IDLE, readInto, type Load } from "./load";
import { createStore, type ReadableStore } from "./store";

/** A picture as an address, or why there is none. `not-read`: no answer yet, it is asked again while it is wanted. */
export type Picture = { url: string } | { problem: "too-large" | "unavailable" | "not-read" };

/** The pictures of messages, each read from the server when it comes near the screen. */
export interface Pictures {
  /** By the file's id. */
  held: ReadableStore<Readonly<Record<string, Picture>>>;
  /** Reads one that is not held, until it comes. Returns how to stop. */
  follow(file: { chatId: string; messageId: string; id: string }): () => void;
  /** One this phone sent itself: it stands there before the server has it, and is not read back. */
  keep(id: string, url: string): void;
}

/** One can be megabytes: a chat of many would have iOS end the app. */
const KEPT_MAX = 24;
const PAUSES = { first: 5_000, longest: 60_000 };

export const createPictures = (server: Pick<Server, "attachment">): Pictures => {
  const held = createStore<Readonly<Record<string, Picture>>>({});
  const loads = new Map<string, Load>();
  const wanted = new Map<string, number>();
  const isWanted = (id: string): boolean => (wanted.get(id) ?? 0) > 0;
  const hold = (id: string, picture: Picture): void => {
    const others = Object.entries(held.get()).filter(([other]) => other !== id);
    const spare = others.map(([other]) => other).filter((other) => !isWanted(other)).slice(0, Math.max(0, others.length + 1 - KEPT_MAX));
    held.set(Object.fromEntries([...others.filter(([other]) => !spare.includes(other)), [id, picture]]));
  };
  const isHeld = (id: string): boolean => {
    const picture = held.get()[id];
    return picture !== undefined && !("problem" in picture && picture.problem === "not-read");
  };
  return {
    held,
    keep: (id, url) => { if (!isHeld(id)) hold(id, { url }); },
    follow: ({ chatId, messageId, id }) => {
      wanted.set(id, (wanted.get(id) ?? 0) + 1);
      if (!isHeld(id) && !loads.has(id)) {
        void readInto({
          ask: () => server.attachment(chatId, messageId, id),
          take: (answer) => hold(id, "dataBase64" in answer ? { url: `data:${answer.mimeType};base64,${answer.dataBase64}` } : { problem: answer.reason }),
          load: () => loads.get(id) ?? IDLE,
          show: (load) => {
            loads.set(id, load);
            if (load.state === "failed") hold(id, { problem: "not-read" });
          },
          isWanted: () => isWanted(id),
          pauses: PAUSES
        }).finally(() => loads.delete(id));
      }
      return () => void wanted.set(id, (wanted.get(id) ?? 1) - 1);
    }
  };
};
