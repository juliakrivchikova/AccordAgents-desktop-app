/** The list of chats and its search: sections and rows, pins, pull to refresh. */
import { eventually } from "../phone-browser.mjs";

export function chats(page, { goToChats, shows, screen, closeLayer }) {
  page.teach({
    /** A chat's row in the list and in the search: its title stands before the time, its last words after. */
    chatRows: (see, root) => see.all("button", root).flatMap((node) => {
      const time = see.one("time", node);
      if (!time) return [];
      const beside = (start) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        range[start ? "setStartAfter" : "setEndBefore"](time);
        return range.toString().replace(/\s+/g, " ").trim();
      };
      // One that means something has a name; any other picture is one too many here.
      const signs = see.all("[role=img], [role=status], img", node).map((sign) => ({ Running: "running", "Waiting for you": "waiting", Unread: "unread", "Urgent alert": "urgent" })[see.name(sign)] ?? (see.name(sign) || "a picture"));
      // The one that waits for her first of all: what it asks stands over its title.
      const above = see.aboveSections(node);
      return [{ node, title: beside(above), last: beside(!above), time: see.words(time), mark: signs.join(" and ") || "none" }];
    }),
    /** Whether a row stands over all sections, in none of them. */
    aboveSections: (see, node) => {
      const head = see.one("button[aria-expanded]", see.front());
      return Boolean(head && node.compareDocumentPosition(head) & Node.DOCUMENT_POSITION_FOLLOWING);
    },
    /** A chat's row in a section, where a long press on it offers something; else the one over them. */
    chatRow: (see, title) => {
      const rows = see.chatRows(see.front()).filter((row) => row.title === title);
      return (rows.find(({ node }) => !see.aboveSections(node)) ?? rows[0])?.node;
    },
    sectionTitle: (see, name) => see.all("button[aria-expanded]", see.front()).find((node) => see.pieces(node)[0] === name)
  });
  const openActions = () => page.run((see) => {
    const sheet = see.layer();
    return sheet && see.all("button", sheet).map((node) => see.name(node)).filter((name) => !["Close", "Cancel"].includes(name));
  });
  const firstRow = () => page.locate((see) => see.chatRows(see.front())[0]?.node);

  return {
    /** Opens a chat by its title, from wherever the phone is, and waits until it is read or cannot be. `{ read: false }`: only until it is in front. */
    async openChat(title, { read = true } = {}) {
      if (await screen() !== "search") await goToChats();
      await page.tap((see, name) => see.chatRow(name), title);
      await shows("chat");
      await eventually(async () => {
        // One that waits for her opens with its first request over it: put aside, that waits above the composer.
        if (await page.run((see) => see.covered())) await closeLayer();
        await page.run((see, name) => {
          const heading = see.words(see.one("h1", see.front()));
          if (heading !== name) throw new Error(`the chat is headed "${heading}"`);
        }, title);
      });
      if (read) await eventually(() => page.run((see) => { if (!see.chatDrawn()) throw new Error("the chat is still being read"); }));
    },
    chats: {
      /** Sections as they stand, each with its rows, first what stands over them all, under no name: `mark` is all the signs beside it: "running", "waiting", "unread", "urgent" or "none". What was found stands under projects that do not fold. */
      sections: () => page.run((see) => {
        const rows = (root) => see.chatRows(root).map(({ node, ...row }) => row);
        const folding = see.all("button[aria-expanded]", see.front()).map((head) => {
          const [name, count = ""] = see.pieces(head);
          const folded = head.getAttribute("aria-expanded") === "false";
          return { name, folded, count, chats: folded ? [] : rows(document.getElementById(head.getAttribute("aria-controls"))) };
        });
        const found = see.all("section", see.front()).map((part) => ({ name: see.words(see.one("h2", part)), folded: false, count: "", chats: rows(part) }));
        const above = see.chatRows(see.front()).filter(({ node }) => see.aboveSections(node)).map(({ node, ...row }) => row);
        return [...(above.length ? [{ name: "", folded: false, count: "", chats: above }] : []), ...folding, ...found];
      }),
      fold: (section) => page.tap((see, name) => see.sectionTitle(name), section),
      canSearch: () => page.run((see) => Boolean(see.control("Search chats", see.front()))),
      async search(words) {
        if (await screen() !== "search") {
          await page.tap((see) => see.control("Search chats", see.front()));
          await shows("search");
        }
        await page.write(words, (see) => see.field("Search chats", see.front()));
      },
      async stopSearching() {
        await page.tap((see) => see.control("Cancel", see.front()));
        await shows("chats");
      },
      /** What a long press on a chat offers; `act` then takes one, or "Cancel". */
      async actionsOf(title) {
        await page.press((see, name) => see.chatRow(name), title);
        return eventually(async () => {
          const offers = await openActions();
          if (!offers) throw new Error("the long press opened nothing");
          return offers;
        });
      },
      async act(label) {
        await page.tap((see, name) => see.control(name, see.layer()), label);
        await eventually(async () => { if (await openActions()) throw new Error(`"${label}" left the sheet open`); });
      },
      /** Pulls the list down from its top until it asks for a refresh. */
      pull: async () => page.touch(await firstRow(), { move: { y: 260 } }),
      /** A finger put on a chat that moves, and only then rests there: a scroll, however long it lasts. */
      async drag(title, points) {
        await page.touch(await page.locate((see, name) => see.chatRow(name), title), { move: { y: points }, restMs: 700 });
      },
      /** What a long press opened, by its offers; undefined while nothing is open. */
      openActions,
      /** Whether a folded section says that something new is inside. */
      newsIn: (section) => page.run((see, name) => see.all("[role=img]", see.sectionTitle(name)).some((node) => see.name(node) === "Unread"), section),
      /** Whether a tap on a section's name would fold or unfold it. */
      canFold: (section) => page.run((see, name) => Boolean(see.sectionTitle(name)), section),
      /** What stands where the chats would be, when none is there. */
      note: () => page.run((see) => (see.chatRows(see.front()).length ? "" : see.words(see.one("h2", see.front())?.parentElement))),
      /** Whether the list, or the open chat, shows that it is being read again. */
      refreshing: () => page.run((see) => see.all("[role=status]", see.front()).some((node) => ["Refreshing", "Looking for new messages"].includes(see.name(node)))),
      /** The offer of alerts over the list, or why there are none here; "" while it has nothing to say. */
      alertsOffer: () => page.run((see) => see.all("button, p", see.front()).map((node) => see.words(node)).find((said) => /^(Enable message alerts|Alerts )/.test(said)) ?? ""),
      turnAlertsOn: () => page.tap((see) => see.control("Enable message alerts", see.front()))
    }
  };
}
