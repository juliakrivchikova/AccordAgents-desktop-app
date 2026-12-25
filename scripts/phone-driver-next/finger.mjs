/** What a finger and an eye find on a screen of the new app: the bar of the root screens, the headings. */
import { anyScreen } from "../phone-driver/anyScreen.mjs";

export function finger(page, { request }) {
  const screen = anyScreen(page);
  return {
    ...screen,
    fit: {
      ...screen.fit,
      /** Whether all of the composer is in sight with nothing over it, once she is done with a request. */
      async composerFree() {
        await request.aside();
        return screen.fit.composerFree();
      },
      /** Controls of a request that lie over one another on its sheet, by what they say. */
      overlaps: (about) => request.look(about, (see) => {
        const controls = see.all("button, textarea, input", see.sheet()).map((node) => ({ says: see.name(node), box: node.getBoundingClientRect() }));
        const over = (one, other) => one.left < other.right - 1 && other.left < one.right - 1 && one.top < other.bottom - 1 && other.top < one.bottom - 1;
        return controls.flatMap(({ says, box }, at) => controls.slice(at + 1).filter((other) => over(box, other.box)).map((other) => `${says} / ${other.says}`));
      }),
      /** How much of the screen's height is taken by what waits above the composer, from 0 to 1. */
      waitingShare: () => page.run((see) => {
        const boxes = [...see.waitingCards(), see.firstRequest(), see.lastAnswer()].filter(Boolean).map((node) => node.getBoundingClientRect());
        return boxes.length ? (Math.max(...boxes.map(({ bottom }) => bottom)) - Math.min(...boxes.map(({ top }) => top))) / innerHeight : 0;
      })
    },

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
