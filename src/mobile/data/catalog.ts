import type { NewChatAnswer } from "../protocol/answers";
import type { Server } from "../protocol/server";
import { worthAnotherTry } from "../protocol/failures";
import { onForeground } from "./foreground";
import { IDLE, readInto, type Load } from "./load";
import { createStore, type ReadableStore } from "./store";

/** What her computer offers for a new chat: its projects, main session and members, or why there is none. */
export interface Offer {
  /** The last one read: still good while the next is read, and when that fails. */
  answer?: NewChatAnswer;
  load: Load;
}

export interface Catalog {
  offer: ReadableStore<Offer>;
  /** Reads the offer as New chat opens, again and again if it does not get through. Returns how to stop. */
  followOffer(): () => void;
}

export const createCatalog = (server: Pick<Server, "newChat">, isVisible: () => boolean): Catalog => {
  const offer = createStore<Offer>({ load: IDLE });
  let takenOf = "";
  return {
    offer,
    followOffer: () => {
      let isOpen = true;
      const read = (): void => void readInto({
        ask: () => server.newChat(),
        take: (answer, askedAt) => {
          // New chat was opened again meanwhile, and what it asked for came first.
          if (askedAt < takenOf) return;
          takenOf = askedAt;
          offer.set({ ...offer.get(), answer });
        },
        load: () => offer.get().load,
        show: (load) => offer.set({ ...offer.get(), load }),
        isWanted: () => isOpen && isVisible(),
        pauses: { first: 5_000, longest: 60_000 }
      });
      read();
      // Behind a locked screen it is not tried again, and with a network a pause is no use.
      const stopReturning = onForeground(() => {
        const { load } = offer.get();
        if (isVisible() && load.state === "failed" && worthAnotherTry(load.failure)) read();
      });
      return () => {
        isOpen = false;
        stopReturning();
      };
    }
  };
};
