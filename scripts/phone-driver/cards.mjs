/** What waits for her answer, and what became of it: permissions, choices, questions, plans, urgent alerts. A card is named by words that stand on it. */
import { eventually } from "../phone-browser.mjs";

export function cards(page) {
  page.teach({
    waitingCards: (see) => see.all("#awaiting-dock > *, #new-chat-machine-dock > *"),
    chatCards: (see) => see.all("#message-list .control-card, #message-list .used-card, #message-list .urgent-alert-card"),
    card: (see, about) => {
      const card = [...see.waitingCards(), ...see.chatCards()].find((node) => see.words(node).includes(about));
      if (!card) throw new Error(`no card says "${about}"`);
      return card;
    },
    /** One question of a card that asks several; the card itself where it asks one. */
    question: (see, about, of) => (of ? see.all(".control-card-question", see.card(about)).find((node) => see.words(node).includes(of)) : see.card(about)),
    answers: (see, part) => see.all(".control-card-choice, .control-card-option", part),
    answerLabel: (see, node) => (node.querySelector("strong") || node.firstChild).textContent.trim(),
    cardField: (see, part, name) => see.all("label", part).find((node) => see.words(node).startsWith(name) || see.name(node.querySelector("textarea, input")) === name)?.querySelector("textarea, input"),
    readPart: (see, part) => {
      const inSight = (node) => {
        const box = node.getBoundingClientRect();
        const dock = (node.closest("#awaiting-dock") || document.body).getBoundingClientRect();
        return box.top >= dock.top - 1 && box.bottom <= dock.bottom + 1;
      };
      return {
        answers: see.answers(part).map((node) => ({
          label: see.answerLabel(node), off: node.disabled,
          ...(node.hasAttribute("aria-checked") ? { picked: node.getAttribute("aria-checked") === "true" } : {}),
          ...(see.one(".control-card-recommended", node) ? { recommended: true } : {}),
          ...(see.one(".control-card-choice-description, .control-card-option-detail", node) ? { about: see.words(see.one(".control-card-choice-description, .control-card-option-detail", node)) } : {})
        })),
        fields: see.all("textarea, input:not([type=checkbox])", part).map((node) => ({ name: see.words(node.closest("label")?.querySelector("strong")) || see.name(node), hint: node.placeholder, words: node.value, typing: document.activeElement === node, inSight: inSight(node) }))
      };
    },
    readCard: (see, card) => {
      const button = (name) => see.all("button", card).find((node) => see.words(node) === name);
      const submit = button("Submit");
      return {
        title: see.words(card.querySelector(".control-card-title, .card-row-preview, .urgent-alert-title")), who: see.words(card.querySelector(".control-card-who, .urgent-alert-from")), says: see.words(card),
        ...see.readPart(card),
        questions: see.all(".control-card-question", card).map((part) => ({ asks: see.words(part.querySelector(".control-card-question-text")), ...see.readPart(part) })),
        ...(submit ? { canSubmit: !submit.disabled } : {}), canCancel: Boolean(button("Cancel") && !button("Cancel").disabled),
        why: [".control-card-hint", ".control-card-state"].map((part) => see.words(see.one(part, card))).filter(Boolean).join(" "),
        faded: see.strength(card) < 0.95, fits: card.getBoundingClientRect().left >= 0 && [card, ...see.all(".control-card-who", card)].every((node) => node.getBoundingClientRect().right <= innerWidth + 0.5),
        ...(see.one(".control-card-plan", card) ? { plan: { points: see.all(".control-card-plan li", card).map((node) => see.words(node)), bold: see.all(".control-card-plan strong", card).map((node) => see.words(node)) } } : {}),
        /** Folded to its line: `open` once a tap unfolds what was asked and answered. */
        ...(card.querySelector("[aria-expanded]") ? { open: card.querySelector("[aria-expanded]").getAttribute("aria-expanded") === "true" } : {})
      };
    }
  });
  const press = (about, name) => page.tap((see, words, label) => see.all("button", see.card(words)).find((node) => see.words(node) === label), about, name);

  return {
    cards: {
      /** Those that wait above the composer, in the order they stand. */
      waiting: () => page.run((see) => see.waitingCards().map((card) => see.readCard(card))),
      /** Those that stand in the chat's text. */
      inChat: () => page.run((see) => see.chatCards().map((card) => see.readCard(card))),
      /**
       * One card, wherever it stands: `title`, `who` asks, all it `says`,
       * its `answers` ({ label, about, recommended, picked, off }), its
       * open `fields` ({ name, words, typing, inSight }), its `questions`
       * where it asks several, `canSubmit`, `canCancel`, `why` it cannot be
       * sent or was not taken, `faded` while the answer is on its way, `fits`
       * the screen from side to side, the `plan` with its points and what is
       * bold in it, `open` where a folded one can be unfolded.
       */
      read: (about) => page.run((see, words) => see.readCard(see.card(words)), about),
      /** Picks an answer, or gives it at once where a tap is the answer. `of` names the question on a card with several. */
      pick: (about, answer, { of } = {}) => page.tap((see, words, label, question) => see.answers(see.question(words, question)).find((node) => see.answerLabel(node) === label), about, answer, of ?? null),
      /** Types into a field of the card by its name: "Add a note", "Your answer"... */
      write: (about, field, text, { of } = {}) => page.write(text, (see, words, name, question) => see.cardField(see.question(words, question), name), about, field, of ?? null),
      /** The answer an open field stands right under. */
      fieldUnder: (about, field) => page.run((see, words, name) => {
        const card = see.card(words);
        const top = see.cardField(card, name).getBoundingClientRect().top;
        return see.answers(card).filter((node) => node.getBoundingClientRect().bottom <= top + 1).map((node) => see.answerLabel(node)).at(-1);
      }, about, field),
      submit: (about) => press(about, "Submit"),
      cancel: (about) => press(about, "Cancel"),
      /** Unfolds an answered card, or folds it. */
      unfold: (about) => page.tap((see, words) => see.one("[aria-expanded]", see.card(words)), about),
      /** What an unfolded answered card shows: the question, the answers there were, and the ones given. */
      answered: (about) => page.run((see, words) => {
        const card = see.card(words);
        return { says: see.words(see.one(".used-card-body", card)), answers: see.all(".used-card-options li", card).map((node) => see.words(node.querySelector("strong") || node)),
          given: see.all(".used-card-options li.is-picked", card).map((node) => see.words(node.querySelector("strong") || node)) };
      }, about),
      async gone(about) {
        await eventually(() => page.run((see, words) => {
          if ([...see.waitingCards(), ...see.chatCards()].some((node) => see.words(node).includes(words))) throw new Error(`a card still says "${words}"`);
        }, about));
      }
    },
    alerts: {
      /** "Got it" on an urgent alert that waits, named by its words. */
      gotIt: (about) => page.tap((see, words) => see.one("[data-urgent-alert-close]", see.card(words)), about)
    }
  };
}
