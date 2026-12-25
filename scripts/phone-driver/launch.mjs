/** Opening and leaving the app, its signal, pairing, a tapped notification; and which screen is in front. */
import { eventually } from "../phone-browser.mjs";

export function launch(page, { site }) {
  const home = `${site}/`;
  let otherApp;

  /** "new chat", "chats", "settings", "chat", "inside a chat" (a thread, a member's session, the Accord), "live reply", "document" or "picture". */
  const screen = () => page.run((see) => {
    const over = { "#new-chat-screen": "new chat", "#image-viewer": "picture", "#artifact-view": "document", "#stream-view": "live reply" };
    const top = Object.keys(over).find((selector) => see.one(selector));
    if (top) return over[top];
    const active = document.querySelector(".mobile-screen.is-active").id;
    if (active !== "timeline-screen") return active.replace("-screen", "");
    return see.one("#back-to-timeline") ? "inside a chat" : "chat";
  });

  const BACK = { "new chat": "Chats", chat: "Back to chats", "inside a chat": { match: "^Back( to the chat)?$" }, "live reply": "Back to the chat", document: "Back to the chat", picture: "Close picture", settings: "Chats" };
  const shows = (wanted) => eventually(async () => {
    const at = await screen();
    if (at !== wanted) throw new Error(`the phone is on "${at}", not on "${wanted}"`);
  });
  /** Into a thread, a member's session or the Accord, or out of one: the heading changes before the messages do, so it waits for both. */
  const turnTo = async (wanted, tap) => {
    // "Reply in thread" is what tells a lone message in its thread from the same one in its chat.
    const drawn = async () => String(await page.run((see) => [
      ...see.all("#message-list > .message-row").map((row) => row.dataset.rowKey || row.dataset.threadRoot), Boolean(see.one("#thread-reply-action"))
    ]));
    const before = await drawn();
    await tap();
    await shows(wanted);
    await eventually(async () => { if (await drawn() === before) throw new Error("the messages of the screen before still stand there"); });
  };
  /** One step back, by the control a person takes there. */
  const back = async () => {
    const from = await screen();
    const tap = () => page.tap((see, at, name) => {
      const over = { "new chat": "#new-chat-screen", picture: "#image-viewer", document: "#artifact-view", "live reply": "#stream-view", settings: "#home-dock" }[at];
      return see.control(name, over ? document.querySelector(over) : document.querySelector(".mobile-chat-header"));
    }, from, BACK[from]);
    if (from === "inside a chat") return turnTo("chat", tap);
    await tap();
    await eventually(async () => {
      if (await screen() === from) throw new Error(`"${from}" did not go away`);
    });
  };

  return {
    home, screen, shows, turnTo, back,
    /** All the words on the screen: only to say that something is not there. */
    words: () => page.run((see) => see.words(document.body)),
    /** To the list of chats, from wherever the phone is. */
    async goToChats() {
      while (await screen() !== "chats") await back();
    },
    async openSettings() {
      await page.tap((see) => see.control("Settings", document.querySelector("#home-dock")));
      await shows("settings");
    },
    /** Closed and opened again from the Home Screen: nothing it held in memory is left. A paired phone starts on New chat, one that is not on its chats. */
    async relaunch(startsOn = "new chat") {
      await page.startAt(home);
      await shows(startsOn);
    },
    /** The phone ended the app behind her back and opens it again at the address it was left at. */
    reopen: async () => page.startAt(await page.run(() => location.href)),
    /** Another app comes in front, the phone's own app is hidden behind it. */
    async putAway() {
      await page.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
      otherApp = (await page.cdp.send("Target.createTarget", { url: "about:blank" })).targetId;
      await eventually(() => page.run(() => { if (!document.hidden) throw new Error("the app is still in front"); }));
    },
    async comeBack() {
      await page.cdp.send("Target.closeTarget", { targetId: otherApp });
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
      /** What it asks before it pairs, or undefined. */
      question: () => page.run((see) => (see.one(".pairing-confirm") ? see.words(see.one(".pairing-confirm")) : undefined)),
      /** Says yes to it and waits for the chats. */
      async accept() {
        await page.tap((see) => (see.one(".pairing-confirm") ? see.one("#chat-list .pairing-submit") : undefined));
        await eventually(() => page.run((see) => {
          if (see.one(".pairing-confirm") || !see.one("#chat-list .mobile-chat-row, #chat-list .mobile-empty")) throw new Error("the phone has not read the chats yet");
        }));
      },
      answer: (label) => page.tap((see, name) => see.control(name, document.querySelector("#chat-list")), label),
      /** Two taps on its yes, one right after the other, as an impatient finger gives them. */
      async acceptTwice() {
        const yes = await page.locate((see) => (see.one(".pairing-confirm") ? see.one("#chat-list .pairing-submit") : undefined));
        await page.touch(yes);
        await page.touch(yes);
      },
      /** On a phone that is not paired: the link typed in, or the code its camera sees. */
      async paste(link) {
        await page.write(link, (see) => see.one(".pairing-input"));
        await page.tap((see) => see.control("Pair this device"));
      },
      scan: () => page.tap((see) => see.control("Scan QR code")),
      /** The address the app stands at: what a screenshot or a share sheet would give away. */
      address: () => page.run(() => location.href),
      /** What stands where the chats would be: not paired, removed from the server, no chats. */
      note: () => page.run((see) => see.words(see.one("#chat-list .mobile-empty")))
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
    }
  };
}
