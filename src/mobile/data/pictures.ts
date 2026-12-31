import type { Server } from "../protocol/server";
import { createFollows } from "./follow";
import { createStore, type ReadableStore } from "./store";

/** A picture as an address, or why there is none. `not-read`: no answer yet, it is asked for again while it is wanted. */
export type Picture = { url: string } | { problem: "too-large" | "unavailable" | "not-read" };

/** The pictures of messages and documents, each read from the server when it comes near the screen. */
export interface Pictures {
  /** By the file's id. */
  held: ReadableStore<Readonly<Record<string, Picture>>>;
  /** Reads one that is not held, until it comes. Returns how to stop. */
  follow(file: { chatId: string; messageId?: string; id: string }): () => void;
  /** One this phone sent itself: it stands there before the server has it, and is not read back. */
  keep(id: string, url: string): void;
}

const PAUSES = { first: 5_000, longest: 60_000 };

export const createPictures = (server: Pick<Server, "attachment">, connected: ReadableStore<boolean>): Pictures => {
  const held = createStore<Readonly<Record<string, Picture>>>({});
  const { follow, withOne } = createFollows(connected, PAUSES);
  const hold = (id: string, picture: Picture): void => held.set(withOne(held.get(), id, picture));
  const isHeld = (id: string): boolean => {
    const picture = held.get()[id];
    return picture !== undefined && !("problem" in picture && picture.problem === "not-read");
  };
  return {
    held,
    keep: (id, url) => { if (!isHeld(id)) hold(id, { url }); },
    follow: ({ chatId, messageId, id }) => follow(id, {
      isHeld: () => isHeld(id),
      ask: () => server.attachment(chatId, messageId, id),
      take: (answer) => hold(id, "dataBase64" in answer ? { url: `data:${answer.mimeType};base64,${answer.dataBase64}` } : { problem: answer.reason }),
      onMissed: () => hold(id, { problem: "not-read" })
    })
  };
};
