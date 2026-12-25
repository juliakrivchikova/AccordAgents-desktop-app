import type { Nav } from "../app/history";
import { homeOf } from "../app/places";
import { openPhone, type Phone } from "../data/phone";
import { createStore, type ReadableStore } from "../data/store";
import { LOST_KEY, REMOVED, type Failure } from "../protocol/failures";
import { readMeta, writeMeta, type Database } from "../storage/database";
import type { LocalStore, Pairing } from "../storage/local";
import { canSign, readPairing, retireRelay } from "../storage/pairing";
import { readInvite, type Invite } from "./invite";
import { isCodeOver, pairingProblem, pairWith } from "./pair";

/** The place to paste or scan a code. `note`: why this phone needs one. `error`: why `link`, the last one, did not do. */
interface Form {
  at: "form";
  note?: string;
  link?: string;
  error?: string;
}

interface Asked {
  invite: Invite;
  current?: Pairing;
  /** On a phone that has no app to go back to. */
  form?: Form;
}

/** Either the app of a paired phone, or what stands in its place. */
export type EntranceState =
  | { at: "app"; phone: Phone }
  | Form
  /** A code never pairs by itself: a link in a chat or on a page may carry one for anybody's server. */
  | { at: "question"; working: boolean } & Asked
  /** `again`: the same code may still do. */
  | { at: "failed"; reason: string; again: boolean } & Asked
  /** The phone's own storage did not open. */
  | { at: "broken" };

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
  /** Only the latest opening stands: she tapped twice, or another tab paired this phone meanwhile. */
  let opening = 0;

  /** For a phone that nothing gets through from until it is paired. */
  const formInstead = async (): Promise<Form | undefined> => {
    const pairing = readPairing(local);
    if (!pairing) {
      return { at: "form", ...(local.read("pairedTheOldWay") ? { note: "This phone was paired the old way. Pair it again from Settings on your computer." } : {}) };
    }
    const [revoked, held] = await Promise.all([readMeta(database, "hub-identity-revoked"), readMeta(database, "hub-identity")]);
    if (revoked?.deviceId === pairing.deviceId) return { at: "form", note: REMOVED };
    return canSign(held) ? undefined : { at: "form", note: LOST_KEY };
  };

  const open = async (): Promise<void> => {
    const mine = ++opening;
    openedAs = readPairing(local)?.pairedAt;
    try {
      const form = await formInstead();
      const phone = form ? undefined : await openPhone({ database, local }, (failure) => close(phone, failure));
      if (mine === opening) state.set(phone ? { at: "app", phone } : form ?? { at: "form" });
      else phone?.stop();
    } catch (error) {
      console.error("The phone's own storage did not open.", error);
      if (mine === opening) state.set({ at: "broken" });
    }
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
    const pairing = readPairing(local);
    nav.startFrom(homeOf(pairing), pairing?.pairedAt);
    return open();
  };

  // Another tab paired this phone: what is open here signs with a key that may be gone, and a question here is about a pairing that is no more.
  const followOtherTabs = (): void => window.addEventListener("storage", () => {
    const now = state.get();
    const current = readPairing(local);
    if ("invite" in now) {
      if (current?.pairedAt !== now.current?.pairedAt) state.set({ ...now, current, form: undefined });
    } else if (current?.pairedAt !== openedAs) {
      if (now.at === "app") now.phone.stop();
      void openAnew();
    }
  });

  return {
    state,
    start: async (invite) => {
      await retireRelay({ database, local }).catch((error: unknown) => console.warn("What the relay left on this phone goes at the next start.", error));
      followOtherTabs();
      if (!invite) return open();
      // Under the question nothing runs: with another server everything of this one is cleared.
      const form = await formInstead();
      state.set({ at: "question", invite, current: readPairing(local), working: false, form: form && { ...form, link: invite.link } });
    },
    read: (link) => {
      const now = state.get();
      if (now.at !== "form") return;
      const invite = readInvite(link);
      if ("problem" in invite) state.set({ ...now, link, error: invite.problem });
      else state.set({ at: "question", invite, current: readPairing(local), working: false, form: { ...now, link, error: undefined } });
    },
    pair: async () => {
      const asked = state.get();
      // One tap pairs once: a second would spend the same code again.
      if (!("invite" in asked) || (asked.at === "question" && asked.working)) return;
      const { invite, current, form } = asked;
      state.set({ at: "question", invite, current, form, working: true });
      try {
        await pairWith({ database, local, phoneName }, invite, current);
      } catch (error) {
        console.warn("This phone was not paired.", error);
        const now = state.get();
        const [reason, again] = [pairingProblem(error), !isCodeOver(error)];
        state.set("form" in now && now.form
          ? { ...now.form, link: again ? invite.link : undefined, error: reason }
          : { at: "failed", reason, again, invite, current: readPairing(local) });
        return;
      }
      await openAnew();
    },
    dismiss: async () => {
      const now = state.get();
      if ("form" in now && now.form) state.set(now.form);
      else await open();
    }
  };
};
