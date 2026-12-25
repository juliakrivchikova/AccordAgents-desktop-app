/** Around a chat: the members of a classic chat, the title's menu and fork, documents, the pinned Accord, notes, Settings. */
export function details(page, { shows, turnTo }) {
  page.teach({
    memberRow: (see, handle) => see.all("#members-sheet-list .members-sheet-row").find((row) => see.words(row.querySelector("strong")) === handle),
    /** The line a closed Accord left in the chat, folded or opened. */
    accordLine: (see, title) => see.all('#message-list > .message-row[data-accord-line="1"]').find((row) => see.words(row).includes(title)),
    settingsRow: (see, title) => see.all("#settings-list .set-row").find((row) => see.words(row.querySelector(".set-title")) === title)
  });

  return {
    members: {
      /** What the header says of them before they are opened: "Members: 3 members". */
      button: () => page.run((see) => (see.one("#chat-members-button") ? see.name(see.one("#chat-members-button")) : undefined)),
      open: () => page.tap((see) => see.one("#chat-members-button")),
      /** Everyone in the chat, as the opened list has them; undefined while it is closed. */
      list: () => page.run((see) => (see.one("#members-sheet") ? see.all("#members-sheet-list .members-sheet-row").map((row) => ({
        name: see.words(row.querySelector("strong")), role: see.words(see.one(".members-sheet-role", row)), where: see.words(see.one(".members-sheet-location", row)),
        status: see.words(see.one(".members-sheet-status", row)), running: row.dataset.running === "1", canStop: Boolean(see.control({ match: "^Stop" }, row)), canFork: Boolean(see.one("[data-member-fork]", row))
      })) : undefined)),
      /** A tap on one: the chat at its reply in progress, or at its last message. */
      openOne: (name) => page.tap((see, handle) => see.memberRow(handle)?.querySelector("strong"), name),
      stop: (name) => page.tap((see, handle) => see.control({ match: "^Stop" }, see.memberRow(handle)), name),
      /** The small action on its row, and what it then offers. */
      forkMenu: (name) => page.tap((see, handle) => see.one("[data-member-fork]", see.memberRow(handle)), name),
      /** How big that action is under a finger: [width, height]. */
      forkTarget: (name) => page.run((see, handle) => { const { width, height } = see.one("[data-member-fork]", see.memberRow(handle)).getBoundingClientRect(); return [width, height]; }, name),
      close: () => page.tap((see) => see.one("#members-sheet-close"))
    },

    titleMenu: {
      canOpen: () => page.run((see) => Boolean(see.one("#chat-title-chevron"))),
      /** Opens the menu under the title, or closes it. */
      toggle: () => page.tap((see) => see.one("#chat-members-toggle")),
      /** What it offers, with why an offer is off; undefined while closed. */
      read: () => page.run((see) => (see.one("#chat-title-menu") ? see.all("#chat-title-menu [role=menuitem]").map((node) => ({
        label: see.words(node.querySelector(".chat-title-menu-label") || node), about: see.words(see.one(".chat-title-menu-detail", node)), off: node.getAttribute("aria-disabled") === "true"
      })) : undefined))
    },
    /** "Fork to new chat", in the title's menu or on a member's row, whichever is open: its state, and the tap. */
    fork: {
      read: () => page.run((see) => {
        const item = see.one("#chat-title-fork, #members-sheet-fork");
        return item && { label: see.words(item.querySelector(".chat-title-menu-label")), about: see.words(see.one(".chat-title-menu-detail", item)), off: item.getAttribute("aria-disabled") === "true" };
      }),
      take: () => page.tap((see) => see.one("#chat-title-fork, #members-sheet-fork")),
      /** A tap on it while it is off, which a person can still give. */
      async tapAnyway() {
        await page.touch(await page.run((see) => {
          const box = see.one("#chat-title-fork, #members-sheet-fork").getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        }));
      },
      /** Under which members of the opened list it stands. */
      under: () => page.run((see) => see.all("#members-sheet-fork").map((item) => see.words(item.previousElementSibling.querySelector("strong"))))
    },

    documents: {
      /** Opens one by its link or card in the message that says this. */
      async open(words) {
        await page.tap((see, text) => see.one("[data-open-artifact], .artifact-link", see.message(text)), words);
        await shows("document");
      },
      read: () => page.run((see) => (see.one("#artifact-view") ? {
        title: see.words(see.one("#artifact-title")), state: see.words(see.one("#artifact-state")), subject: see.words(see.one("#artifact-subject-text")), stage: see.words(see.one("#artifact-subject-pill")),
        signers: see.all("#artifact-subject-signers > *").map((node) => see.words(node)), words: see.words(see.one("#artifact-body")), details: see.words(see.one("#artifact-rationale-body"))
      } : undefined)),
      /** What the chat tells of documents, oldest first: who `did` what (with the version, where it says one), `about` which document and when, and the member's `note`. */
      notes: () => page.run((see) => see.all("#message-list .artifact-note-card:not(.accord-launch-card)").map((card) => {
        const version = see.one(".artifact-note-version", card);
        return {
          did: [...card.querySelector(".artifact-note-title").childNodes].filter((node) => node !== version).map((node) => node.textContent).join(""),
          ...(version ? { version: see.words(version) } : {}), about: see.words(card.querySelector(".artifact-note-meta")), note: see.words(see.one(".artifact-note-body", card))
        };
      })),
      /** Whether what goes with the document is marked as not signed. */
      detailsNotSigned: () => page.run((see) => Boolean(see.one("#artifact-rationale-unsigned"))),
      /** Opens the document its subject points to. */
      followSubject: (label) => page.tap((see, name) => see.control(name, see.one("#artifact-subject-text")), label),
      showWholeSubject: () => page.tap((see) => see.one("#artifact-subject-more"))
    },

    accord: {
      /** The cards that started Accords, oldest first: the `subject` and what goes `on` under it, who it is `ledBy` and `with`, its `time`. */
      starts: () => page.run((see) => see.all("#message-list .accord-launch-card").map((card) => {
        const [ledBy, ...members] = see.all(".member-name-handle", card).map((node) => see.words(node));
        return { subject: see.words(card.querySelector(".artifact-note-title")), on: see.words(see.one(".accord-launch-body", card)), ledBy, with: members, time: see.words(card.querySelector(".message-status")) };
      })),
      /** The chat's newest Accord, kept above the composer: all it says; undefined when none is there. */
      pinned: () => page.run((see) => (see.one("#accord-dock") ? { says: see.words(see.one("#accord-dock")), canClose: Boolean(see.one("#accord-dock .accord-dock-close")) } : undefined)),
      /** Folds it into one line, or opens it again (a classic chat). */
      fold: () => page.tap((see) => see.one("#accord-dock .accord-dock-toggle")),
      /** Opens its own screen (a chat led by a main session), and what that says. */
      open: () => turnTo("inside a chat", () => page.tap((see) => see.one("#accord-dock .accord-strip"))),
      read: () => page.run((see) => see.words(see.one(".sessions-accord-screen"))),
      openDocument: () => page.tap((see) => see.one("#accord-dock .accord-progress-open, .sessions-accord-screen .accord-progress-open")),
      close: () => page.tap((see) => see.one("#accord-dock .accord-dock-close")),
      /** Its steps, where it is open: `state` is "done", "active" or "todo", and `who` has each member of the step with whether it did its part. */
      stages: () => page.run((see) => see.all(".accord-progress-stage").map((stage) => ({
        label: see.words(stage.querySelector(".accord-progress-label")), state: ["done", "active", "todo"].find((state) => stage.classList.contains(`is-${state}`)),
        who: see.all(".member-chip", stage).map((chip) => [see.words(chip.querySelector(".member-name-handle")), chip.classList.contains("is-given")])
      }))),
      /** The lines closed Accords left in the chat: what each says folded, or that it is open, and whether it is the last thing there. */
      lines: () => page.run((see) => see.all('#message-list > .message-row[data-accord-line="1"]').map((row) => ({
        title: see.words(see.one(".card-row-preview, .accord-dock-title", row)), outcome: see.words(see.one(".card-row-outcome, .status-pill", row)),
        open: !see.one(".card-row", row), last: see.all("#message-list > .message-row").at(-1) === row
      }))),
      /** Opens such a line into the Accord's card there, or folds it back. */
      toggleLine: (title) => page.tap((see, name) => see.one(".card-row, .accord-dock-close", see.accordLine(name)), title)
    },

    notes: {
      /** Opens what a "turn finished" note is about; `takeAway` removes the note. */
      open: (words) => page.tap((see, text) => see.one(".finished-note-open", see.message(text)), words),
      takeAway: (words) => page.tap((see, text) => see.one(".finished-note-close", see.message(text)), words)
    },

    settings: {
      /** Every line of Settings: `title`, what it `says`, the buttons it `offers`. */
      read: () => page.run((see) => see.all("#settings-list .set-row").map((row) => ({
        title: see.words(row.querySelector(".set-title")), says: see.all(".set-sub", row).map((node) => see.words(node)).join(" "), offers: see.all("button", row).map((node) => ({ label: see.words(node), off: node.disabled }))
      }))),
      press: (title, label) => page.tap((see, line, name) => see.control(name, see.settingsRow(line)), title, label)
    }
  };
}
