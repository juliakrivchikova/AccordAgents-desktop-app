import type { Nav } from "../app/history";
import { homeOf } from "../app/places";
import { openPhone, type Phone } from "../data/phone";
import { createStore, type ReadableStore } from "../data/store";
import type { Failure } from "../protocol/failures";
import { writeMeta, type Database } from "../storage/database";
import type { LocalStore, Pairing } from "../storage/local";
import { readPairing, retireRelay } from "../storage/pairing";
import { readInvite, type Invite } from "./invite";
import { pairingProblem, pairWith } from "./pair";

/** The place to paste or scan a code. `note`: why this phone needs one. `error`: why the last one did not do. */
interface Form {
  at: "form";
  note?: string;
  error?: string;
}

/** Either the app of a paired phone, or what stands in its place. */
export type EntranceState =
  | { at: "app"; phone: Phone }
  | Form
  /** A code never pairs by itself: a link in a chat or on a page may carry one for anybody's server. */
  | { at: "question"; invite: Invite; current?: Pairing; working: boolean; form?: Form }
  | { at: "failed"; reason: string; current: Pairing };

export interface Entrance {
  state: ReadableStore<EntranceState>;
  start(invite: Invite | undefined): Promise<void>;
  /** A link she pasted or a code she scanned. */
  read(link: string): void;
  pair(): Promise<void>;
  /** Leaves the question, or the news that it did not pair, with everything as it was. */
  dismiss(): Promise<void>;
}

/** Owns whether this phone is paired: opens the app, closes it when her server knows the phone no more, and pairs it anew, all on one page. */
export const createEntrance = ({ database, local, nav, phoneName }: { database: Database; local: LocalStore; nav: Pick<Nav, "startFrom">; phoneName: string }): Entrance => {
  const state = createStore<EntranceState>({ at: "form" });
  let openedAs: string | undefined;

  const form = (): Form => ({
    at: "form",
    ...(local.read("pairedTheOldWay") ? { note: "This phone was paired the old way. Pair it again from Settings on your computer." } : {})
  });

  const open = async (): Promise<void> => {
    openedAs = readPairing(local)?.pairedAt;
    const phone = await openPhone((failure) => close(phone, failure));
    state.set(phone ? { at: "app", phone } : form());
  };

  const close = (phone: Phone | undefined, failure: Failure): void => {
    const now = state.get();
    if (now.at !== "app" || now.phone !== phone) return;
    phone.stop();
    if (failure.cause === "revoked") {
      writeMeta(database, "hub-identity-revoked", { deviceId: phone.pairing.deviceId }).catch((error: unknown) => console.warn("The next pairing will offer the same key.", error));
    }
    state.set({ at: "form", note: failure.reason });
  };

  const openAnew = (): Promise<void> => {
    nav.startFrom(homeOf(readPairing(local)));
    return open();
  };

  // Another tab paired this phone: what is open here signs with a key that may be gone.
  const followOtherTabs = (): void => window.addEventListener("storage", () => {
    const now = state.get();
    if (now.at === "question" || now.at === "failed" || readPairing(local)?.pairedAt === openedAs) return;
    if (now.at === "app") now.phone.stop();
    void openAnew();
  });

  return {
    state,
    start: async (invite) => {
      await retireRelay({ database, local }).catch((error: unknown) => console.warn("What the relay left on this phone goes at the next start.", error));
      followOtherTabs();
      const current = readPairing(local);
      // Under the question nothing runs: with another server everything of this one is cleared.
      if (invite) state.set({ at: "question", invite, current, working: false, ...(current ? {} : { form: form() }) });
      else await open();
    },
    read: (link) => {
      const now = state.get();
      const invite = readInvite(link);
      if (now.at !== "form") return;
      if ("problem" in invite) state.set({ ...now, error: invite.problem });
      else state.set({ at: "question", invite, current: readPairing(local), working: false, form: { at: "form", note: now.note } });
    },
    pair: async () => {
      const asked = state.get();
      // One tap pairs once: a second would spend the same code again.
      if (asked.at !== "question" || asked.working) return;
      state.set({ ...asked, working: true });
      try {
        await pairWith({ database, local, phoneName }, asked.invite);
        await openAnew();
      } catch (error) {
        console.warn("This phone was not paired.", error);
        const reason = pairingProblem(error);
        state.set(asked.form || !asked.current ? { ...form(), ...asked.form, error: reason } : { at: "failed", reason, current: asked.current });
      }
    },
    dismiss: async () => {
      const now = state.get();
      if (now.at === "question" && now.form) state.set(now.form);
      else await open();
    }
  };
};
