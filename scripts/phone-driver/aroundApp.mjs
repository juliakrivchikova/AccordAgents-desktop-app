/**
 * What a phone does to any app, whatever its page is: another app in front,
 * the signal, a full storage, the clock, the clipboard, an address it is
 * opened at, a tapped notification. The drivers of both apps share it.
 */
import { eventually } from "../phone-browser.mjs";

/** A phone slow at drawing: every time it writes under a message costs 25 ms, a long chat drawn anew costs seconds. */
export const drawSlowly = (page) => page.run(() => {
  const { get } = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, "format");
  Object.defineProperty(Intl.DateTimeFormat.prototype, "format", { configurable: true, get() {
    const format = get.call(this);
    return (date) => { for (const end = performance.now() + 25; performance.now() < end;); return format(date); };
  } });
});

export function aroundApp(page, { site }) {
  const home = `${site}/`;
  let otherApp;

  return {
    home,
    /** The phone ended the app behind her back and opens it again at the address it was left at. */
    reopen: async () => page.startAt(await page.run(() => location.href)),
    /** Another app comes in front, the phone's own app is hidden behind it. */
    async putAway() {
      await page.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
      otherApp = (await page.cdp.send("Target.createTarget", { url: "about:blank" })).targetId;
      await eventually(() => page.run(() => { if (!document.hidden) throw new Error("the app is still in front"); }));
    },
    async comeBack() {
      if (otherApp) await page.cdp.send("Target.closeTarget", { targetId: otherApp });
      otherApp = undefined;
      await page.cdp.send("Page.bringToFront");
      await page.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await eventually(() => page.run(() => { if (document.hidden) throw new Error("the app is not in front"); }));
    },
    loseSignal: () => page.connect(false),
    findSignal: () => page.connect(true),
    /** The phone has no room for anything more she writes, and says so in these words, until the function it returns is called. */
    async fillStorage(why) {
      await page.run((see, message) => {
        const { put } = IDBObjectStore.prototype;
        globalThis.freeStorage = () => { IDBObjectStore.prototype.put = put; };
        IDBObjectStore.prototype.put = function (...args) {
          if (this.name === "outbox") throw new Error(message);
          return put.apply(this, args);
        };
      }, why);
      return () => page.run(() => globalThis.freeStorage());
    },
    /** So many minutes pass for the app as it lies there. Only on the clock it measures waits by: a request signed at another time of day is refused. */
    minutesPass: (minutes) => page.run((see, ms) => {
      const now = performance.now.bind(performance);
      performance.now = () => now() + ms;
    }, minutes * 60_000),
    /** It is so many minutes earlier for the app until it is opened again. Only while no server answers it: a request signed at another time of day is refused. */
    earlier: (minutes) => page.run((see, ms) => {
      const Now = Date;
      globalThis.Date = class extends Now {
        constructor(...args) { super(...(args.length ? args : [Now.now() - ms])); }
        static now() { return Now.now() - ms; }
      };
    }, minutes * 60_000),
    clipboard: () => page.run(() => navigator.clipboard.readText()),

    pairing: {
      /** The app opened at the address a pairing code carries. */
      open: (address) => page.startAt(address),
      /** The address the app stands at: what a screenshot or a share sheet would give away. */
      address: () => page.run(() => location.href)
    },

    notifications: {
      /** Taps one about this chat (its id, as the server names it, and what it was about) while the app is open. */
      tap: ({ chat, message, thread } = {}) => page.run((see, target) => {
        navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "accord-open-chat", ...target } }));
      }, { conversationId: chat, messageId: message, threadRootId: thread }),
      /** The same with the app closed: the tap opens it. */
      openApp({ chat, message, thread }) {
        const address = new URL(home);
        for (const [key, value] of Object.entries({ open: chat, message, thread })) if (value) address.searchParams.set(key, value);
        return page.startAt(address.href);
      },
      /** One kept since before Activity was removed from the app, tapped with the app closed. */
      openAppByOldActivity: () => page.startAt(`${home}?tab=activity&list=finished`)
    },

    machines: {
      /** Taps the notification that a machine waits for its start, while the app is open. */
      tapNotification: () => page.run(() => { navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "accord-open-machine-starts" } })); })
    }
  };
}
