/** Settings, and the log of what could not be sent. */
import { eventually } from "../phone-browser.mjs";

export function settings(page, { closeLayer }) {
  page.teach({
    /** Its lines: each has its title first, then what it says and its buttons. */
    settingsRows: (see) => see.all("[role=group] > *", see.front()).map((node) => ({ node, title: see.pieces(node)[0] })),
    logButton: (see) => see.control({ match: "^Send log: " }, see.front())
  });

  return {
    settings: {
      /** Every line of Settings: `title`, what it `says`, the buttons it `offers`. */
      read: () => page.run((see) => see.settingsRows().map(({ node, title }) => {
        const buttons = see.all("button", node);
        // What it says are the words between its title and its buttons, whichever of them come last.
        const ends = buttons.map((button) => see.words(button));
        let says = see.words(node).slice(title.length).trim();
        for (const label of ends.reverse()) if (says.endsWith(label)) says = says.slice(0, -label.length).trim();
        return { title, says, offers: buttons.map((button) => ({ label: see.words(button), off: button.disabled })) };
      })),
      press: (title, label) => page.tap((see, line, name) => see.control(name, see.settingsRows().find((row) => row.title === line)?.node), title, label)
    },

    sendLog: {
      /** How the header leads to it, or undefined while it has nothing to say. */
      offered: () => page.run((see) => (see.logButton() ? see.name(see.logButton()) : undefined)),
      /** Opens it, reads it and closes it: each time it is as it stands then. */
      async read() {
        await page.tap((see) => see.logButton());
        const log = await eventually(() => page.run((see) => {
          const sheet = see.layer();
          if (!sheet) throw new Error("the send log did not open");
          return {
            summary: see.words(see.one("[role=status]", sheet)),
            // The head of a try has its time, and the chat it was made in.
            tries: see.all("li", sheet).map((row) => {
              const [, what, why, count] = [...row.children].map((part) => see.words(part));
              return { when: see.words(see.one("time", row)), what, why, count: count ?? "" };
            })
          };
        }));
        await closeLayer();
        return log;
      }
    }
  };
}
