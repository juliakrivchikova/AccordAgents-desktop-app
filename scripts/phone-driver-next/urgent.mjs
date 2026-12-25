/** An urgent alert in the state it is in, above the composer while it waits and else in its place in the chat. */
export function urgent(page) {
  page.teach({
    /** An open one is a part of the screen with that name; a closed one is a line that says only that it was an alert and how it ended. */
    alertsOpen: (see) => see.all("section[aria-label='Urgent alert']", see.front()),
    alertsClosed: (see) => see.rows().filter((row) => !see.one("article, section", row) && see.pieces(see.one("button[aria-expanded]", row) ?? row)[0] === "Urgent alert"),
    waitingCards: (see) => see.alertsOpen().filter((card) => !card.closest("[role=log]")),
    chatCards: (see) => [...see.alertsOpen().filter((card) => card.closest("[role=log]")), ...see.alertsClosed()],
    /** By words that stand on it. A closed alert does not have them until it is opened: it is found while it is the only one in the chat. */
    card: (see, about) => {
      const card = [...see.waitingCards(), ...see.chatCards()].find((node) => see.words(node).includes(about)) ?? (see.alertsClosed().length === 1 ? see.alertsClosed()[0] : undefined);
      if (!card) throw new Error(`no card says "${about}"`);
      return card;
    },
    readCard: (see, card) => ({ title: see.words(see.one("h2", card)) || see.pieces(card)[0], who: see.words(see.one("p", card)), says: see.words(card) }),
    alertCross: (see, card) => see.control("Close alert", card)
  });

  return {
    cards: {
      /** Those that wait above the composer, in the order they stand. */
      waiting: () => page.run((see) => see.waitingCards().map((card) => see.readCard(card))),
      /** Those that stand in the chat's text. */
      inChat: () => page.run((see) => see.chatCards().map((card) => see.readCard(card))),
      read: (about) => page.run((see, words) => see.readCard(see.card(words)), about)
    },
    alerts: {
      /** "Got it" on an urgent alert that waits, named by its words. */
      gotIt: (about) => page.tap((see, words) => see.control("Got it", see.card(words)), about)
    },
    urgent: {
      /**
       * One urgent alert, by its words: what happens `now`, what happened
       * before (`more`), how to set alerts up (`hint`), `secondsLeft` until the call it counts down to, why
       * a "Got it" `failed`, the `gotIt` button ("on", "off" while it is on
       * its way), `canClose` by a cross; `folded` to a line that ends in its
       * `outcome`.
       */
      read: (about) => page.run((see, words) => {
        const card = see.card(words);
        const line = see.one("button[aria-expanded]", card);
        const folded = line?.getAttribute("aria-expanded") === "false";
        // Who and when, the words of the alert, then how it stands.
        const [, , now = "", ...more] = see.all("p", card).map((node) => see.words(node));
        const hint = more.find((said) => said.startsWith("Set up alerts")) ?? "";
        const gotIt = see.control("Got it", card);
        const [, minutes, seconds] = /(\d+):(\d\d)$/.exec(now) ?? [];
        return {
          now, more: more.filter((said) => said !== hint).join(" "), hint, failed: see.words(see.one("[role=alert]", card)),
          ...(/^Calling you in/.test(now) ? { secondsLeft: Number(minutes) * 60 + Number(seconds) } : {}), ...(gotIt ? { gotIt: gotIt.disabled ? "off" : "on" } : {}),
          canClose: Boolean(see.alertCross(card)), folded, outcome: folded ? see.pieces(line).slice(1).join(" ") : ""
        };
      }, about),
      /** Closes an alert that needs no "Got it", by its cross, or folds one that was opened again, by its line. */
      close: (about) => page.tap((see, words) => see.alertCross(see.card(words)) ?? see.one("button[aria-expanded]", see.card(words)), about),
      unfold: (about) => page.tap((see, words) => see.one("button[aria-expanded]", see.card(words)), about)
    }
  };
}
