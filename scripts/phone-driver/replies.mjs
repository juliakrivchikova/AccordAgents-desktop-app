/** A reply read from top to bottom, while it is written and once it is done; who asks above the composer; a scheduled task's post. Without words a reply is the one being written now. */
export function replies(page) {
  page.teach({
    reply: (see, words) => {
      const row = words ? see.message(words) : see.rows().findLast((one) => see.one("article", one) && see.readMessage(one).running);
      if (!row) throw new Error(words ? `no reply says "${words}"` : "no reply is being written");
      return row;
    },
    /** A finished turn's steps stand under their number, a running one's under the step it is at, which has its sign before it. */
    isNow: (see, fold) => Boolean(see.one("svg", see.one("[aria-controls] > span", fold))),
    /** What stands in it, in order, each as [what it is, what it says]. */
    parts: (see, article) => [
      ...see.blocks(article).flatMap(({ is, node }) => {
        if (is === "steps") { const fold = see.one("[aria-controls]", node); return [[fold && see.isNow(node) ? "now" : "steps", see.words(fold ?? node)]]; }
        if (is === "cards") return see.recordsIn(node).map((record) => ["card", see.readRecord(record).title]);
        if (is === "tasks") return see.workRows(node).map(({ title }) => ["task", title]);
        return is === "words" || is === "notice" || is === "omitted" ? [[is, see.words(node)]] : [];
      }),
      // In a chat without a main session its line says "Thinking" until there is a step.
      ...(/^Thinking/.test(see.headOf(article).state) ? [["thinking", "Thinking"]] : [])
    ],
    folds: (see, row) => see.blocks(see.one("article", row)).filter(({ is }) => is === "steps").map(({ node }) => node),
    /** The steps of an opened fold: the kind of a step is its sign, by name. */
    foldRows: (see, node) => {
      const fold = see.one("[aria-controls]", node);
      if (fold?.getAttribute("aria-expanded") !== "true") return [];
      return see.all("li", document.getElementById(fold.getAttribute("aria-controls"))).map((row) => {
        const sign = see.one("[role=img]", row);
        return [/^\d+ earlier steps?$/.test(see.words(row)) ? "more" : sign ? see.name(sign) : "", see.words(row)];
      });
    },
    /** A scheduled task's post: a line that unfolds and is nobody's reply; on it its first words, then whose it is and when. */
    post: (see, words) => {
      const row = see.message(words);
      const line = row && see.one("button[aria-expanded][aria-controls]", row);
      if (!line || see.one("article", row)?.contains(line)) throw new Error(`no scheduled post says "${words}"`);
      return { row, line, body: document.getElementById(line.getAttribute("aria-controls")) };
    },
    /** What names a member or a chat in a message's text: a way there. A member whose model nobody knows has no sign. */
    memberChips: (see, words) => see.all("button", see.message(words)).filter((node) => node.closest("p, li, td, th, h4") && !node.closest("[role=group]")).map((node) => ({ node, says: see.words(node), provider: see.providerIn(node) ?? "unknown" }))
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
        const article = see.one("article", row);
        const { state } = see.headOf(article);
        const answered = see.all("[role=group][aria-label=Replied]", row).map((group) => ["replied", see.workRows(group.parentElement)[0].result]);
        return { head: /^Thinking/.test(state) ? "" : state, provider: see.providerIn(see.blocks(article).find(({ is }) => is === "head")?.node ?? null) ?? "", parts: [...see.parts(article), ...answered] };
      }, words ?? null),
      /** Its folded lines in order, the step it is at included: what each `says`, whether it `opens`, is `open`, and its `rows` then, as [kind of step, what it says]. */
      folds: (words) => page.run((see, text) => see.folds(see.reply(text)).map((node) => {
        const fold = see.one("[aria-controls]", node);
        return { says: see.words(fold ?? node), opens: Boolean(fold), open: fold?.getAttribute("aria-expanded") === "true", rows: see.foldRows(node) };
      }), words ?? null),
      /** Opens or folds one of them, counted from the top (from the end by a negative number). */
      toggle: (at, words) => page.tap((see, text, place) => see.one("[aria-controls]", see.folds(see.reply(text)).at(place)), words ?? null, at),
      /** A finger on a reply in progress, by whose it is. */
      tap: (who) => page.tap((see, name) => {
        const row = see.rows().findLast((one) => { const said = see.readMessage(one); return said.running && said.who === name; });
        return row && see.all("span", row).find((node) => !node.children.length && see.words(node) === name);
      }, who),
      /** The members named by a chip in a message: the task it says and whose model it is. */
      chips: (words) => page.run((see, text) => see.memberChips(text).map(({ says, provider }) => ({ says, provider })), words),
      /** The face each member has beside its messages, by name: which picture ("codex-cat"), "drawn" for one drawn for it, or the letters that stand for one. */
      faces: () => page.run((see) => Object.fromEntries(see.rows().flatMap((row) => {
        const article = see.one("article", row);
        const line = article && !see.isHers(article) && see.blocks(article).find(({ is }) => is === "head")?.node;
        if (!line) return [];
        const picture = see.one("img", line);
        const letters = see.one("[aria-hidden=true]:not(svg, svg *)", line);
        if (!picture && !letters) return [];
        const drawn = !picture ? see.words(letters) : !picture.naturalWidth ? "not loaded" : picture.src.startsWith("data:") ? "drawn" : picture.src.replace(/^.*\/|\.\w+(\?.*)?$/g, "");
        return [[see.headOf(article).who, drawn]];
      }))),
      /** The picture opened over the chat: its own size, once it is there. */
      picture: () => page.run((see) => { const { naturalWidth, naturalHeight } = see.one("img", see.layer()); return [naturalWidth, naturalHeight]; })
    },

    /** Whether the composer has a button that names a member. */
    canMention: () => page.run((see) => Boolean(see.control("Mention a member", see.composer()))),
    /** What a screen reader and a resting pointer are told in the chat, beside its words. */
    spoken: () => page.run((see) => see.all("[title], [aria-label], [alt]", see.log()).flatMap((node) => [node.title, node.getAttribute("aria-label"), node.getAttribute("alt")]).filter(Boolean)),
    /** Opens a member's session by its chip and takes the way back at once, before anything of it is drawn. */
    async glanceAt(words, title) {
      await page.tap((see, text, name) => see.memberChips(text).find(({ says }) => says === name)?.node, words, title);
      await page.tap((see) => (see.front().getAttribute("aria-label") === "Session" ? see.control("Back", see.front()) : undefined));
    },

    scheduled: {
      /** A scheduled task's post, one line until it is opened: the `line`, its `end` (whose task and when), whether it `fits` the screen, what it `offers` while it waits for its member; opened, all it `says` and what it `quotes`. */
      read: (words) => page.run((see, text) => {
        const { row, line, body } = see.post(text);
        const box = line.getBoundingClientRect();
        const said = see.pieces(line);
        return {
          line: said.slice(0, -1).join(" "), end: said.at(-1), fits: box.left >= 0 && box.right <= innerWidth && box.height < 60,
          open: line.getAttribute("aria-expanded") === "true", says: see.words(body), quotes: body ? see.all("blockquote li", body).map((node) => see.words(node)) : [],
          offers: see.all("button", row).filter((node) => node !== line && !body?.contains(node)).map((node) => see.name(node))
        };
      }, words),
      toggle: (words) => page.tap((see, text) => see.post(text).line, words)
    }
  };
}
