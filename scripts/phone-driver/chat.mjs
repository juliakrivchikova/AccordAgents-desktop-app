/** An open chat: its header, its messages, a thread, a reply read as it is written, pictures. */
import { eventually } from "../phone-browser.mjs";

export function chat(page, { shows, turnTo, back }) {
  page.teach({
    connection: (see) => see.words(see.one("#connection-state")),
    /** The newest message that says this. */
    message: (see, words) => see.all("#message-list > .message-row").findLast((row) => see.words(row).includes(words)),
    /** How strongly it is drawn: a row on its way is faded. */
    strength: (see, node) => {
      let strength = 1;
      for (let at = node; at; at = at.parentElement) strength *= Number(getComputedStyle(at).opacity);
      return strength;
    },
    readMessage: (see, row) => {
      const content = see.one(".message-content", row);
      const stop = see.one(".message-stop", row);
      return {
        from: { you: "me", agent: "member", system: "app" }[row.dataset.author] || row.dataset.author || "app",
        who: see.words(row.querySelector(".message-handle")),
        // A card (a note, a launch) has no text of a message: all it says is its words.
        words: content ? see.words(content) : row.querySelector(".message-content") ? "" : see.words(row),
        mark: see.words(see.one(".message-status", row)),
        faded: see.strength(row.querySelector(".message-bubble, .message-copy") || row) < 0.95,
        running: row.dataset.status === "Running",
        ...(stop ? { stop: see.words(stop) } : {}),
        ...(see.one(".thread-chip", row) ? { replies: see.words(see.one(".thread-chip", row)) } : {}),
        ...(see.one(".message-image", row) ? { pictures: see.all(".message-image[data-state=ready]", row).length } : {}),
        ...(see.one(".message-file-chip", row) ? { attached: see.all(".message-file-chip", row).map((node) => see.words(node)) } : {})
      };
    }
  });

  return {
    chat: {
      title: () => page.run((see) => see.words(see.one("#chat-title"))),
      /** How the phone stands with the server, under the title: "Synced", "Not connected", "Archived"... */
      connection: () => page.run((see) => see.connection()),
      /**
       * The messages as they stand, oldest first: `from` me, member or app,
       * `who` as named there, `words`, `mark` (its time, or what became of
       * it), `faded` while on its way, `running`; and what only some have:
       * `stop` (its Stop, as it reads), `replies`, `pictures` drawn, `attached`.
       * What stands over a member's session is not one: sessions.read says it.
       */
      messages: () => page.run((see) => see.all("#message-list > .message-row").filter((row) => !row.querySelector(".member-session-head, .member-task, .member-session-empty")).map((row) => see.readMessage(row))),
      /** The newest one that says this; fails while there is none. */
      message: (words) => page.run((see, text) => {
        const row = see.message(text);
        if (!row) throw new Error(`no message says "${text}"`);
        return see.readMessage(row);
      }, words),
      /** A tap on a message: its thread, in the classic view. */
      openMessage: (words) => turnTo("inside a chat", () =>
        // By its name where it has one: the middle of the words can be a link.
        page.tap((see, text) => see.one(".message-handle", see.message(text)) || see.one(".message-content", see.message(text)), words)),
      /** Opens a thread by the replies said under its message. */
      openReplies: (words) => turnTo("inside a chat", () => page.tap((see, text) => see.one(".thread-chip", see.message(text)), words)),
      /** Offered under a message nobody has answered in its thread. */
      replyInThread: () => page.tap((see) => see.control("Reply in thread")),
      back,
      stopReply: (words) => page.tap((see, text) => see.one(".message-stop", see.message(text)), words),
      /** Opens a reply in progress, to read it as it is written. */
      async openLive(words) {
        await page.tap((see, text) => see.one(".message-content", see.message(text)), words);
        await shows("live reply");
      },
      live: () => page.run((see) => ({ who: see.words(see.one("#stream-label")), state: see.words(see.one("#stream-state")), words: see.words(see.one("#stream-body")), canStop: Boolean(see.one("#stream-stop")) })),
      stopLive: () => page.tap((see) => see.one("#stream-stop")),
      showEarlier: () => page.tap((see) => see.one("#load-earlier")),
      canShowEarlier: () => page.run((see) => Boolean(see.one("#load-earlier"))),
      jumpToLatest: () => page.tap((see) => see.control({ match: "^Jump to latest|^Latest" })),
      /** Drags the messages with a finger: down (to older ones) by a positive number of points. */
      async scroll(points) {
        const { x, y } = await page.run((see) => {
          const box = see.one(".thread-surface").getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        });
        await page.touch({ x, y }, { move: { y: points } });
      },
      /** Whether the end of the chat is in sight. */
      atLatest: () => page.run((see) => {
        const surface = see.one(".thread-surface");
        return surface.scrollHeight - surface.scrollTop - surface.clientHeight < 40;
      }),
      /** Whether the chat keeps to the width of the screen: nothing in it is reached by scrolling sideways. */
      fits: () => page.run((see) => {
        const surface = see.one(".thread-surface");
        return surface.scrollWidth <= surface.clientWidth;
      }),
      /** Whether this message is in sight now. */
      inSight: (words) => page.run((see, text) => {
        const row = see.message(text);
        const box = row?.getBoundingClientRect();
        const surface = see.one(".thread-surface").getBoundingClientRect();
        return Boolean(box) && box.bottom > surface.top + 8 && box.top < surface.bottom - 8;
      }, words),
      /** Whether the chat was opened at this message, and shows which one it is. */
      pointedAt: (words) => page.run((see, text) => Boolean(see.message(text)?.matches(".message-focused")), words),
      async openPicture(words) {
        await page.tap((see, text) => see.one(".message-image[data-state=ready]", see.message(text)), words);
        await shows("picture");
      },
      /** A chip in a message's text or under it (a chat, a member, a document, a file), by what it says. */
      openChip: (words, label) => page.tap((see, text, name) => see.control(name, see.message(text)), words, label),
      /** A phone slow at drawing: every time it writes under a message costs 25 ms, a long chat drawn anew costs seconds. */
      drawSlowly: () => page.run(() => {
        const { get } = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, "format");
        Object.defineProperty(Intl.DateTimeFormat.prototype, "format", { configurable: true, get() {
          const format = get.call(this);
          return (date) => { for (const end = performance.now() + 25; performance.now() < end;); return format(date); };
        } });
      }),
      /** Waits until a message says this. */
      says: (words) => eventually(() => page.run((see, text) => { if (!see.message(text)) throw new Error(`no message says "${text}" yet`); }, words))
    }
  };
}
