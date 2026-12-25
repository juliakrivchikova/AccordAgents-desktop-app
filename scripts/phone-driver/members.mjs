/** The members of a chat without a main session, the menu under a chat's title, and the fork both offer. */
import { eventually } from "../phone-browser.mjs";

export function members(page, { closeLayer }) {
  page.teach({
    membersButton: (see) => see.control({ match: "^(Members|Sessions)\\b" }, see.one("header", see.front())),
    /** Every member of the opened list has its fork, and that names it: its line is all that stands with it and with no other. */
    memberRows: (see) => see.all("button", see.layer()).filter((node) => /^Fork to new chat: /.test(see.name(node))).map((fork) => {
      let row = fork;
      while (!see.one("h2", row.parentElement) && see.all("button", row.parentElement).filter((node) => /^Fork to new chat: /.test(see.name(node))).length === 1) row = row.parentElement;
      const name = see.name(fork).replace("Fork to new chat: ", "");
      return { row, fork, name, stop: see.control({ match: `^Stop ${name}$` }, row) };
    }),
    memberRow: (see, name) => see.memberRows().find((row) => row.name === name),
    titleButton: (see) => see.one("h1 button", see.front()),
    menuItems: (see) => see.all("[role=menuitem]", see.layer()).map((node) => {
      const [label, ...about] = see.pieces(node);
      return { node, label, about: about.join(" "), off: node.disabled };
    }),
    /** The fork that is open: an item of the title's menu, or a button under a member's line with its words beside it. */
    forkItem: (see) => {
      if (!see.layer()) return undefined;
      const item = see.menuItems().find(({ label }) => label === "Fork to new chat");
      if (item) return item;
      const node = see.control("Fork to new chat", see.layer());
      return node && { node, label: see.words(node), about: see.words(node.nextElementSibling), off: node.disabled };
    }
  });
  const isOpen = () => page.run((see) => Boolean(see.layer()));

  return {
    members: {
      /** What the header says of them before they are opened: "Members, 3". */
      button: () => page.run((see) => (see.membersButton() ? see.name(see.membersButton()) : undefined)),
      open: () => page.tap((see) => see.membersButton()),
      /** Everyone in the chat, as the opened list has them; undefined while it is closed. */
      list: () => page.run((see) => (see.layer() ? see.memberRows().map(({ row, fork, name, stop }) => {
        // Its line ends with its role and program and, after the last comma, where it runs.
        const [, ...said] = see.pieces(row).slice(0, see.pieces(row).indexOf("Stop") >= 0 ? see.pieces(row).indexOf("Stop") : undefined);
        const about = said.at(-1) ?? "";
        const status = said.slice(0, -1).join(" ");
        return { name, role: about.replace(/, [^,]*$/, ""), where: about.split(", ").at(-1), status, running: status === "Running", canStop: Boolean(stop && !stop.disabled), canFork: Boolean(fork) };
      }) : undefined)),
      /** A tap on one: the chat at its reply in progress, or at its last message. */
      openOne: (name) => page.tap((see, title) => see.one("button", see.memberRow(title)?.row), name),
      stop: (name) => page.tap((see, title) => see.memberRow(title)?.stop, name),
      /** The small action on its row, and what it then offers. */
      forkMenu: (name) => page.tap((see, title) => see.memberRow(title)?.fork, name),
      /** How big that action is under a finger: [width, height]. */
      forkTarget: (name) => page.run((see, title) => { const { width, height } = see.memberRow(title).fork.getBoundingClientRect(); return [width, height]; }, name),
      close: closeLayer
    },

    titleMenu: {
      /** Whether the title says that it opens a menu. */
      canOpen: () => page.run((see) => see.titleButton()?.getAttribute("aria-haspopup") === "menu"),
      /** Opens the menu under the title, or closes it: a tap beside a menu, on the title too, only closes it. */
      async toggle() {
        if (!await isOpen()) return page.tap((see) => see.titleButton());
        await page.touch(await page.run((see) => {
          const box = see.titleButton().getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        }));
        await eventually(async () => { if (await isOpen()) throw new Error("the menu is still open"); });
      },
      /** What it offers, with why an offer is off; undefined while closed. */
      read: () => page.run((see) => (see.layer() && see.one("[role=menu]", see.layer().parentElement) ? see.menuItems().map(({ node, ...item }) => item) : undefined))
    },
    /** "Fork to new chat", in the title's menu or on a member's row, whichever is open: its state, and the tap. */
    fork: {
      read: () => page.run((see) => {
        const { node, ...item } = see.forkItem() ?? {};
        return node && item;
      }),
      take: () => page.tap((see) => see.forkItem()?.node),
      /** A tap on it while it is off, which a person can still give. */
      async tapAnyway() {
        await page.touch(await page.run((see) => {
          const box = see.forkItem().node.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        }));
      },
      /** Under which members of the opened list it stands. */
      under: () => page.run((see) => see.memberRows().filter(({ fork }) => fork.getAttribute("aria-expanded") === "true").map(({ name }) => name))
    }
  };
}
