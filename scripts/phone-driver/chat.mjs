/** An open chat: its header, its messages, a thread, a reply read as it is written, pictures. */
import { eventually } from "../phone-browser.mjs";
import { drawSlowly } from "./aroundApp.mjs";

export function chat(page, { shows, turnTo, closeLayer, back, scrollBy, tapThere }) {
  page.teach({
    log: (see) => see.one("[role=log]", see.front()),
    /** What stands in the chat in front, oldest first. */
    rows: (see) => see.all("[role=log] > *", see.front()).filter((row) => see.words(row) || see.one("img", row)),
    /** The newest message that says this. */
    message: (see, words) => see.rows().findLast((row) => see.words(row).includes(words)),
    /** Something of it is drawn, or the words that nothing is there. */
    chatDrawn: (see) => see.rows().length > 0 || Boolean(see.one("h2", see.front())),
    /** What a finger moves to scroll this. */
    scroller: (see, node) => {
      let box = node;
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      return box;
    },
    surface: (see) => see.scroller(see.log()),
    /** How far a finger has to move the chat to bring this into sight; 0 when it is there. */
    outOfSight: (see, node) => {
      if (!see.shown(node)) throw new Error("it is not in the chat");
      const [box, room] = [node.getBoundingClientRect(), see.surface().getBoundingClientRect()];
      return box.top < room.top ? room.top - box.top + 40 : box.bottom > room.bottom ? room.bottom - box.bottom - 40 : 0;
    },
    /** Hers goes by "You", a member's by its author. */
    isHers: (see, article) => /^You(, on its way)?$/.test(see.name(article)),
    /** What a member's message is made of, in order: the line over it, its words, its folded steps, notices of the app, tasks, pictures and files. */
    blocks: (see, article) => {
      const TEXT = "p, h4, ol, ul, table, pre, blockquote";
      return [...article.children].filter((node) => see.shown(node)).map((node, index) => {
        if (see.recordsIn(node).length) return { is: "cards", node };
        if (see.one("[aria-controls]", node)) return { is: "steps", node };
        if (see.one("[role=group]", node)) return { is: "tasks", node };
        if (node.matches("button") || see.all("button", node).some((button) => /^(Open|Download) /.test(see.name(button)) && see.one("img, [role=status]", button))) return { is: "files", node };
        // A line of the app is a paragraph by itself, the words of a message are a box of paragraphs. A notice has its sign before it.
        if (node.matches("time")) return { is: "time", node };
        if (node.matches("p")) return { is: see.one("svg", node) ? "notice" : see.one("code", node) ? "picked" : /left out$/.test(see.words(node)) ? "omitted" : "steps", node };
        // What she picked on a page: its tag and words, and under them its address.
        if (node.children.length === 2 && /^<\w/.test(see.words(see.one("p > code:first-child", node)))) return { is: "picked", node };
        if (see.one(TEXT, node)) return { is: "words", node };
        return { is: index === 0 ? "head" : "other", node };
      });
    },
    /** The line over a member's message: whose it is, how its turn stands, what became of it, when. */
    headOf: (see, article) => {
      const line = see.blocks(article).find(({ is }) => is === "head")?.node;
      const said = line ? see.pieces(line) : [];
      const turn = said.findIndex((part) => /^(Working for|Worked|Thinking|Compacting|Waiting for you|Preparing|Queued|No live connection)/.test(part));
      const ended = said.find((part) => part === "Stopped" || part === "Error");
      const time = line && see.words(see.one("time", line));
      const names = turn < 0 ? said.filter((part) => part !== ended && part !== time) : said.slice(0, turn);
      const state = turn < 0 ? "" : said.slice(turn).filter((part) => part !== ended && part !== time).join(" ");
      return { who: names.join(" "), state, mark: ended ?? time ?? "" };
    },
    /** Words as they are read on: what is named in the middle of a line belongs to it, also where it stands in a box of its own. */
    said: (see, node) => {
      let [said, line] = ["", undefined];
      for (const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT); walk.nextNode();) {
        const { currentNode: at } = walk;
        if (at.nodeType === Node.ELEMENT_NODE) { if (at.matches("br")) said += " "; continue; }
        if (!see.shown(at.parentElement) || at.parentElement.closest("[aria-hidden=true]")) continue;
        const own = at.parentElement.closest("p, li, h4, td, th, pre, div");
        said += own === line ? at.data : ` ${at.data}`;
        line = own;
      }
      return said.replace(/\s+/g, " ").trim();
    },
    wordsOf: (see, article) => see.blocks(article).filter(({ is }) => is === "words").map(({ node }) => see.said(node)).join(" "),
    /** How strongly it is drawn: what is on its way is paler than the words of the screen, all of it or its ink. */
    isFaded: (see, node) => {
      let strength = 1;
      for (let at = node; at; at = at.parentElement) strength *= Number(getComputedStyle(at).opacity);
      return strength < 0.95 || getComputedStyle(node).color !== getComputedStyle(see.log()).color;
    },
    readMessage: (see, row) => {
      const article = see.one("article", row);
      const answers = see.all("button", row).find((node) => /^\d+ repl/.test(see.words(node)));
      const replies = answers ? { replies: see.words(answers) } : {};
      // A note, a card, a line of the app: all it says is its words.
      if (!article) {
        const accord = see.one("section[aria-label=Accord] h2", row);
        return { from: "app", who: accord ? see.pieces(accord.previousElementSibling)[0] : "", words: accord ? see.words(accord.parentElement).replace(see.words(accord.previousElementSibling), "").trim() : see.words(row), mark: "", faded: false, running: false, ...replies };
      }
      const hers = see.isHers(article);
      const { who, state, mark } = hers ? { who: "", state: "" } : see.headOf(article);
      const why = see.one("[role=alert]", row);
      const own = () => see.words(see.one("time", article)) || (why ? see.pieces(why).filter((part) => part !== see.words(see.one("button", why))).join("") : "");
      // A part of a turn that went on further down has neither a time nor a line over it. In a member's session the header has that line.
      const running = !hers && !see.one("time", article) && (see.front().getAttribute("aria-label") === "Session" || see.blocks(article).some(({ is }) => is === "head"));
      const stop = see.all("button", row).find((node) => /^(Stop|Stopping…)$/.test(see.words(node)));
      const pictures = see.all("button", article).filter((node) => /^Open /.test(see.name(node)) && node.style.aspectRatio);
      const attached = [...see.all("button", article).filter((node) => /^Download /.test(see.name(node))), ...see.blocks(article).filter(({ is }) => is === "picked").map(({ node }) => node)];
      return {
        from: hers ? "me" : "member", who, words: [see.wordsOf(article), see.words(see.one("[role=group][aria-label=Replied]", row)?.parentElement)].filter(Boolean).join(" "), mark: hers ? own() : running ? state : mark, faded: hers && see.isFaded(article), running,
        ...(stop ? { stop: see.words(stop) } : {}), ...replies,
        ...(pictures.length ? { pictures: pictures.filter((node) => see.one("img", node)?.naturalWidth).length } : {}),
        ...(attached.length ? { attached: attached.map((node) => see.words(node)) } : {})
      };
    }
  });
  /** Where a finger lands on a message so that it is the message it touches: its name, else its words. */
  const onMessage = (see, text) => {
    const article = see.one("article", see.message(text));
    const line = see.blocks(article).find(({ is }) => is === "head")?.node;
    return line ? see.all("span", line).find((node) => !node.children.length && see.words(node)) : see.blocks(article).find(({ is }) => is === "words")?.node;
  };

  return {
    chat: {
      title: () => page.run((see) => see.words(see.one("h1", see.front()))),
      /** A chat that could not be read offers to be read again. */
      canReadAgain: () => page.run((see) => Boolean(see.control("Try again", see.front()))),
      readAgain: () => page.tap((see) => see.control("Try again", see.front())),
      /** How the phone stands with the server, under the title: "Not connected", "Archived"; "Synced" while it has nothing of that to say. */
      connection: () => page.run((see) => see.pieces(see.one("header", see.front())).find((said) => /^(Not connected|Archived)/.test(said)) ?? "Synced"),
      /**
       * The messages as they stand, oldest first: `from` me, member or app,
       * `who` as named there, `words`, `mark` (its time, or what became of
       * it), `faded` while on its way, `running`; and what only some have:
       * `stop` (its Stop, as it reads), `replies`, `pictures` drawn, `attached`.
       * What stands over a member's session is not one: sessions.read says it.
       */
      messages: () => page.run((see) => see.rows().filter((row) => !row.contains(see.givenTask())).map((row) => see.readMessage(row))),
      /** The newest one that says this; fails while there is none. */
      message: (words) => page.run((see, text) => {
        const row = see.message(text);
        if (!row) throw new Error(`no message says "${text}"`);
        return see.readMessage(row);
      }, words),
      /** A tap on a message: its thread, in the classic view. */
      openMessage: (words) => turnTo("inside a chat", () => page.tap(onMessage, words)),
      /** Opens a thread by the replies said under its message. */
      openReplies: (words) => turnTo("inside a chat", () => page.tap((see, text) => see.all("button", see.message(text)).find((node) => /^\d+ repl/.test(see.words(node))), words)),
      /** Offered under a message nobody has answered in its thread. */
      replyInThread: () => page.tap((see) => see.control("Reply in thread", see.front())),
      back,
      stopReply: (words) => page.tap((see, text) => see.control({ match: "^Stop$" }, see.message(text)), words),
      /** Opens a reply in progress, to read it as it is written. */
      async openLive(words) {
        await page.tap(onMessage, words);
        await shows("live reply");
      },
      live: () => page.run((see) => {
        const sheet = see.layer();
        const state = see.one("[role=status]", sheet);
        return { who: see.pieces(see.one("h2", sheet))[0], state: see.words(state), words: see.words(see.all("p", sheet).at(-1)), canStop: Boolean(see.control("Stop", sheet)) };
      }),
      stopLive: () => page.tap((see) => see.control("Stop", see.layer())),
      showEarlier: () => tapThere((see) => see.control("Earlier messages", see.front())),
      canShowEarlier: () => page.run((see) => Boolean(see.control("Earlier messages", see.front()))),
      jumpToLatest: () => page.tap((see) => see.control({ match: "^Latest" }, see.front())),
      /** Drags the messages with a finger: down (to older ones) by a positive number of points. */
      scroll: scrollBy,
      /** Whether the end of the chat is in sight. */
      atLatest: () => page.run((see) => {
        const surface = see.surface();
        return surface.scrollHeight - surface.scrollTop - surface.clientHeight < 40;
      }),
      /** Whether the chat keeps to the width of the screen: nothing in it is reached by scrolling sideways. */
      fits: () => page.run((see) => {
        const surface = see.surface();
        return surface.scrollWidth <= surface.clientWidth;
      }),
      /** Whether this message is in sight now. */
      inSight: (words) => page.run((see, text) => {
        const box = see.message(text)?.getBoundingClientRect();
        const surface = see.surface().getBoundingClientRect();
        return Boolean(box) && box.bottom > surface.top + 8 && box.top < surface.bottom - 8;
      }, words),
      /** Whether the chat was opened at this message, and shows which one it is. */
      pointedAt: (words) => page.run((see, text) => see.message(text)?.getAttribute("aria-current") === "true", words),
      async openPicture(words) {
        await page.tap((see, text) => see.all("button", see.message(text)).find((node) => /^Open /.test(see.name(node)) && see.one("img", node)?.naturalWidth), words);
        await shows("picture");
      },
      /** A chip in a message's text or under it (a chat, a member, a document, a file), by what it says. */
      async openChip(words, label) {
        // With a menu open the first tap beside it only closes it.
        if (await page.run((see) => see.layer()?.getAttribute("role") === "menu")) await closeLayer();
        await page.tap((see, text, name) => see.control(name, see.message(text)), words, label);
      },
      drawSlowly: () => drawSlowly(page),
      /** Waits until a message says this. */
      says: (words) => eventually(() => page.run((see, text) => { if (!see.message(text)) throw new Error(`no message says "${text}" yet`); }, words))
    }
  };
}
