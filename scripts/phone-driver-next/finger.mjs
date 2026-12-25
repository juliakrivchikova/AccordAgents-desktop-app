/** What a finger and an eye find on a screen of the new app: the bar of the root screens, the headings. */
import { anyScreen } from "../phone-driver/anyScreen.mjs";

export function finger(page) {
  return {
    ...anyScreen(page),

    bar: {
      /** The bar that leads to Chats and Settings: what it offers. Undefined on a screen that has none. */
      read: () => page.run((see) => {
        const bar = see.one("nav", see.front());
        return bar && { offers: see.all("button", bar).map((node) => see.name(node)) };
      })
    },

    headings: {
      /** From now on every heading the screen in front gets is kept, however short it stands. Gives the function that tells them, the one of now first. */
      async watch() {
        await page.run((see) => {
          const said = () => see.words(see.one("h1", see.front()));
          globalThis.headingsSeen = [said()];
          new MutationObserver(() => { globalThis.headingsSeen.push(said()); }).observe(document.body, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["inert"] });
        });
        return () => page.run(() => globalThis.headingsSeen);
      }
    }
  };
}
