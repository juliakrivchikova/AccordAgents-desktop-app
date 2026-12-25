/** An urgent alert in the state it is in, and the notification that a machine waits to be started. A machine's own card is read and answered with `cards`. */
export function alerts(page) {
  page.teach({
    alertCross: (see, card) => see.control({ match: "^(Close|Fold) alert$" }, card)
  });

  return {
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
        const part = (selector) => see.words(see.one(selector, card));
        const gotIt = see.control("Got it", card);
        const [minutes, seconds] = part(".urgent-alert-countdown").split(":").map(Number);
        return {
          now: part(".urgent-alert-status-main"), more: part(".urgent-alert-status-detail"), hint: part(".urgent-alert-hint"), failed: part(".urgent-alert-error"),
          ...(seconds === undefined ? {} : { secondsLeft: minutes * 60 + seconds }), ...(gotIt ? { gotIt: gotIt.disabled ? "off" : "on" } : {}),
          canClose: Boolean(see.alertCross(card)), folded: Boolean(see.one(".urgent-alert-folded", card)), outcome: part(".urgent-alert-folded-outcome")
        };
      }, about),
      /** The cross of an alert that needs no "Got it": closes it, or folds one that was opened again. */
      close: (about) => page.tap((see, words) => see.alertCross(see.card(words)), about),
      unfold: (about) => page.tap((see, words) => see.one(".urgent-alert-folded", see.card(words)), about)
    },

    machines: {
      /** Taps the notification that a machine waits for its start, while the app is open. */
      tapNotification: () => page.run(() => { navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "accord-open-machine-starts" } })); })
    }
  };
}
