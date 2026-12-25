/**
 * What a finger and an eye find on any screen of any page: the keyboard and
 * the caret, and whether all of a screen can be seen and touched. The drivers
 * of both apps share it, and each teaches `message`, `card`, `waitingCards`
 * and `composer` for its own page.
 */
export function anyScreen(page) {
  return {
    keyboard: {
      /** How far from the top of the screen the field stands that has it; undefined while it is away. */
      field: () => page.run(() => (document.activeElement.matches("input, textarea") ? document.activeElement.getBoundingClientRect().top : undefined)),
      /** From now on every time a field lets go of it is counted: on the iPhone it slides away then, even if it comes back at once. Gives the function that says how often. */
      async watch() {
        await page.run(() => { globalThis.keyboardLeft = 0; document.addEventListener("focusout", () => { globalThis.keyboardLeft += 1; }); });
        return () => page.run(() => globalThis.keyboardLeft);
      },
      /** The caret in the field that has it, as so many characters before it. */
      caret: () => page.run(() => document.activeElement.selectionStart),
      /** A finger puts the caret elsewhere in that field. */
      putCaret: (at) => page.run((see, place) => { document.activeElement.setSelectionRange(place, place); }, at)
    },

    fit: {
      /**
       * What of this screen cannot be seen: things past its left or right
       * side, words cut off with nothing to say so, and lists that slide
       * sideways under the finger that scrolls them. Code and tables may be wider than the screen, in a box of
       * their own; words cut with an ellipsis are cut on purpose.
       */
      sideways: () => page.run((see) => {
        const about = (node, how) => `${node.tagName.toLowerCase()} "${see.words(node).slice(0, 60)}" ${how}`;
        const wide = (node) => node.closest("pre, table") || node.querySelector("pre, table");
        const cutOnPurpose = (node) => {
          for (let at = node; at; at = at.parentElement) {
            const { textOverflow, overflowX } = getComputedStyle(at);
            const box = at.getBoundingClientRect();
            if (textOverflow === "ellipsis" && overflowX !== "visible" && box.left >= -1 && box.right <= innerWidth + 1) return true;
          }
          return false;
        };
        const out = see.all("body *").filter((node) => {
          const { left, right, width } = node.getBoundingClientRect();
          return width > 1 && (left < -1 || right > innerWidth + 1) && !wide(node) && !cutOnPurpose(node);
        });
        // Of a thing and what it holds, the innermost says which it is.
        const past = out.filter((node) => !out.some((other) => other !== node && node.contains(other)));
        const slide = see.all("body, body *").filter((node) => /auto|scroll/.test(getComputedStyle(node).overflowX) && node.scrollWidth > node.clientWidth + 1 && !node.matches("pre, table") && !(node.children.length === 1 && node.firstElementChild.matches("pre, table")));
        const lost = see.all("body *").filter((node) => {
          const { textOverflow, overflowX } = getComputedStyle(node);
          return /hidden|clip/.test(overflowX) && textOverflow !== "ellipsis" && node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 1 && !wide(node) && [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.data.trim());
        });
        const { scrollWidth } = document.scrollingElement;
        return [...past.map((node) => { const { left, right } = node.getBoundingClientRect(); return about(node, `stands from ${Math.round(left)} to ${Math.round(right)}`); }),
          ...lost.map((node) => about(node, "is cut off")), ...slide.map((node) => about(node, `slides by ${node.scrollWidth - node.clientWidth}`)), ...(scrollWidth > innerWidth ? [`the page is ${scrollWidth} wide`] : [])];
      }),
      /** Whether all of the composer is in sight with nothing over it. */
      composerFree: () => page.run((see) => {
        const composer = see.composer();
        const { left, right, top, bottom } = composer.getBoundingClientRect();
        return top >= 0 && bottom <= innerHeight && [top + 2, (top + bottom) / 2, bottom - 2].every((y) => composer.contains(document.elementFromPoint((left + right) / 2, y)));
      }),
      /** How far from the top of the screen a message stands. */
      place: (words) => page.run((see, text) => see.message(text).getBoundingClientRect().top, words),
      /** How big a control is under a finger, by its name: [width, height]. */
      target: (name) => page.run((see, called) => { const { width, height } = see.control(called).getBoundingClientRect(); return [width, height]; }, name),
      /** Controls of a card that lie over one another, by what they say. */
      overlaps: (about) => page.run((see, words) => {
        const controls = see.all("button, textarea, input", see.card(words)).map((node) => ({ says: see.name(node), box: node.getBoundingClientRect() }));
        const over = (one, other) => one.left < other.right - 1 && other.left < one.right - 1 && one.top < other.bottom - 1 && other.top < one.bottom - 1;
        return controls.flatMap(({ says, box }, at) => controls.slice(at + 1).filter((other) => over(box, other.box)).map((other) => `${says} / ${other.says}`));
      }, about),
      /** How much of the screen's height the cards take that wait above the composer, from 0 to 1. */
      waitingShare: () => page.run((see) => {
        const boxes = see.waitingCards().map((card) => card.parentElement.getBoundingClientRect());
        return Math.max(0, ...boxes.map(({ height }) => height)) / innerHeight;
      })
    }
  };
}
