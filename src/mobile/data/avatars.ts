import type { Server } from "../protocol/server";
import { createFollows } from "./follow";
import { createStore, type ReadableStore } from "./store";

/** Pictures drawn on her computer, which only the server has. The built-in ones lie beside the app. */
export interface Avatars {
  /** By the picture's id: its bytes as an address, or null where the server has none to give. */
  pictures: ReadableStore<Readonly<Record<string, string | null>>>;
  /** Reads a picture that is drawn now and not held yet, until it comes. Returns how to stop. */
  follow(conversationId: string, avatarId: string): () => void;
}

/** One can be megabytes: a chat of many would have iOS end the app. */
const KEPT_MAX = 24;
/** A server out of reach holds a request open for its whole wait. */
const PAUSES = { first: 60_000, longest: 60_000 };

export const createAvatars = (server: Pick<Server, "avatar">, connected: ReadableStore<boolean>): Avatars => {
  const pictures = createStore<Readonly<Record<string, string | null>>>({});
  const { follow } = createFollows(connected, PAUSES);
  return {
    pictures,
    follow: (conversationId, avatarId) => follow(avatarId, {
      isHeld: () => avatarId in pictures.get(),
      ask: () => server.avatar(conversationId, avatarId),
      take: (answer) => pictures.set(Object.fromEntries([
        ...Object.entries(pictures.get()).slice(1 - KEPT_MAX), [avatarId, "dataBase64" in answer ? `data:${answer.mimeType};base64,${answer.dataBase64}` : null]
      ]))
    })
  };
};
