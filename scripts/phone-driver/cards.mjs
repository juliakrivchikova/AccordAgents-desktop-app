/**
 * What waits for her answer, and what became of it. Above the composer it is
 * one line with the first request, the way to all of them and her last
 * answer; each opens on a sheet of its own. An answered one is a line of the
 * chat. A request is named by words that stand on its sheet.
 */
import { eventually } from "../phone-browser.mjs";

export function cards(page, { closeLayer, tapUntil, request }) {
  page.teach({
    sheet: (see) => (see.layer()?.getAttribute("role") === "dialog" ? see.layer() : undefined),
    heading: (see) => see.words(see.one("h2", see.sheet())),
    /** The three ways to a request: the first one, the list of all, her last answer. */
    firstRequest: (see) => see.all("button", see.front()).find((node) => see.pieces(node).at(-1) === "Review"),
    allRequests: (see) => see.control({ match: "^All \\d+ requests$" }, see.front()),
    lastAnswer: (see) => see.all("button", see.front()).find((node) => see.one("[aria-live]", node)),
    listedRequests: (see) => (/^\d+ requests?$/.test(see.heading()) ? see.all("[aria-label=Requests] button", see.sheet()) : []),
    /** The buttons under a request that are answers: not the ways out of its sheet, nor those of a form. */
    answerButtons: (see) => {
      const form = Boolean(see.control("Submit", see.sheet()));
      const others = new RegExp(`^(Back|Close|Done|Back to chat|Submit|Attach files|Next: .*|(Add|Hide|Edit) note|Note: .*|Copy.*${form ? "|Cancel" : ""})$`);
      // The picture of an option, known by its shape, opens large.
      return see.all("button:not([role]):not(p button)", see.sheet()).filter((node) => !others.test(see.name(node)) && !node.style.aspectRatio);
    },
    /** What an answer says; the number some stand under is no part of it. */
    answerWords: (see, node) => {
      const said = see.pieces(node);
      return said[1] === "." ? said.slice(2) : said;
    },
    answers: (see, part) => (part === see.sheet() ? [...see.all("[role=radio], [role=checkbox]", part), ...see.answerButtons()] : see.all("[role=radio], [role=checkbox]", part)),
    /** One question of a request that asks several; the sheet itself where it asks one. */
    question: (see, of) => (of ? see.all("section", see.sheet()).find((part) => see.words(see.one("h3", part)) === of) : see.sheet()),
    /** A field by the words that stand on it: its label, or in it while it is empty. */
    fieldName: (see, node) => {
      const [label] = node.labels;
      return label && label.getBoundingClientRect().width > 1 ? see.words(label) : node.placeholder;
    },
    cardField: (see, name, of) => see.all("textarea, input", see.question(of)).find((node) => see.fieldName(node) === name || [...node.labels].some((one) => one.textContent === name)),
    readAnswers: (see, nodes) => nodes.map((node) => {
      const [label, ...more] = see.answerWords(node);
      const about = more.filter((said) => said !== "Recommended").join(" ");
      return { label, off: node.disabled, ...(node.hasAttribute("aria-checked") ? { picked: node.getAttribute("aria-checked") === "true" } : {}), ...(more.includes("Recommended") ? { recommended: true } : {}), ...(about ? { about } : {}) };
    }),
    readFields: (see, part) => see.all("textarea, input", part).map((node) => {
      // What it is scrolled in ends above the buttons of a sheet.
      const [box, room] = [node, see.scroller(node.parentElement)].map((one) => one.getBoundingClientRect());
      return { name: see.fieldName(node), hint: node.placeholder, words: node.value, typing: document.activeElement === node, inSight: box.top >= Math.max(room.top, 0) - 1 && box.bottom <= Math.min(room.bottom, innerHeight) + 1 };
    }),
    readPart: (see, part) => ({ answers: see.readAnswers(see.answers(part)), fields: see.readFields(part) }),
    /** The request on the open sheet. */
    readRequest: (see) => {
      const sheet = see.sheet();
      const says = see.words(sheet);
      const [submit, cancel] = ["Submit", "Cancel"].map((name) => see.control(name, sheet));
      // Who asks and where it runs stand right under the title: a handle, or a task that leads to its session.
      const line = see.all("p", sheet).find((node) => !node.closest("section, [role=alert], [role=status]"));
      const task = line && see.one("button", line);
      const sent = " Your answer is on its way.";
      return {
        title: see.heading(), who: task ? see.words(task) : /^@[^\s,]+(, on .+)?$/.exec(see.words(line))?.[0].replace(/, on .+$/, "") ?? "", says, provider: see.providerIn(see.one("h2", sheet).parentElement),
        ...see.readPart(sheet),
        questions: see.all("section", sheet).filter((part) => see.one("h3", part)).map((part) => ({ asks: see.words(see.one("h3", part)), ...see.readPart(part) })),
        ...(submit ? { canSubmit: !submit.disabled } : {}), canCancel: Boolean(cancel && !cancel.disabled),
        why: [...see.all("[role=alert], [role=status]", sheet), ...see.all("[aria-describedby]", sheet).map((node) => document.getElementById(node.getAttribute("aria-describedby")))]
          .filter((node, index, all) => node && all.indexOf(node) === index).map((node) => see.words(node).replace(sent, "").replace(/\.$/, (dot) => (see.words(node).includes(sent) ? "" : dot))).filter(Boolean).join(" "),
        faded: says.includes(sent) || Boolean(see.one("button[aria-busy=true]", sheet)),
        fits: sheet.getBoundingClientRect().left >= 0 && [sheet, ...see.all("*", sheet)].every((node) => node.getBoundingClientRect().right <= innerWidth + 0.5),
        ...(see.one("li, strong", sheet) ? { plan: { points: see.all("li", sheet).map((node) => see.words(node)), bold: see.all("strong", sheet).map((node) => see.words(node)) } } : {})
      };
    },
    /** The answered ones in the chat's text: what was asked, then who asked, what was answered and when. */
    recordsIn: (see, root) => see.all("button[aria-expanded]", root).filter((node) => /(^|, )\d\d:\d\d$/.test(see.words(node)) && see.pieces(node).length === 2 && !node.closest("[role=group]")).map((node) => node.parentElement),
    records: (see) => see.recordsIn(see.log()),
    record: (see, about) => see.records().find((node) => see.words(node).includes(about)),
    readRecord: (see, node) => {
      const line = see.one("[aria-expanded]", node);
      const answers = see.all("button:not(p button)", node).filter((button) => button !== line);
      return { title: see.pieces(node)[0], says: see.words(node), answers: see.readAnswers(answers), fields: see.readFields(node), open: line.getAttribute("aria-expanded") === "true" };
    }
  });

  /** What she does on a sheet of requests, as against all else. */
  const atSheet = async (find, ...args) => {
    const left = request.isLeft;
    request.isLeft = false;
    await page.tap(find, ...args);
    request.isLeft = left;
  };
  const close = async () => {
    request.isLeft = false;
    if (await page.run((see) => Boolean(see.sheet()))) await closeLayer();
  };
  const opened = (heading) => eventually(() => page.run((see, before) => {
    if (!see.sheet() || ["", before].includes(see.heading())) throw new Error("the sheet of the request does not open");
  }, heading));
  /** Whether the sheet of the request that says this is open. One she has answered offers the next, which it is not. */
  const says = (about) => page.run((see, words) => {
    if (!see.sheet() || see.listedRequests().length) return false;
    const next = see.control({ match: "^Next: " }, see.sheet());
    return see.words(see.sheet()).replace(next ? see.words(next) : "", "").includes(words);
  }, about);
  /**
   * Opens a sheet by one of the three ways to a request. The app takes each
   * of them away by itself once nothing is left to open there, also from
   * under her finger: then nothing opens, or what stands there now, and this
   * is false.
   */
  const openBy = async (way) => {
    await tapUntil((see, by) => see.covered() || !see[by](), (see, by) => see[by](), way);
    return eventually(() => page.run((see, by) => {
      const opened = Boolean(see.sheet() && see.heading());
      if (by === "allRequests" ? see.listedRequests().length : opened) return true;
      if (see[by]() || (see.covered() && !opened)) throw new Error(`the sheet does not open: ${by}`);
      return false;
    }, way));
  };

  /**
   * Goes through all that waits, in its order, then her last answer that is
   * still on its way or not applied: opens each and hands it to `visit`, until
   * that says true. The sheet of that one stays open, else none.
   */
  const walk = async (visit, first = "") => {
    await close();
    const ways = await page.run((see) => ({ several: Boolean(see.allRequests()), one: Boolean(see.firstRequest()), answered: Boolean(see.lastAnswer()) }));
    // What she was about to tap was settled meanwhile: she looks again at what waits.
    if ((ways.several || ways.one) && !await openBy(ways.several ? "allRequests" : "firstRequest")) return walk(visit, first);
    if (ways.several) {
      const labels = await page.run((see) => see.listedRequests().map((node) => see.words(node)));
      const order = labels.map((label, at) => ({ at, named: first !== "" && label.includes(first) })).sort((one, other) => other.named - one.named || one.at - other.at);
      for (const [step, { at }] of order.entries()) {
        const heading = await page.run((see) => see.heading());
        await atSheet((see, place) => see.listedRequests()[place], at);
        await opened(heading);
        if (await visit()) return true;
        if (step < order.length - 1) {
          await atSheet((see) => see.control("Back", see.sheet()));
          await eventually(() => page.run((see) => { if (!see.listedRequests().length) throw new Error("the list of requests does not come back"); }));
        }
      }
      await close();
    } else if (ways.one) {
      if (await visit()) return true;
      await close();
    }
    if (ways.answered && await openBy("lastAnswer")) {
      if (await visit()) return true;
      await close();
    }
    return false;
  };
  /** Opens the sheet of the request that says this, unless it is open. */
  const open = async (about) => {
    if (await says(about)) return true;
    return walk(() => says(about), about);
  };
  /** One she acts on: its sheet stays open. */
  const at = async (about) => {
    await eventually(async () => { if (!await open(about)) throw new Error(`no request says "${about}"`); });
    request.isLeft = true;
  };
  /** Reads one on its sheet, which is left as it was found. */
  const readOn = async (about, look, ...args) => {
    const wasOpen = await says(about);
    if (!await open(about)) return undefined;
    const read = await page.run(look, ...args);
    if (wasOpen) request.isLeft = true;
    else await close();
    return read;
  };
  /** The note opens by a button of its own. */
  const openNote = (field, of) => page.run((see, name, question) => !see.cardField(name, question) && Boolean(see.control({ match: "^(Add|Edit) note$" }, see.question(question)) ?? see.control({ match: "^Note: " }, see.question(question))), field, of ?? null)
    .then((closed) => closed && atSheet((see, question) => see.control({ match: "^(Add|Edit) note$" }, see.question(question)) ?? see.control({ match: "^Note: " }, see.question(question)), of ?? null));

  request.look = readOn;

  const read = async (about) => {
    const alert = await page.run((see, words) => [...see.waitingCards(), ...see.chatCards()].filter((node) => see.words(node).includes(words)).map((node) => see.readAlert(node))[0], about);
    const found = alert ?? await readOn(about, (see) => see.readRequest())
      ?? await page.run((see, words) => (see.record(words) ? see.readRecord(see.record(words)) : undefined), about);
    if (!found) throw new Error(`no card says "${about}"`);
    return found;
  };

  return {
    cards: {
      /** Those that wait above the composer, in the order they stand: urgent alerts, requests, her last answer until it is applied. */
      async waiting() {
        const found = await page.run((see) => see.waitingCards().map((card) => see.readAlert(card)));
        await walk(async () => { found.push(await page.run((see) => see.readRequest())); });
        return found;
      },
      /** Those that stand in the chat's text. */
      inChat: () => page.run((see) => [...see.chatCards().map((card) => see.readAlert(card)), ...see.records().map((node) => see.readRecord(node))]),
      /**
       * One card, wherever it stands: `title`, `who` asks, all it `says`,
       * its `answers` ({ label, about, recommended, picked, off }), its
       * open `fields` ({ name, words, typing, inSight }), its `questions`
       * where it asks several, `canSubmit`, `canCancel`, `why` it cannot be
       * sent or was not taken, `faded` while the answer is on its way, `fits`
       * the screen from side to side, the `plan` with its points and what is
       * bold in it, `open` where a folded one can be unfolded.
       */
      read,
      /** The one whose sheet is open now, read as it stands, with no tap: what a notification opened. Undefined where none is. */
      opened: () => page.run((see) => (see.sheet() && !see.listedRequests().length ? see.readRequest() : undefined)),
      /** Picks an answer, or gives it at once where a tap is the answer. `of` names the question on a card with several. */
      async pick(about, answer, { of } = {}) {
        await at(about);
        await atSheet((see, label, question) => see.answers(see.question(question)).find((node) => see.answerWords(node)[0] === label), answer, of ?? null);
      },
      /** Types into a field of the card by its name: "Add a note", "Your answer"... */
      async write(about, field, text, { of } = {}) {
        await at(about);
        await openNote(field, of);
        request.isLeft = false;
        await page.write(text, (see, name, question) => see.cardField(name, question), field, of ?? null);
        request.isLeft = true;
      },
      /** Attaches a file to her answer. */
      async attach(about, file, { of } = {}) {
        await at(about);
        request.isLeft = false;
        await page.pickFiles([file], (see, question) => see.control("Attach files", see.question(question)), of ?? null);
        request.isLeft = true;
      },
      /** The answer an open field stands right under. */
      fieldUnder: (about, field) => readOn(about, (see, name) => {
        const top = see.cardField(name).getBoundingClientRect().top;
        return see.answers(see.sheet()).filter((node) => node.getBoundingClientRect().bottom <= top + 1).map((node) => see.answerWords(node)[0]).at(-1);
      }, field),
      /** Opens the picture of an option large; `large` is what stands there: its words, "2 of 3" among them, and the button that picks it. */
      async openPicture(about, label) {
        await at(about);
        await atSheet((see, name) => see.all("button", see.sheet()).find((node) => see.name(node) === `Open ${name}` && see.one("img", node)?.naturalWidth), label);
        // She is not done with the request: what she does next is on its picture.
        request.isLeft = false;
      },
      large: () => page.run((see) => ({ says: see.words(see.one("footer", see.layer())), width: see.one("img", see.layer())?.naturalWidth })),
      /** A finger aside over it brings the next one. It rests before it is lifted: for some 160 ms after a flick Chrome takes a tap for the stop of what coasts, and presses nothing. */
      flip: async (points) => page.touch(await page.locate((see) => see.one("img", see.layer())?.parentElement), { move: { x: points }, restMs: 150 }),
      /** Choose, or Chosen, under it. */
      async choose(name) {
        await atSheet((see, words) => see.control(words, see.layer()), name);
        request.isLeft = true;
      },
      async submit(about) {
        await at(about);
        await atSheet((see) => see.control("Submit", see.sheet()));
      },
      async cancel(about) {
        await at(about);
        await atSheet((see) => see.control("Cancel", see.sheet()));
      },
      /** Unfolds an answered card, or folds it. */
      unfold: (about) => page.tap((see, words) => see.one("[aria-expanded]", see.record(words)), about),
      /** What an unfolded answered card shows: the question, the answers there were, and the ones given. */
      answered: (about) => page.run((see, words) => {
        const card = see.record(words);
        const options = see.all("li", card);
        return { says: see.words(card), answers: options.map((node) => see.answerWords(node)[0]), given: options.filter((node) => see.one("[role=img][aria-label=Picked]", node)).map((node) => see.answerWords(node)[0]) };
      }, about),
      async gone(about) {
        await eventually(async () => {
          await close();
          if (await open(about) || await page.run((see, words) => [...see.waitingCards(), ...see.chatCards(), ...see.records()].some((node) => see.words(node).includes(words)), about)) throw new Error(`a card still says "${about}"`);
        });
      }
    },
    /** Whose questions wait above the composer: the words each comes with and whose model asks. */
    async askers() {
      const found = [];
      await walk(async () => { found.push(await page.run((see) => see.readRequest())); });
      return found.filter(({ who }) => who).map(({ who, provider }) => ({ says: who, provider }));
    },
    requests: {
      /** What a CLI asks for, line by line as it stands there; "" where it shows no more than its title. */
      read: (about) => readOn(about, (see) => see.all("pre", see.sheet()).map((node) => {
        const [name, cut] = [node.parentElement.previousElementSibling, node.parentElement.nextElementSibling];
        // Why it asks and where it would run stand under the last of them.
        const after = node.parentElement.parentElement.nextElementSibling;
        return `${name ? `${name.innerText}: ` : ""}${node.innerText}${cut ? `\n${cut.innerText}` : ""}${after?.tagName === "P" ? `\n${after.innerText}` : ""}`;
      }).join("\n"))
    }
  };
}
