/** New chat: the first message, its files, the project, and who takes it (members, or the main session's provider, model, effort and mode). */
import { eventually } from "../phone-browser.mjs";

export function newChat(page, { goToChats, shows, screen, closeLayer }) {
  page.teach({
    providerIn: (see, root) => ({ "Claude Code": "claude-code", Codex: "codex-cli", Antigravity: "gemini-cli", Grok: "grok-cli" })[see.all("[role=img]", root).map((node) => see.name(node))[0]],
    /** Something under what she writes, or over it, says why the chat cannot start: not the header, which tells of the connection, nor a file that is still being read. */
    saysWhyNot: (see) => see.all("[role=status], [role=alert]", see.front()).some((node) => !node.getAttribute("aria-label") && !node.closest("header, [aria-label='Attached files']") && see.words(node)),
    /** The rows a list has under its name, each as [caption, value, ...]. */
    listed: (see, root) => [...(see.one("[role=group]", root)?.children ?? [])].filter((node) => see.shown(node)),
    /** What the sheet of New chat is at: a "list", the "parts" of who takes the chat, one "part" of them opened, or a "question". */
    listAt: (see) => {
      const sheet = see.layer();
      if (!sheet) return undefined;
      const inside = Boolean(see.control("Back", sheet));
      if (!see.one("[role=group]", sheet)) return "question";
      if (inside) return "part";
      return see.one("[role=group] button:not([aria-pressed]):not([role=checkbox])", sheet) ? "parts" : "list";
    },
    choicesHere: (see) => see.all("[role=group] :is(button[aria-pressed], [role=checkbox])", see.layer()).map((node) => {
      const [label, ...about] = see.pieces(node);
      return { node, label, about: about.join(" "), chosen: (node.getAttribute("aria-pressed") ?? node.getAttribute("aria-checked")) === "true", off: node.disabled };
    }),
    partRow: (see, caption) => see.all("[role=group] button", see.layer()).find((node) => see.pieces(node)[0] === caption)
  });

  const listAt = () => page.run((see) => see.listAt());
  const comesTo = (...wanted) => eventually(async () => {
    const at = await listAt();
    if (!wanted.includes(at)) throw new Error(`the sheet is at "${at}", not at "${wanted}"`);
  });
  const choicesHere = () => page.run((see) => see.choicesHere().map(({ node, ...choice }) => choice));
  /** The provider, the model and the rest are rows of one sheet, and each opens its own list in it: to see them all a person opens one after the other. */
  const backToParts = async () => {
    if (await listAt() !== "part") return;
    await page.tap((see) => see.control("Back", see.layer()));
    await comesTo("parts");
  };
  const parts = () => page.run((see) => see.listed(see.layer()).map((row) => {
    const [caption, value, ...about] = see.pieces(row);
    const button = see.one("button", row);
    const control = button ?? (row.matches("button") ? row : undefined);
    return { caption, value, about: about.join(" "), ...(control?.getAttribute("role") === "switch" ? { on: control.getAttribute("aria-checked") === "true" } : {}), opens: Boolean(control) };
  }));
  const openPart = async (caption) => {
    await page.tap((see, name) => see.partRow(name), caption);
    await comesTo("part");
  };
  const allParts = async () => {
    const all = [];
    for (const { caption: under, value, about, on, opens } of await parts()) {
      if (on !== undefined) all.push({ under, label: "Off", about: "", chosen: !on, off: false }, { under, label: "On", about: "", chosen: on, off: false });
      else if (!opens) all.push({ under, label: value, about, chosen: true, off: false });
      else {
        await openPart(under);
        all.push(...(await choicesHere()).map((choice) => ({ under, ...choice })));
        await backToParts();
      }
    }
    return all;
  };
  const tapHere = (label) => page.tap((see, name) => see.choicesHere().find((choice) => choice.label === name)?.node, label);
  const chooseAmongParts = async (label) => {
    for (const { caption, on, opens } of await parts()) {
      if (on !== undefined && ["On", "Off"].includes(label)) return on === (label === "On") ? undefined : page.tap((see, name) => see.partRow(name), caption);
      if (on !== undefined || !opens) continue;
      await openPart(caption);
      if ((await choicesHere()).some((choice) => choice.label === label)) {
        await tapHere(label);
        return comesTo("parts", "question");
      }
      await backToParts();
    }
    throw new Error(`nothing here is called "${label}"`);
  };
  const setupRow = (caption) => page.tap((see, name) => see.listed(see.front()).map((row) => see.one("button", row)).find((node) => node && (name ? see.pieces(node).includes(name) : see.providerIn(node))), caption);

  return {
    newChat: {
      canStart: () => page.run((see) => Boolean(see.control("New chat", see.one("nav", see.front())))),
      /** From the bar of a root screen: a chat is left first. */
      async open() {
        if (!["chats", "settings"].includes(await screen())) await goToChats();
        await page.tap((see) => see.control("New chat", see.one("nav", see.front())));
        await shows("new chat");
      },
      /** The screen as it stands: `note` under what the chat starts with, the text, `project`, `members` or `model` as their rows say, whether it `canGo`. */
      read: () => page.run((see) => {
        const front = see.front();
        if (front.getAttribute("aria-label") !== "New chat") return undefined;
        const rows = see.listed(front);
        const after = (caption) => rows.map((row) => see.pieces(row)).flatMap((said) => (said.includes(caption) ? [said.slice(said.indexOf(caption) + 1).join(" ")] : []))[0];
        const lead = rows.find((row) => see.providerIn(row) && !see.pieces(row).includes("Members"));
        const said = [...see.all("p", front), ...see.all("[role=alert], [role=status]", front).filter((node) => !node.getAttribute("aria-label"))].map((node) => see.words(node));
        return {
          // How the chat will run ("Permissions: Ask for approval, on this computer") is no news.
          note: said.filter((words) => words && !/^[^:]+: .+, on .+$/.test(words)).join(" "),
          words: see.one("textarea", front).value, project: after("Project") ?? "",
          ...(after("Members") === undefined ? {} : { members: `Members: ${after("Members")}` }),
          ...(lead ? { model: see.pieces(lead).slice(1).join(" "), provider: see.providerIn(lead) } : {}),
          attached: see.files(front).length, offers: see.offers().map(({ name }) => name),
          canGo: !see.control("Start chat", front).disabled
        };
      }),
      type: (text) => page.write(text, (see) => see.one("textarea", see.front())),
      pick: (offer) => page.tap((see, name) => see.offer(name), offer),
      attach: (...files) => page.pickFiles(files, (see) => see.control("Attach files", see.front())),
      takeOff: (name) => page.tap((see, file) => see.control(`Remove ${file}`, see.front()), name),
      /** Taps Start chat; while it is off with its reason beside it there is nothing to tap. */
      async start() {
        const isOff = await eventually(() => page.run((see) => {
          if (!see.control("Start chat", see.front()).disabled) return false;
          if (!see.saysWhyNot()) throw new Error("Start chat is off without a reason");
          return true;
        }));
        if (!isOff) await page.tap((see) => see.control("Start chat", see.front()));
      },
      openProjects: async () => { await setupRow("Project"); await comesTo("list"); },
      openMembers: async () => { await setupRow("Members"); await comesTo("list"); },
      openModel: async () => { await setupRow(); await comesTo("parts"); },
      /** What the opened list offers, under its headings where it has them; undefined while none is open. */
      async choices() {
        await backToParts();
        const at = await listAt();
        if (!at) return undefined;
        return at === "question" ? [] : at === "parts" ? allParts() : choicesHere();
      },
      async choose(label) {
        await backToParts();
        return await listAt() === "parts" ? chooseAmongParts(label) : tapHere(label);
      },
      closeChoices: closeLayer,
      /** What it asks before it takes a choice that matters, and the answers with what each does; undefined while it asks nothing. */
      question: () => page.run((see) => {
        const sheet = see.layer();
        if (see.listAt() !== "question") return undefined;
        return {
          title: see.words(see.one("h2", sheet)), body: see.words(see.one("p", sheet)),
          answers: see.all("button", sheet).filter((node) => !["Back", "Close"].includes(see.name(node))).map((node) => { const [label, ...about] = see.pieces(node); return { label, about: about.join(" ") }; })
        };
      }),
      async answer(label) {
        await page.tap((see, name) => see.all("button", see.layer()).find((node) => see.pieces(node)[0] === name), label);
        await comesTo("part", "parts");
      },
      /** Whether the text field has the keyboard. */
      writing: () => page.run((see) => document.activeElement === see.one("textarea", see.front())),
      /** Whether a finger would find this member among the offered ones without scrolling to it. */
      offerInSight: (name) => page.run((see, handle) => {
        const node = see.offer(handle);
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      }, name),
      /** Drags the list of offered members by this one, up by a negative number of points. */
      async dragOffers(name, points) {
        await page.touch(await page.locate((see, handle) => see.offer(handle), name), { move: { y: points } });
      }
    }
  };
}
