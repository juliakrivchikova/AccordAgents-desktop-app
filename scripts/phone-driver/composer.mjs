/** Writing in a chat: the composer and what it offers, her queue, the log of what could not be sent. */
import { eventually } from "../phone-browser.mjs";

export function composer(page) {
  page.teach({
    field: (see) => see.one("#composer-input"),
    offered: (see) => see.all("#mention-menu [role=option], #slash-menu [role=option], #mention-menu button, #slash-menu button"),
    offerName: (see, node) => see.words(node.querySelector("strong") || node),
    queued: (see, words) => see.all("#message-list > .message-row.is-queued").find((row) => see.words(row).includes(words)),
    logButton: (see) => see.one("#send-log-button")
  });
  const type = (text) => page.write(text, (see) => see.field());
  /** The buttons under the field stand there once it is written in. */
  const unfold = async () => {
    if (!await page.run((see) => Boolean(see.one("#send-button")))) await page.tap((see) => see.field());
  };
  const tool = (see, name) => see.control(name, document.querySelector("#composer-form"));
  const onQueued = (words, label) => page.tap((see, text, name) => see.control(name, see.queued(text)), words, label);

  return {
    composer: {
      /** As it stands, or undefined where nothing can be written: `button` is what its round button does now, "send", "stop" or "stopping", when there is one. */
      read: () => page.run((see) => {
        const field = see.field();
        if (!field) return undefined;
        const button = see.one("#send-button");
        return {
          words: field.value, hint: field.placeholder, writing: document.activeElement === field,
          ...(button ? { button: button.dataset.mode || "send", off: button.disabled } : {}), stopBeside: Boolean(see.one("#composer-stop-button")),
          attached: see.all("#composer-attachments .composer-attachment-chip").map((chip) => see.name(chip.querySelector("[aria-label^='Remove ']")).replace(/^Remove /, "")),
          offers: see.offered().map((node) => see.offerName(node))
        };
      }),
      type,
      /** Writes a message and sends it: resolves once the field is free for the next one. */
      async send(text) {
        if (text !== undefined) await type(text);
        await page.tap((see) => see.one("#send-button"));
        await eventually(() => page.run((see) => { if (see.field()?.value) throw new Error(`the composer still holds "${see.field().value}"`); }));
      },
      /** The composer's Stop, whichever button it is now. */
      async stop() {
        await unfold();
        await page.tap((see) => see.one("#composer-stop-button") || see.one("#send-button[data-mode=stop]"));
      },
      async attach(...files) {
        await unfold();
        await page.pickFiles(files, tool, "Attach files");
      },
      takeOff: (name) => page.tap((see, file) => see.control(`Remove ${file}`, document.querySelector("#composer-attachments")), name),
      async mention() {
        await unfold();
        await page.tap(tool, "Mention a member");
      },
      /** Takes one of what the composer offers for "@" or "/". */
      pick: (offer) => page.tap((see, name) => see.offered().find((node) => see.offerName(node) === name), offer)
    },

    queue: {
      /** Her messages no member has taken yet, in their order. */
      list: () => page.run((see) => see.all("#message-list > .message-row.is-queued").map((row) => ({
        words: see.words(see.one(".message-content", row)), faded: see.strength(row.querySelector(".message-bubble")) < 0.95,
        controls: see.all(".message-queued-actions button", row).map((node) => see.name(node)), attached: see.all(".message-file-chip", row).map((node) => see.words(node))
      }))),
      /** A tap on one shows what can be done with it, another hides it. */
      touch: (words) => page.tap((see, text) => see.one(".message-content", see.queued(text)), words),
      copy: (words) => onQueued(words, "Copy message"),
      edit: (words) => onQueued(words, "Edit"),
      remove: (words) => onQueued(words, "Remove from queue"),
      /** The button that sends the queue now: what it says and whether it can be pressed. Undefined when there is none. */
      sendNowButton: () => page.run((see) => {
        const button = see.one(".message-queued-send button");
        return button && { says: see.words(button), off: button.disabled };
      }),
      sendNow: () => page.tap((see) => see.one(".message-queued-send button")),
      /** The edit of a queued message where it stands: its text, what goes with it, what it offers and what is said there. */
      editing: () => page.run((see) => {
        const box = see.one(".message-queued-editor");
        return box && {
          words: box.querySelector("textarea").value, attached: see.all(".message-file-chip", box).map((node) => see.words(node)),
          offers: see.all("button", box).filter((node) => !node.disabled).map((node) => see.words(node)),
          says: [".message-queued-editor-hint", ".message-queued-editor-reason"].map((part) => see.words(see.one(part, box))).filter(Boolean).join(" ")
        };
      }),
      retype: (text) => page.write(text, (see) => see.one(".message-queued-editor textarea")),
      /** "Save", "Cancel", "Close", "Copy" or "ⓘ" of the edit. */
      press: (label) => page.tap((see, name) => see.all(".message-queued-editor button").find((node) => see.words(node) === name), label)
    },

    sendLog: {
      /** How the header leads to it, or undefined while it has nothing to say. */
      offered: () => page.run((see) => (see.logButton() ? see.name(see.logButton()) : undefined)),
      /** Opens it, reads it and closes it: each time it is as it stands then. */
      async read() {
        await page.tap((see) => see.logButton());
        const log = await eventually(() => page.run((see) => {
          const sheet = see.one("#send-log-sheet");
          if (!sheet) throw new Error("the send log did not open");
          return {
            summary: see.words(see.one("#send-log-summary", sheet)),
            tries: see.all(".send-log-row", sheet).map((row) => Object.fromEntries(["when", "what", "why", "count"].map((part) => [part, see.words(see.one(`.send-log-${part}`, row))])))
          };
        }));
        await page.tap((see) => see.one("#send-log-close"));
        return log;
      }
    }
  };
}
