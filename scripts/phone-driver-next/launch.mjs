/** Which screen is in front, the ways between them, and a start of the app. */
import { eventually } from "../phone-browser.mjs";
import { aroundApp } from "../phone-driver/aroundApp.mjs";

export function launch(page, place) {
  const around = aroundApp(page, place);

  page.teach({
    /** The screen in front. The ones under it and one that is leaving are closed to a finger and to a screen reader; under a sheet all are, and it is the last. Without screens (not paired yet) it is all there is. */
    front: (see) => see.one("section:not([inert], [inert] *)") ?? see.all("section:not(section *)").at(-1) ?? document.body,
    /** The sheet, menu or picture that lies over it; one that is leaving is not there any more. */
    layer: (see) => see.one("[role=dialog]:not([inert] *), [role=menu]:not([inert] *)"),
    /** What a screen reader reads on a thing one after the other: its texts, each by itself. */
    pieces: (see, node) => {
      const found = [];
      for (const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); walk.nextNode();) {
        const said = walk.currentNode.data.replace(/\s+/g, " ").trim();
        if (said && see.shown(walk.currentNode.parentElement)) found.push(said);
      }
      return found;
    },
    /** A field by its label. */
    field: (see, label, root) => see.all("input, textarea", root).find((node) => node.getAttribute("aria-label") === label || [...node.labels].some((one) => one.textContent.trim() === label))
  });

  /** "new chat", "chats", "search", "settings", "chat", "inside a chat" (a thread, a member's session, the Accord), "document" or "pairing"; "a screen that failed" where the app could not draw it. */
  const screen = () => page.run((see) => {
    const front = see.front();
    if (see.words(see.one("h1", front)) === "Something went wrong") return "a screen that failed";
    const inside = { Thread: "inside a chat", Session: "inside a chat", Accord: "inside a chat" };
    const name = front.getAttribute("aria-label");
    return name ? inside[name] ?? name.toLowerCase() : "nothing yet";
  });

  const shows = (wanted) => eventually(async () => {
    const at = await screen();
    if (at !== wanted) throw new Error(`the phone is on "${at}", not on "${wanted}"`);
  });
  /** What lies over the screen goes, by its own X. */
  const closeLayer = async () => {
    await page.tap((see) => see.control("Close", see.layer()));
    await eventually(() => page.run((see) => { if (see.layer()) throw new Error("it is still open"); }));
  };
  const onRoot = () => page.run((see) => Boolean(see.one("nav", see.front())));
  const toRoot = async (name) => {
    await page.tap((see, called) => see.control(called, see.one("nav", see.front())), name);
    await shows(name.toLowerCase());
  };
  /** One step back, by the button a person takes there. From Settings, a root itself, that is Chats in the bar. */
  const back = async () => {
    if (await onRoot() && await screen() === "settings") return toRoot("Chats");
    const heading = () => page.run((see) => see.words(see.one("h1", see.front())));
    const from = await heading();
    await page.tap((see) => see.control({ match: "^(Back|Cancel)$" }, see.front()));
    await eventually(async () => {
      if (await heading() === from) throw new Error(`"${from}" did not go away`);
    });
  };
  /** To the list of chats, from wherever the phone is. */
  const goToChats = async () => {
    if (await page.run((see) => Boolean(see.layer()))) await closeLayer();
    while (!await onRoot()) await back();
    await toRoot("Chats");
  };

  return {
    ...around, screen, shows, back, goToChats, closeLayer,
    /** All the words on the screen: only to say that something is not there. */
    words: () => page.run((see) => [see.front(), ...see.all("[role=dialog], [role=menu], [role=status]")].map((node) => see.words(node)).join(" ")),
    async openSettings() {
      if (!await onRoot()) await goToChats();
      await toRoot("Settings");
    },
    /** Closed and opened again from the Home Screen: nothing it held in memory is left. It starts on its chats. */
    async relaunch(startsOn = "chats") {
      await page.startAt(around.home);
      await shows(startsOn);
    }
  };
}
