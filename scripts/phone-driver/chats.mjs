/** The list of chats: its sections and rows, search, pins, pull to refresh. */
import { eventually, stays } from "../phone-browser.mjs";

export function chats(page, { goToChats, shows, pairing }) {
  page.teach({
    chatRow: (see, title) => see.all("#chat-list .mobile-chat-row").find((row) => see.words(row.querySelector("strong")) === title),
    sectionTitle: (see, name) => see.all("#chat-list .mobile-chat-group-title").find((node) => see.words(node.querySelector(".mobile-chat-group-name")) === name)
  });
  const longPress = async (title) => {
    await page.press((see, name) => see.chatRow(name), title);
    await eventually(() => page.run((see) => { if (!see.one("#chat-actions-sheet")) throw new Error("the long press opened nothing"); }));
    await stays(450, "a tap in the first 400 ms is taken for the finger of the long press being lifted", () => undefined);
  };

  return {
    /** Opens a chat by its title, from wherever the phone is, and waits until it is read or cannot be. `{ read: false }`: only until it is in front. */
    async openChat(title, { read = true } = {}) {
      await goToChats();
      const written = await eventually(() => page.run((see, name) => see.words(see.chatRow(name).querySelector(".mobile-chat-snippet")) !== "No messages yet", title));
      await page.tap((see, name) => see.chatRow(name), title);
      await shows("chat");
      await eventually(() => page.run((see, name) => {
        const heading = see.words(document.querySelector("#chat-title"));
        if (heading !== name) throw new Error(`the chat is headed "${heading}"`);
      }, title));
      // "Synced" stands there before the first answer has come: a chat with something said in it is read once that is drawn.
      if (read) await eventually(() => page.run((see, some) => {
        if (!see.connection() || (some && !see.one("#message-list > *"))) throw new Error("the chat is still being read");
      }, written));
    },
    chats: {
      /** Sections as they stand, each with its rows: `mark` is "running", "waiting", "unread" or "none". */
      sections: () => page.run((see) => see.all("#chat-list .mobile-chat-group-title").map((head) => {
        const group = head.nextElementSibling;
        return {
          name: see.words(head.querySelector(".mobile-chat-group-name")), folded: head.getAttribute("aria-expanded") === "false",
          count: see.words(head.querySelector(".mobile-chat-group-count")),
          chats: group?.matches(".mobile-chat-group") ? see.all(".mobile-chat-row", group).map((row) => ({
            title: see.words(row.querySelector("strong")), mark: row.dataset.mark, last: see.words(row.querySelector(".mobile-chat-snippet")),
            time: see.words(row.querySelector(".mobile-chat-time"))
          })) : []
        };
      })),
      fold: (section) => page.tap((see, name) => see.sectionTitle(name), section),
      canSearch: () => page.run((see) => Boolean(see.one("#chat-search-toggle"))),
      async search(words) {
        await page.tap((see) => see.one("#chat-search-input") || see.control("Search chats"));
        await page.write(words, (see) => see.one("#chat-search-input"));
      },
      stopSearching: () => page.tap((see) => see.one("#chat-search-close")),
      /** What a long press on a chat offers; `act` then takes one, or "Cancel". */
      async actionsOf(title) {
        await longPress(title);
        return page.run((see) => see.all("#chat-actions-sheet .chat-actions-row").map((node) => see.words(node)));
      },
      act: (label) => page.tap((see, name) => see.control(name, document.querySelector("#chat-actions-sheet")), label),
      /** Pulls the list down from its top until it asks for a refresh. */
      async pull() {
        const at = await page.locate((see) => see.one("#chat-list .mobile-chat-row"));
        await page.touch(at, { move: { y: 260 } });
      },
      /** A finger put on a chat that moves, and only then rests there: a scroll, however long it lasts. */
      async drag(title, points) {
        await page.touch(await page.locate((see, name) => see.chatRow(name), title), { move: { y: points }, restMs: 700 });
      },
      /** What a long press opened, by its offers; undefined while nothing is open. */
      openActions: () => page.run((see) => (see.one("#chat-actions-sheet") ? see.all("#chat-actions-sheet .chat-actions-row").map((node) => see.words(node)) : undefined)),
      /** Whether a folded section says that something new is inside. */
      newsIn: (section) => page.run((see, name) => Boolean(see.one(".mobile-unread-dot", see.sectionTitle(name))), section),
      /** Whether a tap on a section's name would fold or unfold it. */
      canFold: (section) => page.run((see, name) => see.sectionTitle(name).matches("button"), section),
      /** What stands where the chats would be, when none is there. */
      note: () => pairing.note(),
      /** Whether the list, or the open chat, shows that it is being read again. */
      refreshing: () => page.run((see) => Boolean(see.one(".pull-refresh.is-refreshing"))),
      /** What the list says about message alerts, or "". */
      alertsOffer: () => page.run((see) => see.words(see.one("#enable-alerts"))),
      turnAlertsOn: () => page.tap((see) => see.one("#enable-alerts"))
    }
  };
}
