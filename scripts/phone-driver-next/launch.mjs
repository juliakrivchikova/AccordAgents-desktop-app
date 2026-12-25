/** Which screen is in front, the ways between them, and a start of the app. */
import { eventually } from "../phone-browser.mjs";
import { aroundApp } from "../phone-driver/aroundApp.mjs";

export function launch(page, place) {
  const around = aroundApp(page, place);

  page.teach({
    /** The screen in front. The ones under it and one that is leaving are closed to a finger and to a screen reader; under a sheet all are, and it is the last. Without screens (not paired yet) it is all there is. */
    front: (see) => see.one("section:not([inert], [inert] *)") ?? see.all("section:not(section *)").at(-1) ?? document.body,
    /** A field by its label. */
    field: (see, label, root) => see.all("textarea, input", root).find((node) => (node.getAttribute("aria-label") || node.labels?.[0]?.innerText) === label)
  });

  /** "new chat", "chats", "search", "settings", "chat" or "inside a chat" (a thread, a member's session, the Accord). */
  const screen = () => page.run((see) => {
    const front = see.front();
    const tab = see.one("nav [aria-current=page]", front);
    if (tab) return see.name(tab).toLowerCase();
    if (see.field("First message", front)) return "new chat";
    const heading = see.one("h1", front);
    if (!heading) return "nothing yet";
    // The title of a chat is a button: a chat may be called Search too.
    const kind = { Search: "search", Settings: "settings", Thread: "inside a chat", Session: "inside a chat", Accord: "inside a chat", "Something went wrong": "a screen that failed" }[see.words(heading)];
    return kind && !see.one("button", heading) ? kind : "chat";
  });

  const shows = (wanted) => eventually(async () => {
    const at = await screen();
    if (at !== wanted) throw new Error(`the phone is on "${at}", not on "${wanted}"`);
  });
  /** One step back, by the button a person takes there. */
  const back = async () => {
    const from = await page.run((see) => see.words(see.one("h1", see.front())));
    await page.tap((see) => see.control("Back", see.front()));
    await eventually(async () => {
      if (await page.run((see) => see.words(see.one("h1", see.front()))) === from) throw new Error(`"${from}" did not go away`);
    });
  };
  /** To the list of chats, from wherever the phone is. */
  const goToChats = async () => {
    while (!await page.run((see) => Boolean(see.one("nav", see.front())))) await back();
    await page.tap((see) => see.control("Chats", see.one("nav", see.front())));
    await shows("chats");
  };

  return {
    ...around, screen, shows, back, goToChats,
    /** All the words on the screen: only to say that something is not there. */
    words: () => page.run((see) => [see.front(), ...see.all("[role=dialog], [role=menu], [role=status]")].map((node) => see.words(node)).join(" ")),
    async openSettings() {
      if (!await page.run((see) => Boolean(see.one("nav", see.front())))) await goToChats();
      await page.tap((see) => see.control("Settings", see.one("nav", see.front())));
      await shows("settings");
    },
    /** Closed and opened again from the Home Screen: nothing it held in memory is left. It starts on its chats. */
    async relaunch(startsOn = "chats") {
      await page.startAt(around.home);
      await shows(startsOn);
    }
  };
}
