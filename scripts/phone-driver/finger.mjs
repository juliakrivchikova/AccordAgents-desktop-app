/** What a finger and an eye find on a screen of today's page: the bar under a chat, its heading, a card's request with its lines. */
import { anyScreen } from "./anyScreen.mjs";

export function finger(page) {
  page.teach({ composer: (see) => see.one("#composer-form") });

  return {
    ...anyScreen(page),

    requests: {
      /** What a CLI's card shows of all it asks for, line by line as it stands there; "" where it shows no more than its title. */
      read: (about) => page.run((see, words) => see.one(".control-card-details", see.card(words))?.innerText ?? "", about)
    },

    bar: {
      /** The bar that leads to Chats and Settings: what it offers and, in a chat, whether it stands clear under the composer. Undefined while it has stepped aside. */
      read: () => page.run((see) => {
        const bar = see.one("#home-dock");
        const composer = see.one("#composer-form");
        return bar && { offers: see.all("button", bar).map((node) => see.name(node)), ...(composer ? { underComposer: bar.getBoundingClientRect().top >= composer.getBoundingClientRect().bottom - 1 } : {}) };
      })
    },

    headings: {
      /** From now on every heading an open chat gets is kept, however short it stands. Gives the function that tells them, the one of now first. */
      async watch() {
        await page.run((see) => {
          const heading = document.querySelector("#chat-title");
          globalThis.headingsSeen = [see.words(heading)];
          new MutationObserver(() => { globalThis.headingsSeen.push(see.words(heading)); }).observe(heading, { childList: true, characterData: true, subtree: true });
        });
        return () => page.run(() => globalThis.headingsSeen);
      }
    }
  };
}
