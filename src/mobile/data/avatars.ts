import type { Server } from "../protocol/server";
import { IDLE, readInto, type Load } from "./load";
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

export const createAvatars = (server: Pick<Server, "avatar">): Avatars => {
  const pictures = createStore<Readonly<Record<string, string | null>>>({});
  const loads = new Map<string, Load>();
  const drawn = new Map<string, number>();
  const count = (avatarId: string, by: 1 | -1): number => {
    const next = (drawn.get(avatarId) ?? 0) + by;
    drawn.set(avatarId, next);
    return next;
  };
  return {
    pictures,
    follow: (conversationId, avatarId) => {
      count(avatarId, 1);
      if (!(avatarId in pictures.get()) && !loads.has(avatarId)) {
        void readInto({
          ask: () => server.avatar(conversationId, avatarId),
          take: (answer) => pictures.set(Object.fromEntries([
            ...Object.entries(pictures.get()).slice(1 - KEPT_MAX), [avatarId, "dataBase64" in answer ? `data:${answer.mimeType};base64,${answer.dataBase64}` : null]
          ])),
          load: () => loads.get(avatarId) ?? IDLE,
          show: (load) => loads.set(avatarId, load),
          isWanted: () => (drawn.get(avatarId) ?? 0) > 0,
          pauses: PAUSES
        }).finally(() => loads.delete(avatarId));
      }
      return () => void count(avatarId, -1);
    }
  };
};
