/** A chat led by a main session: the work a reply gave to others, a member's own session, the side panel, the Accord's line. Members are named by their task. */
export function sessions(page, { turnTo }) {
  page.teach({
    /** The logo beside a name says whose model it is. */
    provider: (see, root) => root?.querySelector(".provider-logo")?.dataset.providerKind || "",
    taskRow: (see, row) => ({
      title: see.words(row.querySelector(".sessions-delegation-title")), status: row.dataset.taskStatus, provider: see.provider(row),
      result: see.words(see.one(".sessions-delegation-result", row)), time: see.words(see.one(".sessions-delegation-time", row))
    }),
    agentRow: (see, name) => see.all("#members-sheet-list .sessions-member-row").find((row) => see.words(row.querySelector(".members-sheet-task")) === name)
  });

  return {
    sessions: {
      /** What a reply shows of its work, by words of the reply: `worked` ("Worked for 54s"), `open` once unfolded, `summary`, its `tasks` in order, `now` the step a running reply is at, `steps` all of them once they are unfolded. */
      work: (words) => page.run((see, text) => {
        const row = see.message(text);
        const toggle = see.one(".sessions-worked-toggle", row);
        return {
          worked: see.words(toggle || see.one(".sessions-worked-label, .sessions-working-head", row)), foldable: Boolean(toggle), open: toggle?.getAttribute("aria-expanded") === "true",
          summary: see.words(see.one(".sessions-worked-summary", row)), tasks: see.all(".sessions-delegation", row).map((node) => see.taskRow(node)),
          now: see.words(see.one(".live-step", row)), steps: see.all(".sessions-activity-row:not(.live-step)", row).map((node) => see.words(node))
        };
      }, words),
      unfold: (words) => page.tap((see, text) => see.one(".sessions-worked-toggle", see.message(text)), words),
      /** Opens the steps of a reply, by the line of the one it is at or their count, or folds them. */
      unfoldSteps: (words) => page.tap((see, text) => see.one("button.live-step, .live-steps-run button", see.message(text)), words),
      /** Opens a member's session by the task's row under a reply. */
      openTask: (title) => turnTo("inside a chat", () =>
        page.tap((see, name) => see.all("#message-list .sessions-delegation").find((row) => see.words(row.querySelector(".sessions-delegation-title")) === name), title)),
      /** Opens it by the member's chip in a message. */
      openMember: (words, title) => turnTo("inside a chat", () =>
        page.tap((see, text, name) => see.all(".sessions-member-chip", see.message(text)).find((chip) => see.words(chip) === name), words, title)),
      /** A member's session, opened: whose model, how it runs and where, what it does now, its task (its first words until `taskOpen`). */
      read: () => page.run((see) => {
        const head = see.one(".member-session-head");
        return head && {
          provider: see.provider(head), about: see.words(head.querySelector(".member-session-provider")), status: see.words(see.one(".sessions-status", head)), canStop: Boolean(see.one(".sessions-stop:not([disabled])", head)),
          task: see.words(see.one(".member-task-preview, .member-task-body")), taskOpen: Boolean(see.one(".member-task-body")), empty: see.words(see.one(".member-session-empty"))
        };
      }),
      unfoldTask: () => page.tap((see) => see.one(".member-task-toggle")),
      stop: () => page.tap((see) => see.one(".member-session-head .sessions-stop")),
      /** Quiet lines of the chat that are nobody's message: a compaction, a script's post. */
      lines: () => page.run((see) => see.all('#message-list > [data-sessions-kind="compaction"], #message-list > [data-sessions-kind="script-post"]').map((row) => see.words(row))),
      toggleLine: (words) => page.tap((see, text) => see.one("button", see.message(text)), words)
    },

    sidePanel: {
      /** What its button says before it is opened: "Side panel (2 running)". */
      button: () => page.run((see) => ({ says: see.name(see.one("#chat-members-button")), accordOpen: Boolean(see.one("#chat-members-dot")) })),
      open: () => page.tap((see) => see.one("#chat-members-button")),
      /** The Accord's line, the agents in order, and the folded groups under them ("Previous agents", "Removed"). */
      read: () => page.run((see) => {
        const sheet = see.one("#members-sheet");
        return sheet && {
          accord: see.words(see.one(".sessions-accord-row .members-sheet-location", sheet)),
          agents: see.all(".sessions-member-row", sheet).map((row) => ({
            name: see.words(row.querySelector(".members-sheet-task")), status: row.dataset.memberStatus, provider: see.provider(row), time: see.words(see.one(".sessions-agent-meta", row)),
            canStop: Boolean(see.one(".sessions-stop:not([disabled])", row)), removed: row.matches(".is-former")
          })),
          groups: see.all(".members-previous-toggle", sheet).map((node) => ({ name: see.words(node.querySelector("span")), count: see.words(node.querySelector(".members-previous-count")), open: node.getAttribute("aria-expanded") === "true" })),
          says: see.words(sheet)
        };
      }),
      unfold: (group) => page.tap((see, name) => see.all("#members-sheet-list .members-previous-toggle").find((node) => see.words(node.querySelector("span")) === name), group),
      openAgent: (name) => turnTo("inside a chat", () => page.tap((see, title) => see.agentRow(title)?.querySelector(".members-sheet-task"), name)),
      stop: (name) => page.tap((see, title) => see.one(".sessions-stop", see.agentRow(title)), name),
      close: () => page.tap((see) => see.one("#members-sheet-close"))
    }
  };
}
