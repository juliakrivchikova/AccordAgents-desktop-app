/** An open chat: its header, its messages, a thread, a reply read as it is written, pictures. */
import { eventually } from "../phone-browser.mjs";

export function chat(page, { back }) {
  page.teach({
    /** What stands in the chat in front, oldest first. */
    rows: (see) => see.all("[role=log] > *", see.front()).filter((row) => see.words(row) || see.one("img", row)),
    /** The newest message that says this. */
    message: (see, words) => see.rows().findLast((row) => see.words(row).includes(words)),
    /** Something of it is drawn, or the words that nothing is there. */
    chatDrawn: (see) => see.rows().length > 0 || Boolean(see.one("h2", see.front()))
  });

  return {
    chat: {
      title: () => page.run((see) => see.words(see.one("h1", see.front()))),
      back,
      /** Waits until a message says this. */
      says: (words) => eventually(() => page.run((see, text) => { if (!see.message(text)) throw new Error(`no message says "${text}" yet`); }, words))
    }
  };
}
