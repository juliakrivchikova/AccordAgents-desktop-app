/** The field she writes in, with its files and what it offers for "@" and "/". */
import { eventually } from "../phone-browser.mjs";

export function composer(page) {
  page.teach({
    /** Of several fields the lowest: above it stand the requests and the message she edits. */
    writes: (see) => see.all("textarea", see.front()).at(-1),
    /** The field with the buttons that belong to it. */
    composer: (see) => {
      let box = see.writes();
      while (box && !see.one("button", box)) box = box.parentElement;
      return box;
    },
    offers: (see) => see.all("[role=listbox] [role=option]", see.front()).map((node) => ({ node, name: see.pieces(node)[0] })),
    offer: (see, name) => see.offers().find((offer) => offer.name === name)?.node,
    /** The files that go with the message, by name. */
    files: (see, root) => see.all("[aria-label='Attached files'] button", root).map((node) => see.name(node).replace(/^Remove /, "")),
    /** What stops the member she writes to: beside Send, or in its place while there is nothing to send. */
    stops: (see) => see.control({ match: "^(Stop|Stop this member|Stopping)$" }, see.composer()),
    sends: (see) => see.control("Send message", see.front()),
    /** Her messages no member has taken yet: a line under each says so and opens what can be done about it. */
    queueLine: (see, row) => see.all("button[aria-expanded]", row).find((node) => /^(Not taken yet|Waiting to send|Removing…)$/.test(see.words(node))),
    queued: (see) => see.rows().filter((row) => see.queueLine(row)),
    sendsNow: (see, root) => see.control({ match: "^Send (\\d+ )?now$" }, root),
    queuedRow: (see, words) => see.queued().find((row) => see.words(row).includes(words)),
    /** Where one of them is rewritten in its place. */
    editor: (see) => see.rows().find((row) => see.field("Edit your message", row))
  });
  const onQueued = (words, label) => page.tap((see, text, name) => see.control(name, see.queuedRow(text)), words, label);
  const type = (text) => page.write(text, (see) => see.writes());

  return {
    composer: {
      /** As it stands, or undefined where nothing can be written: `button` is what its round button does now, "send", "stop" or "stopping", when there is one. */
      read: () => page.run((see) => {
        const field = see.writes();
        if (!field) return undefined;
        const [stop, send] = [see.stops(), see.sends()];
        const button = send ?? stop;
        return {
          words: field.value, hint: field.placeholder, writing: document.activeElement === field,
          ...(button ? { button: send ? "send" : see.name(stop) === "Stopping" ? "stopping" : "stop", off: button.disabled } : {}), stopBeside: Boolean(send && stop),
          attached: see.files(see.front()), offers: see.offers().map(({ name }) => name)
        };
      }),
      type,
      /** Writes a message and sends it: resolves once the field is free for the next one. */
      async send(text) {
        if (text !== undefined) await type(text);
        await page.tap((see) => see.sends());
        await eventually(() => page.run((see) => { if (see.writes()?.value) throw new Error(`the composer still holds "${see.writes().value}"`); }));
      },
      /** The composer's Stop, whichever button it is now. */
      stop: () => page.tap((see) => see.stops()),
      attach: (...files) => page.pickFiles(files, (see) => see.control("Attach files", see.front())),
      takeOff: (name) => page.tap((see, file) => see.control(`Remove ${file}`, see.front()), name),
      mention: () => page.tap((see) => see.control("Mention a member", see.front())),
      /** Takes one of what the composer offers for "@" or "/". */
      pick: (offer) => page.tap((see, name) => see.offer(name), offer)
    },

    queue: {
      /** Her messages no member has taken yet, in their order. */
      list: () => page.run((see) => see.queued().map((row) => {
        const { words, faded, attached = [] } = see.readMessage(row);
        const line = see.queueLine(row);
        return { words, faded, controls: see.all("button", row).filter((node) => node !== line && !see.one("article", row).contains(node) && node !== see.sendsNow(row)).map((node) => see.name(node)), attached };
      })),
      /** A tap on one shows what can be done with it, another hides it. */
      touch: (words) => page.tap((see, text) => see.blocks(see.one("article", see.queuedRow(text))).find(({ is }) => is === "words")?.node, words),
      copy: (words) => onQueued(words, "Copy"),
      edit: (words) => onQueued(words, "Edit"),
      remove: (words) => onQueued(words, "Remove from queue"),
      /** The button that sends the queue now: what it says and whether it can be pressed. Undefined when there is none. */
      sendNowButton: () => page.run((see) => {
        const button = see.sendsNow(see.log());
        return button && { says: see.words(button), off: button.disabled };
      }),
      sendNow: () => page.tap((see) => see.sendsNow(see.log())),
      /** The edit of a queued message where it stands: its text, what goes with it, what it offers and what is said there. */
      editing: () => page.run((see) => {
        const box = see.editor();
        return box && {
          words: see.one("textarea", box).value, attached: see.all("li", box).map((node) => see.words(node)), files: see.files(box), offers: see.all("button", box).filter((node) => !node.disabled && !node.closest("[aria-label='Attached files']")).map((node) => see.name(node)),
          says: see.all("p", box).map((node) => see.words(node)).join(" ")
        };
      }),
      retype: (text) => page.write(text, (see) => see.one("textarea", see.editor())),
      attach: (...files) => page.pickFiles(files, (see) => see.control("Attach files", see.editor())),
      /** "Save", "Cancel", "Close" or "Copy" of the edit. */
      press: (label) => page.tap((see, name) => see.control(name, see.editor()), label)
    }
  };
}
