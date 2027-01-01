/** What stands around the messages of a chat: documents, its Accord, the notes that a member finished. */
export function details(page, { shows, turnTo, tapThere }) {
  page.teach({
    /** The parts of an open document: its text runs in its own direction, what goes with it stands under a heading of its own. */
    document: (see) => {
      const front = see.front();
      const title = see.one("h1", front);
      const details = see.all("section", front).find((part) => /^Details\b/.test(see.words(see.one("h2", part))));
      return {
        title, state: title.nextElementSibling, details, subject: see.all("button[aria-expanded]", front).find((node) => see.pieces(node)[0] === "Subject"),
        // Written as messages are: a box of paragraphs. What stands over it folds, or says who has signed.
        text: see.all("div:not([id])", front).find((node) => !details?.contains(node) && !see.one("[role=status], [role=switch], [aria-expanded], h2", node) && [...node.children].some((part) => part.matches("p, h4, ol, ul, table, pre, blockquote"))) ?? see.one("h2", front)
      };
    },
    /** Whose signature or draft it waits for: each has a sign whether it is given. */
    contributors: (see, root) => see.all("li", root).flatMap((node) => {
      const sign = see.all("[role=img]", node).map((one) => see.name(one)).find((name) => ["Signed", "Proposal in", "Waiting"].includes(name));
      return sign && !see.one("li", node) ? [{ name: see.words(node), given: sign !== "Waiting" }] : [];
    }),
    /** A line about a document: a button that is all of its row, in no group and with nothing to unfold. */
    documentNotes: (see) => see.rows().flatMap((row) => {
      const [button, ...more] = see.all("button", row);
      return button && !more.length && see.words(button) === see.words(row) && !button.hasAttribute("aria-expanded") && !see.one("[role=group], article, section", row) ? [button] : [];
    }),
    /** What says "Accord:" to a reader above the composer: a line, or all of the card it heads. */
    accordDock: (see) => {
      const head = see.all("button", see.front()).find((node) => /^Accord:/.test(see.words(node)) && !node.closest("[role=log]"));
      return head && { head, all: head.closest("section[aria-label=Accord]") ?? head };
    },
    /** The line a closed Accord left in the chat: it unfolds, and is no message, no alert and no group. */
    accordLines: (see) => see.rows().flatMap((row) => {
      const button = see.one("button[aria-expanded]", row);
      return button && !see.one("article, [role=group], section", row) && see.pieces(button)[0] !== "Urgent alert:" ? [{ row, button }] : [];
    })
  });

  return {
    documents: {
      /** Opens one by its link in a message, or by the message or line that says this and has one. */
      async open(words) {
        await page.tap((see, text) => {
          const [row, article] = [see.message(text), see.one("article", see.message(text))];
          if (!article) return see.one("button, a", row);
          const links = see.blocks(article).filter(({ is }) => is === "words").flatMap(({ node }) => see.all("button, a", node));
          return links.find((node) => see.words(node) === text) ?? links[0];
        }, words);
        await shows("paper");
      },
      read: () => page.run((see) => {
        if (see.front().getAttribute("aria-label") !== "Paper") return undefined;
        const { title, state, subject, text, details } = see.document();
        // Under the switch that says it is there to be signed; from a server of before that, on a line of its own.
        const stage = see.all("[role=switch], [role=status]", see.front()).flatMap((node) => /Signed \d+\/\d+$/.exec(see.words(node)) ?? [])[0];
        const about = !subject ? "" : subject.getAttribute("aria-expanded") === "true" ? see.words(document.getElementById(subject.getAttribute("aria-controls"))) : see.words(subject).replace(/^Subject /, "");
        return { title: see.words(title), state: see.words(state), subject: about, stage: stage ?? "", signers: see.contributors(see.front()).map(({ name }) => name), words: see.words(text),
          details: details ? see.words(details).slice(see.words(see.one("h2", details)).length).trim() : "" };
      }),
      /** What the chat tells of documents, oldest first: who `did` what (with the version, where it ends in one), `about` which document and when, and the member's `note`. */
      notes: () => page.run((see) => see.documentNotes().map((button) => {
        const [said, label, time, ...note] = see.pieces(button);
        const [, did, version] = /^(.*?)(?: (v\d+))?$/.exec(said);
        return { did, ...(version ? { version } : {}), about: `${label} · ${time}`, note: note.join(" ") };
      })),
      /** Whether what goes with the document is marked as not signed. */
      detailsNotSigned: () => page.run((see) => /\(not signed\)$/.test(see.words(see.one("h2", see.document().details)))),
      /** Opens the document its subject points to. */
      followSubject: (label) => page.tap((see, name) => { const { subject } = see.document(); return subject && see.control(name, document.getElementById(subject.getAttribute("aria-controls"))); }, label),
      showWholeSubject: () => page.tap((see) => see.document().subject)
    },

    accord: {
      /** The cards that started Accords, oldest first: the `subject` and what goes `on` under it, who it is `ledBy` and `with`, its `time`. */
      starts: () => page.run((see) => see.all("[role=log] section[aria-label=Accord]", see.front()).map((card) => {
        const heading = see.one("h2", card);
        const [people, time] = see.pieces(card);
        const [, ledBy, members] = /^Accord, led by (.+?) with (.*)$/.exec(people);
        return { subject: see.words(heading), on: see.words(heading.nextElementSibling), ledBy, with: members.split(", "), time };
      })),
      /** The chat's open Accord, kept above the composer: all it says; undefined when none is there. */
      pinned: () => page.run((see) => {
        const dock = see.accordDock();
        return dock && { says: see.words(dock.all).replace(/^Accord: ?/, ""), canClose: Boolean(see.control({ match: "^Close Accord\\b" }, dock.all)) };
      }),
      /** Folds it into one line, or opens it again (a chat without a main session). */
      fold: () => page.tap((see) => see.accordDock()?.head),
      /** Opens its own screen (a chat led by a main session), and what that says. */
      open: () => turnTo("inside a chat", () => page.tap((see) => see.accordDock()?.head)),
      read: () => page.run((see) => see.words(see.front())),
      openDocument: () => page.tap((see) => see.control("Open paper", see.front())),
      close: () => page.tap((see) => see.control({ match: "^Close Accord\\b" }, see.accordDock()?.all)),
      /** Its steps, where it is open: `state` is "done", "active" or "todo", and `who` has each member of the step with whether it did its part. */
      stages: () => page.run((see) => [...(see.one("ol[aria-label='Accord progress']", see.front())?.children ?? [])].map((step) => ({
        label: see.pieces(step)[0], state: { Done: "done", Now: "active", Later: "todo" }[see.name(see.one("[role=img]", step))], who: see.contributors(step).map(({ name, given }) => [name, given])
      }))),
      /** The lines closed Accords left in the chat: what each says folded, whether it is open, and whether it is the last thing there. */
      lines: () => page.run((see) => see.accordLines().map(({ row, button }) => {
        const [title, outcome = ""] = see.pieces(button);
        return { title, outcome, open: button.getAttribute("aria-expanded") === "true", last: see.rows().at(-1) === row };
      })),
      /** Unfolds such a line there, or folds it back. */
      toggleLine: (title) => page.tap((see, name) => see.accordLines().find(({ button }) => see.pieces(button)[0] === name)?.button, title)
    },

    notes: {
      /** Opens what a "finished answering" note is about; `takeAway` removes the note. */
      open: (words) => page.tap((see, text) => see.all("button", see.message(text)).find((node) => see.name(node) !== "Dismiss note"), words),
      takeAway: (words) => tapThere((see, text) => see.control("Dismiss note", see.message(text)), words)
    }
  };
}
