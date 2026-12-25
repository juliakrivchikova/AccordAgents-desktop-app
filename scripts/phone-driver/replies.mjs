/** A reply read from top to bottom, while it is written and once it is done; who asks above the composer; a scheduled task's post. Without words a reply is the one being written now. */
export function replies(page) {
  page.teach({
    reply: (see, words) => {
      const row = words ? see.message(words) : see.all("#message-list > .message-row").findLast((one) => one.dataset.status === "Running");
      if (!row) throw new Error(words ? `no reply says "${words}"` : "no reply is being written");
      return row;
    },
    /** What stands in it, in order, each as [what it is, what it says]. */
    parts: (see, node) => {
      if (!(node instanceof HTMLElement)) return [];
      const is = (selector) => node.matches(selector);
      const said = (selector) => see.words(node.querySelector(selector));
      const words = see.words(node);
      const plain = (kind) => (words ? [[kind, words]] : []);
      if (!see.shown(node) || is(".message-meta, .sessions-working-head, .sessions-worked-label, .live-steps-rows, .message-attachments")) return [];
      if (is(".sessions-replies")) return [["replied", said(".sessions-delegation-result")]];
      if (is(".sessions-delegation")) return [["task", said(".sessions-delegation-title")]];
      if (is(".control-card-answered")) return [["card", said(".card-row-preview")]];
      if (is(".sessions-worked-toggle")) return words.startsWith("Worked") ? [] : plain("steps");
      if (is(".live-step")) return plain("now");
      // Rows of a fold stand under it; those of no fold are notices about the run.
      if (is(".sessions-activity")) return node.closest(".sessions-worked-body") ? [] : see.all(".sessions-activity-row", node).map((row) => ["notice", see.words(row)]);
      if (is(".message-interim-post")) return plain("post");
      if (is(".message-content") && see.one(".thinking-label", node)) return [["thinking", said(".thinking-label")]];
      if (is(".message-content") && !is("[data-live-order]") && !node.querySelector(".sessions-replies")) return plain("words");
      return [...node.children].flatMap((child) => see.parts(child));
    },
    folds: (see, row) => see.all(".sessions-worked-toggle, .live-step", row),
    foldRows: (see, fold) => {
      const box = fold.matches(".live-step") ? see.one(".live-steps-rows", fold.parentElement) : see.one(".sessions-activity", see.one(".sessions-worked-body", fold.parentElement) || fold);
      return box ? [...box.children].map((row) => [row.dataset.activityKind || "more", see.words(row)]) : [];
    },
    post: (see, words) => {
      const row = see.message(words);
      if (!row?.querySelector(".script-post")) throw new Error(`no scheduled post says "${words}"`);
      return row;
    }
  });

  return {
    replies: {
      /**
       * `head`, the line over it ("Working for 4s", "Waiting for you", "Worked
       * for 12s"), whose model it is by its logo (`provider`), and its `parts`
       * from top to bottom: ["words", …], ["thinking", …], ["steps", "Ran 2
       * shell commands"], ["now", the step it is at], ["notice", …], ["post", …],
       * ["card", what was asked], ["task", …], ["replied", her answer's first line].
       */
      read: (words) => page.run((see, text) => {
        const row = see.reply(text);
        return {
          head: see.words(see.one(".sessions-working-head, .sessions-worked-label", row) || see.all(".sessions-worked-toggle", row).find((node) => see.words(node).startsWith("Worked"))),
          provider: see.provider(row.querySelector(".message-handle")), parts: see.parts(row.querySelector(".message-copy"))
        };
      }, words ?? null),
      /** Its folded lines in order, the step it is at included: what each `says`, whether it `opens`, is `open`, and its `rows` then, as [kind of step, what it says]. */
      folds: (words) => page.run((see, text) => see.folds(see.reply(text)).map((node) => ({
        says: see.words(node), opens: node.tagName === "BUTTON", open: node.getAttribute("aria-expanded") === "true", rows: see.foldRows(node)
      })), words ?? null),
      /** Opens or folds one of them, counted from the top (from the end by a negative number). */
      toggle: (at, words) => page.tap((see, text, place) => see.folds(see.reply(text)).at(place), words ?? null, at),
      /** A finger on a reply in progress, by whose it is. */
      tap: (who) => page.tap((see, name) => see.all("#message-list > .message-row").findLast((row) => row.dataset.status === "Running" && see.words(row.querySelector(".message-handle")) === name)?.querySelector(".message-handle"), who),
      /** The members named by a chip in a message: the task it says and whose model it is. */
      chips: (words) => page.run((see, text) => see.all(".sessions-member-chip", see.message(text)).map((chip) => ({ says: see.words(chip), provider: see.provider(chip) })), words),
      /** The face each member has beside its messages, by name: which picture ("codex-cat"), "drawn" for one drawn for it, or the letters that stand for one. */
      faces: () => page.run((see) => Object.fromEntries(see.all("#message-list > .message-row .message-avatar").map((face) => {
        const picture = see.one("img", face);
        const drawn = !picture ? see.words(face) : !picture.naturalWidth ? "not loaded" : picture.src.startsWith("data:") ? "drawn" : picture.src.replace(/^.*\/|\.\w+(\?.*)?$/g, "");
        return [see.words(face.closest(".message-row").querySelector(".message-handle")), drawn];
      }))),
      /** The picture opened over the chat: its own size, once it is there. */
      picture: () => page.run((see) => { const { naturalWidth, naturalHeight } = see.one("#image-viewer-image"); return [naturalWidth, naturalHeight]; })
    },

    /** Whose questions wait above the composer: the words each comes with ("Restyle the login button asks") and whose model asks. */
    askers: () => page.run((see) => see.all("#awaiting-dock .sessions-choice-from").map((from) => ({ says: see.words(from), provider: see.provider(from) }))),
    /** Whether the composer has a button that names a member. */
    async canMention() {
      await page.tap((see) => see.field());
      return page.run((see) => Boolean(see.control("Mention a member", document.querySelector("#composer-form"))));
    },
    /** What a screen reader and a resting pointer are told in the chat, beside its words. */
    spoken: () => page.run((see) => see.all("#message-list [title], #message-list [aria-label]").flatMap((node) => [node.title, node.getAttribute("aria-label")]).filter(Boolean)),
    /** Opens a member's session by its chip and takes the way back at once, before anything of it is drawn. */
    async glanceAt(words, title) {
      await page.tap((see, text, name) => see.all(".sessions-member-chip", see.message(text)).find((chip) => see.words(chip) === name), words, title);
      await page.tap((see) => see.one("#back-to-timeline"));
    },

    scheduled: {
      /** A scheduled task's post, one line until it is opened: the `line`, its `end` (whose task and when), whether it `fits` the screen, what it `offers` while it waits for its member; opened, all it `says` and what it `quotes`. */
      read: (words) => page.run((see, text) => {
        const row = see.post(text);
        const line = row.querySelector(".card-row");
        const box = line.getBoundingClientRect();
        return {
          line: see.words(line.querySelector(".card-row-preview")), end: see.words(line.querySelector(".card-row-outcome")), fits: box.left >= 0 && box.right <= innerWidth && box.height < 60,
          open: line.getAttribute("aria-expanded") === "true", says: see.words(see.one(".used-card-body", row)), quotes: see.all(".used-card-body blockquote li", row).map((node) => see.words(node)),
          offers: see.all(".message-waiting button", row).map((node) => see.name(node))
        };
      }, words),
      toggle: (words) => page.tap((see, text) => see.post(text).querySelector(".card-row"), words)
    }
  };
}
