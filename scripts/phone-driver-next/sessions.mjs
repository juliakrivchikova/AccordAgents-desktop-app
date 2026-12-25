/** A chat led by a main session: the work a reply gave to others, a member's own session, the sheet of all sessions. Members are named by their task. */
export function sessions(page, { turnTo, closeLayer }) {
  page.teach({
    /** What a state is, by the words the app has for it. */
    stateNamed: (see, words) => ["Running", "Waiting", "Done", "Failed", "Stopped", "Idle"].find((state) => words.startsWith(state))?.toLowerCase() ?? "",
    /** Tasks given to others, or the answer to a member: a named group of lines, each with a sign of its state at the end. */
    workGroup: (see, row) => see.one("[role=group]", row),
    workRows: (see, root) => !see.workGroup(root) ? [] : see.all("button", see.workGroup(root)).filter((node) => !see.name(node).startsWith("Stop ")).map((node) => {
      const sign = see.all("[role=img], [role=status]", node).at(-1);
      const [title, ...said] = see.pieces(node);
      const time = said.find((part) => /^\d+[smhd]\b/.test(part)) ?? "";
      return { node, title, status: see.stateNamed(sign ? see.name(sign) : ""), provider: see.providerIn(node) ?? "", result: said.filter((part) => part !== time).join(" "), time };
    }),
    /** How long a turn takes, or what holds it up: the first line of its message. */
    turnHead: (see, row) => {
      const fold = see.all("button[aria-expanded]", row).find((node) => see.words(node).startsWith("Worked"));
      const said = see.words(see.one("article", row)).match(/^(?:[A-Z][\w ]*? )?((?:Worked|Working) for (?:\d+[smhd] ?)+|Worked|Compacting|Waiting for you)/)?.[1] ?? "";
      return { fold, said: fold ? see.words(fold) : said.trim() };
    },
    foldOf: (see, name) => see.all("button[aria-expanded]", see.layer()).find((node) => see.pieces(node)[0] === name),
    /** The task a member was given, at the start of its session. */
    givenTask: (see) => see.all("[role=log] button[aria-expanded]", see.front()).find((node) => /^Task\b/.test(see.pieces(node).at(-1))),
    /** One session's line in the sheet: its title, its state in words, how long. */
    agentRows: (see) => {
      const removed = see.foldOf("Removed");
      const gone = removed && document.getElementById(removed.getAttribute("aria-controls"));
      return see.all("button:not([aria-expanded])", see.layer()).filter((node) => !/^(Close|Stop\b.*)$/.test(see.name(node)) && see.pieces(node)[0] !== "Accord").map((node) => {
        const [name, ...said] = see.pieces(node);
        const time = said.find((part) => /^\d+[smhd]\b/.test(part)) ?? "";
        const stop = see.control({ match: "^Stop " }, node.parentElement);
        return { node, stop, name, status: see.stateNamed(said.filter((part) => part !== time).join(" ")), provider: see.providerIn(node) ?? "", time, canStop: Boolean(stop && !stop.disabled), removed: Boolean(gone?.contains(node)) };
      });
    }
  });

  return {
    sessions: {
      /** What a reply shows of its work, by words of the reply: `worked` ("Worked for 54s"), `open` once unfolded, `summary`, its `tasks` in order. */
      work: (words) => page.run((see, text) => {
        const row = see.message(text);
        const { fold, said } = see.turnHead(row);
        return {
          worked: said, foldable: Boolean(fold), open: fold?.getAttribute("aria-expanded") === "true",
          summary: see.workGroup(row)?.getAttribute("aria-label") ?? "", tasks: see.workRows(row).map(({ node, ...task }) => task)
        };
      }, words),
      unfold: (words) => page.tap((see, text) => see.turnHead(see.message(text)).fold, words),
      /** Opens a member's session by the task's row under a reply. */
      openTask: (title) => turnTo("inside a chat", () => page.tap((see, name) => see.rows().flatMap((row) => see.workRows(row)).find((row) => row.title === name)?.node, title)),
      /** Opens it by the member's chip in a message. */
      openMember: (words, title) => turnTo("inside a chat", () => page.tap((see, text, name) => see.control(name, see.message(text)), words, title)),
      /** A member's session, opened: whose model, how it runs and where, what it does now, its task (its first words until `taskOpen`). */
      read: () => page.run((see) => {
        const header = see.one("header", see.front());
        const about = see.one("h1", header).nextElementSibling;
        const state = [...header.children].slice(1).map((node) => see.pieces(node)).flat();
        const stop = see.control("Stop", header);
        const task = see.givenTask();
        const taskOpen = task?.getAttribute("aria-expanded") === "true";
        return {
          provider: see.providerIn(about) ?? "", about: see.words(about), status: state.filter((part) => !/^Stop/.test(part)).join(" "), canStop: Boolean(stop && !stop.disabled),
          task: taskOpen ? see.words(document.getElementById(task.getAttribute("aria-controls"))) : task ? see.pieces(task)[0] : "", taskOpen, empty: see.rows().length ? "" : see.words(see.one("h2", see.front()))
        };
      }),
      unfoldTask: () => page.tap((see) => see.givenTask()),
      stop: () => page.tap((see) => see.control("Stop", see.one("header", see.front()))),
      /** Quiet lines of the chat that are nobody's message: a compaction, a script's post. */
      lines: () => page.run((see) => see.rows().filter((row) => !see.one("article, [role=group], section", row) && !row.contains(see.givenTask())).map((row) => see.words(row))),
      toggleLine: (words) => page.tap((see, text) => see.one("button", see.message(text)), words)
    },

    sidePanel: {
      /** What its button says before it is opened: "Sessions, 2 running, an Accord is open". */
      button: () => page.run((see) => { const says = see.name(see.membersButton()); return { says: says.replace(/, an Accord is open$/, ""), accordOpen: says.endsWith(", an Accord is open") }; }),
      open: () => page.tap((see) => see.membersButton()),
      /** The Accord's line, the agents in order, and the folded groups under them ("Previous agents", "Removed"). */
      read: () => page.run((see) => {
        const sheet = see.layer();
        if (!sheet) return undefined;
        const accord = see.all("button", sheet).find((node) => see.pieces(node)[0] === "Accord");
        return {
          accord: accord ? see.pieces(accord).slice(1).join(" · ") : "",
          agents: see.agentRows().map(({ node, stop, ...agent }) => agent),
          groups: see.all("button[aria-expanded]", sheet).map((node) => { const [name, count] = see.pieces(node); return { name, count, open: node.getAttribute("aria-expanded") === "true" }; }),
          says: see.words(sheet)
        };
      }),
      unfold: (group) => page.tap((see, name) => see.foldOf(name), group),
      openAgent: (name) => turnTo("inside a chat", () => page.tap((see, title) => see.agentRows().find((agent) => agent.name === title)?.node, name)),
      stop: (name) => page.tap((see, title) => see.agentRows().find((agent) => agent.name === title)?.stop, name),
      close: closeLayer
    }
  };
}
