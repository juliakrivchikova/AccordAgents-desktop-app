/** Which screen is in front, the ways between them, a start of the app, and pairing. */
import { setTimeout as sleep } from "node:timers/promises";
import { eventually } from "../phone-browser.mjs";
import { aroundApp } from "./aroundApp.mjs";

/** The app takes a second tap at one spot within 350 ms and 44 points for the rest of a double one, and does nothing. */
const DOUBLE_TAP_MS = 400;
const SAME_SPOT = 44;

/** Taps at one spot one after the other, as a person who means both. `atOnce` is the finger that taps twice. */
const paceTaps = (page) => {
  const { touch } = page;
  let last;
  page.touch = async (at, { atOnce = false, ...how } = {}) => {
    const rest = last && !atOnce && Math.hypot(at.x - last.x, at.y - last.y) < SAME_SPOT ? last.until - Date.now() : 0;
    if (rest > 0) await sleep(rest);
    await touch(at, how);
    last = { ...at, until: Date.now() + DOUBLE_TAP_MS };
  };
};

export function launch(page, place) {
  const around = aroundApp(page, place);
  paceTaps(page);

  page.teach({
    /** The screen in front. The ones under it and one that is leaving are closed to a finger and to a screen reader; under a sheet all are, and it is the last. Without screens (not paired yet) it is all there is. */
    front: (see) => see.one("section:not([inert], [inert] *, [role=dialog] *)") ?? see.all("section:not(section *, [role=dialog] *)").at(-1) ?? document.body,
    /** The sheet, menu or picture that lies over it; one that is leaving is not there any more. */
    layer: (see) => see.one("[role=dialog]:not([inert] *), [role=menu]:not([inert] *)"),
    /** Whether a sheet lies over it, from its first moment, before it can be seen. */
    covered: () => Boolean(document.querySelector("[role=dialog]:not([inert] *)")),
    /** What a screen reader reads on a thing one after the other: its texts, each by itself. */
    pieces: (see, node) => {
      const found = [];
      for (const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); walk.nextNode();) {
        const said = walk.currentNode.data.replace(/\s+/g, " ").trim();
        const at = walk.currentNode.parentElement;
        if (said && see.shown(at) && !at.closest("[aria-hidden=true]")) found.push(said);
      }
      return found;
    },
    /** A field by its label. */
    field: (see, label, ...scope) => see.all("input, textarea", ...scope).find((node) => node.getAttribute("aria-label") === label || [...node.labels].some((one) => one.textContent.trim() === label))
  });

  /** "new chat", "chats", "search", "settings", "chat", "inside a chat" (a thread, a member's session, the Accord), "live reply", "picture", "document" or "pairing"; "a screen that failed" where the app could not draw it. */
  const screen = () => page.run((see) => {
    const front = see.front();
    if (see.words(see.one("h1", front)) === "Something went wrong") return "a screen that failed";
    const inside = { Thread: "inside a chat", Session: "inside a chat", Accord: "inside a chat" };
    // Only two things over a chat are read like a screen: a reply as it is written, and a picture.
    const over = see.layer();
    if (over && /^(Writing…|Done|Stopped|Error)/.test(see.words(see.one("h2 [role=status]", over)))) return "live reply";
    if (over && !see.one("h2", over) && see.one("img", over)) return "picture";
    const name = front.getAttribute("aria-label");
    return name ? inside[name] ?? name.toLowerCase() : "nothing yet";
  });

  const shows = (wanted) => eventually(async () => {
    const at = await screen();
    if (at !== wanted) throw new Error(`the phone is on "${at}", not on "${wanted}"`);
  });
  /**
   * Taps a thing and waits until it is `over`: until that did what it is for.
   * The app moves some things by itself, also from under her finger: she taps
   * such a one where it is now. One that stands under her finger and does
   * nothing is not tapped again, and fails.
   */
  const tapUntil = (over, find, ...args) => {
    let before;
    let tapped = null;
    return eventually(async () => {
      const at = await page.run(`(see, last, ...given) => {
        if ((${over})(see, ...given)) return { over: true };
        const node = (${find})(see, ...given);
        const box = node?.getBoundingClientRect();
        const under = last && box && last.x >= box.left && last.x <= box.right && last.y >= box.top && last.y <= box.bottom;
        return under ? { why: "a tap on it does nothing" } : see.spot(node);
      }`, tapped, ...args);
      if (at.over) return;
      const settled = !at.why && !at.hadToScroll && at.x === before?.x && at.y === before?.y;
      before = at;
      if (settled) {
        tapped = at;
        await page.touch(at);
      }
      throw new Error(`no finger could do this: ${at.why || (settled ? "it was just tapped" : "it kept moving")}. ${JSON.stringify(args)} by ${find}`);
    });
  };
  /** What lies over the screen goes, by its own X; a menu has none and goes by a tap beside it. */
  const closeLayer = async () => {
    const beside = await page.run((see) => {
      const menu = see.layer()?.getAttribute("role") === "menu" && see.layer().getBoundingClientRect();
      return menu && { x: innerWidth / 2, y: menu.bottom + 24 < innerHeight ? menu.bottom + 24 : menu.top - 24 };
    });
    if (beside) {
      await page.touch(beside);
      return eventually(() => page.run((see) => { if (see.layer()) throw new Error("it is still open"); }));
    }
    // A sheet that comes in is there before its X can be seen; one that grew under the finger took its X away from it.
    await tapUntil((see) => !see.covered() && !see.layer(), (see) => see.control("Close", see.layer()));
  };
  /**
   * The sheet of a request she is at. It stays open while she picks and
   * writes; before she does anything else she puts it aside, which answers
   * nothing and keeps what she did.
   */
  const request = {
    isLeft: false,
    async aside() {
      if (!request.isLeft) return;
      request.isLeft = false;
      if (await page.run((see) => see.layer()?.getAttribute("role") === "dialog")) await closeLayer();
    }
  };
  const { locate } = page;
  page.locate = async (...what) => {
    await request.aside();
    return locate(...what);
  };
  /** Drags the open chat with a finger: down (to older messages) by a positive number of points. */
  const scrollBy = async (points) => {
    const { x, y } = await page.run((see) => {
      const box = see.surface().getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    // The finger rests before it is lifted: a tap on messages that still coast only stops them, and presses nothing.
    await page.touch({ x, y }, { move: { y: points }, restMs: 150 });
  };
  /** A tap on what stands further up or down, scrolled to with a finger: a chat opened at a message takes any other move of its list back. */
  const tapThere = async (find, ...args) => {
    await eventually(async () => {
      const away = await page.run(`(see, ...given) => see.outOfSight((${find})(see, ...given))`, ...args);
      if (!away) return;
      await scrollBy(Math.max(-300, Math.min(300, away)));
      throw new Error("it is still out of sight");
    });
    await page.tap(find, ...args);
  };
  const onRoot = () => page.run((see) => Boolean(see.one("nav", see.front())));
  const toRoot = async (name) => {
    await page.tap((see, called) => see.control(called, see.one("nav", see.front())), name);
    await shows(name.toLowerCase());
  };
  const heading = () => page.run((see) => see.words(see.one("h1", see.front())));
  /** One step back, by the button a person takes there. From Settings, a root itself, that is Chats in the bar. */
  const back = async () => {
    await request.aside();
    if (await page.run((see) => Boolean(see.layer()))) return closeLayer();
    if (await onRoot() && await screen() === "settings") return toRoot("Chats");
    const from = await heading();
    await page.tap((see) => see.control({ match: "^(Back|Cancel)$" }, see.front()));
    await eventually(async () => {
      if (await heading() === from) throw new Error(`"${from}" did not go away`);
    });
  };
  /** To the list of chats, from wherever the phone is. */
  const goToChats = async () => {
    await request.aside();
    if (await page.run((see) => Boolean(see.layer()))) await closeLayer();
    while (!await onRoot()) await back();
    await toRoot("Chats");
  };

  /** Into a thread, a member's session or the Accord, or from one session to another: waits until the heading is another one and something of it is drawn. */
  const turnTo = async (wanted, tap) => {
    const from = `${await screen()}: ${await heading()}`;
    await tap();
    await shows(wanted);
    await eventually(async () => {
      if (`${await screen()}: ${await heading()}` === from) throw new Error(`"${from}" did not go away`);
      if (!await page.run((see) => see.chatDrawn())) throw new Error("it is still being read");
    });
  };
  /** The yes of the question is the first of its two buttons. */
  const yes = (see) => (/\?$/.test(see.words(see.one("h1", see.front()))) ? see.one("button", see.front()) : undefined);

  return {
    ...around, screen, shows, turnTo, back, goToChats, closeLayer, scrollBy, tapThere, tapUntil, request,
    /** All the words on the screen: only to say that something is not there. */
    words: () => page.run((see) => [see.front(), ...see.all("[role=dialog], [role=menu], [role=status]")].map((node) => see.words(node)).join(" ")),
    async openSettings() {
      if (!await onRoot()) await goToChats();
      await toRoot("Settings");
    },
    /** Closed and opened again from the Home Screen: nothing it held in memory is left. It starts on its chats. What she did last is on the disk by then: no hand is as fast. */
    async relaunch(startsOn = "chats") {
      await page.run(async (see, app) => {
        // Closed already: a blank page has no disk of the app.
        if (location.origin !== app) return;
        const found = (await indexedDB.databases()).map(({ name }) => name);
        await Promise.all(found.map((name) => new Promise((resolve, reject) => {
          const opening = indexedDB.open(name);
          opening.onerror = () => reject(opening.error);
          opening.onsuccess = () => {
            const base = opening.result;
            const waiting = base.transaction([...base.objectStoreNames], "readwrite");
            waiting.oncomplete = () => resolve(base.close());
          };
        })));
      }, new URL(around.home).origin);
      await page.startAt(around.home);
      await shows(startsOn);
    },

    machines: {
      /** The app opens on it: on the card, wherever she was. */
      async tapNotification() {
        await around.machines.tapNotification();
        await eventually(() => page.run((see) => { if (see.layer()?.getAttribute("role") !== "dialog") throw new Error("the notification opens nothing"); }));
      }
    },

    pairing: {
      ...around.pairing,
      /** What it asks before it pairs, or undefined. */
      question: () => page.run((see) => (/\?$/.test(see.words(see.one("h1", see.front()))) ? see.words(see.front()) : undefined)),
      /** Says yes to it and waits until the app stands there and has read. */
      async accept() {
        await page.tap(yes);
        await eventually(() => page.run((see) => {
          if (see.front().getAttribute("aria-label") === "Pairing" || !(see.chatRows(see.front()).length || see.chatDrawn())) throw new Error("the phone has not read the chats yet");
        }));
      },
      answer: (label) => page.tap((see, name) => see.control(name, see.front()), label),
      /** Two taps on its yes, one right after the other, as an impatient finger gives them. */
      async acceptTwice() {
        const at = await page.locate(yes);
        await page.touch(at);
        await page.touch(at, { atOnce: true });
      },
      /** On a phone that is not paired: the link typed in, or the code its camera sees. */
      async paste(link) {
        await page.write(link, (see) => see.field("Pairing link", see.front()));
        await page.tap((see) => see.control("Pair this device", see.front()));
      },
      scan: () => page.tap((see) => see.control("Scan QR code", see.front())),
      /** What stands in place of the app: why it is not paired or a code did not do, else how to pair it. "" on a phone that is. */
      note: () => page.run((see) => {
        const front = see.front();
        if (front.getAttribute("aria-label") !== "Pairing") return "";
        return see.all("[role=alert]", front).map((node) => see.words(node)).join(" ") || see.words(see.one("p", front));
      })
    }
  };
}
