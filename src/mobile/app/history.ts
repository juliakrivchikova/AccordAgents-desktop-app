import { createStore, keepSame, type ReadableStore } from "../data/store";
import { placeKey, readStart, type OpenLayer, type Place, type Where } from "./places";

export interface Shown extends Where {
  /** iOS moved the picture itself (its swipe), so nothing of ours moves it again. */
  still: boolean;
}

export interface Nav {
  where: ReadableStore<Shown>;
  /** To a place over the present one, or to look elsewhere in the present one itself. What lies over the present one closes. */
  go(place: Place): void;
  /** Opens a sheet, a menu or a picture over the present place. */
  show(layer: OpenLayer): void;
  /** Takes the top off: a layer first, then a place. */
  back(): void;
  /** Closes everything that lies over the present place. */
  close(): void;
  /** Another place instead of the present one: Back does not return to it. */
  replace(place: Place): void;
  /** She has seen the message the place was opened at: another way to it leads there again. */
  landed(): void;
  /** As a start does: the root, then these over it. A tab names its own root. */
  open(places: readonly Place[], root?: Place): void;
  /** A phone that was paired just now begins here, and this is its root from now on. `pairedAt` names the pairing: no entry of another one opens a place again. */
  startFrom(root: Place, pairedAt: string | undefined): void;
}

/** The app itself leads on to where a message stands: what lies over the screen, the request a notification opened, lies over the next one too. */
export const leadOn = (nav: Nav, lead: () => void): void => {
  const { layers } = nav.where.get();
  lead();
  layers.forEach(nav.show);
};

const depthOf = ({ places, layers }: Where): number => places.length + layers.length;

const upTo = ({ places, layers }: Where, depth: number): Where =>
  ({ places: places.slice(0, depth), layers: layers.slice(0, Math.max(0, depth - places.length)) });

const sharedDepth = (one: Where, other: Where): number => {
  const others = [...other.places, ...other.layers];
  const differs = [...one.places, ...one.layers].findIndex((step, index) => keepSame<unknown>(step, others[index]) !== step);
  return differs < 0 ? depthOf(one) : differs;
};

/** The one chat of a one-chat phone is its root, and a notification names it again. */
const from = (root: Place, { places, layers }: Where = { places: [], layers: [] }): Where =>
  ({ places: places[0] && placeKey(places[0]) === placeKey(root) ? places : [root, ...places], layers });

const whereIn = (state: unknown, pairedAt: string | undefined): Where | undefined => {
  const kept = state as { where?: Where; pairedAt?: string } | null;
  return kept?.where?.places?.length && kept.pairedAt === pairedAt ? kept.where : undefined;
};

interface NavOptions {
  /** The pairing the entries belong to: those of an earlier one open nothing. */
  pairedAt?: string;
  /** A page that was loaded anew opens what stood on it before, under the same root. */
  goesOn?: boolean;
}

/**
 * Where she is, with one entry of the browser's history for every place and
 * layer: Back of the phone, iOS's swipe and our own buttons are one thing.
 * Every entry holds the whole way to it, so one that is reached again, also
 * forward, opens properly.
 *
 * The screen changes at once and the browser's entries follow: `history.go`
 * answers later, and a tap must not wait for it.
 */
export const createNav = (browser: Window, firstRoot: Place, { pairedAt: firstPairedAt, goesOn = true }: NavOptions = {}): Nav => {
  let root = firstRoot;
  let pairedAt = firstPairedAt;
  const start = readStart(browser.location.href);
  const left = whereIn(browser.history.state, pairedAt);
  const restored = goesOn && left && !start.way && placeKey(left.places[0]!) === placeKey(root) ? left : undefined;
  const where = createStore<Shown>({ ...restored ?? from(root, start.way), still: false });
  let entry = left ?? upTo(where.get(), 1);
  let travelling = false;

  const write = (how: "pushState" | "replaceState", next: Where): void => {
    // She writes there as she comes, not when the entry is reached again.
    const places = next.places.map((place) => place.kind === "chat" && place.compose ? { ...place, compose: undefined } : place);
    browser.history[how]({ where: { ...next, places }, pairedAt }, "");
    entry = next;
  };

  const settle = (): void => {
    if (travelling) return;
    const { places, layers } = where.get();
    const goal = { places, layers };
    const shared = sharedDepth(entry, goal);
    const landing = Math.min(shared + 1, depthOf(goal));
    if (depthOf(entry) > landing) {
      travelling = true;
      browser.history.go(landing - depthOf(entry));
      return;
    }
    if (shared < depthOf(entry)) write("replaceState", upTo(goal, landing));
    while (depthOf(entry) < depthOf(goal)) write("pushState", upTo(goal, depthOf(entry) + 1));
  };

  const move = (next: Where): void => {
    where.set(keepSame(where.get(), { ...next, still: false }));
    // What one tap does in several steps is one way for the browser.
    queueMicrotask(settle);
  };

  browser.addEventListener("popstate", (event) => {
    if (!event.state) return;
    const reached = whereIn(event.state, pairedAt);
    if (reached) entry = reached;
    // Of a pairing that is no more: its chats are on another server.
    else write("replaceState", from(root));
    if (travelling) {
      travelling = false;
      settle();
      return;
    }
    where.set(keepSame(where.get(), { ...entry, still: event.hasUAVisualTransition }));
  });

  browser.history.replaceState({ where: entry, pairedAt }, "", start.address);
  settle();

  const present = (): Where => where.get();
  const replace = (place: Place): void => move({ places: [...present().places.slice(0, -1), place], layers: [] });
  return {
    where,
    go: (place) => {
      const { places } = present();
      if (placeKey(places.at(-1)!) === placeKey(place)) replace(place);
      else move({ places: [...places, place], layers: [] });
    },
    show: (layer) => move({ places: present().places, layers: [...present().layers, layer] }),
    back: () => {
      const depth = depthOf(present());
      if (depth > 1) move(upTo(present(), depth - 1));
    },
    close: () => move({ places: present().places, layers: [] }),
    replace,
    landed: () => {
      const { places, layers } = present();
      const place = places.at(-1)!;
      if ("messageId" in place && place.messageId) move({ places: [...places.slice(0, -1), { ...place, messageId: undefined }], layers });
    },
    open: (places, at = root) => move(from(at, { places, layers: [] })),
    startFrom: (place, since) => {
      root = place;
      pairedAt = since;
      move(from(root));
    }
  };
};
