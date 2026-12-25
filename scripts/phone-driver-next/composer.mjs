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
    sends: (see) => see.control("Send message", see.front())
  });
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
    }
  };
}
