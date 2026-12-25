/**
 * The frame of the new phone app under its real headers, on the page of its
 * parts (src/mobile/page/parts.test-helpers.tsx): the browser's own back and
 * forward over places and what lies over them, a notification while something
 * is open, a finger that taps, holds and pulls, the focus, and the height the
 * keyboard leaves.
 *
 * This is desktop Chrome with touch: the keyboard is a smaller visible part of
 * the page, and the swipe of iOS is the event it sends. One that only an
 * iPhone's engine gets wrong runs in Playwright's WebKit.
 */
import assert from "node:assert/strict";
import { cp, rename, rm } from "node:fs/promises";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { webkit } from "playwright";
import { build } from "vite";
import { attachApp, freePort, launchChrome, serveMobileShell, sleep, tempProfile } from "./mobile-hub-fixture.mjs";

const CDP_PORT = await freePort();
const WIDTH = 393;
const HEIGHT = 852;
const repoRoot = path.resolve(import.meta.dirname, "..");
/** The title of the screen in front, and of what lies over it. */
const SHOWN = `[[...document.querySelectorAll("section:not(.invisible) h1")].at(-1), document.querySelector(":not([inert]) > * > [role=dialog] h2, :not([inert]) > [role=dialog] h2")].flatMap((title) => title ? [title.textContent] : []).join(" > ")`;
const CHAT = "Retry policy for failed charges in the billing service, second attempt";
const HISTORY = "history.state.where";
let folder, site, profile, chrome, app;

const buildParts = async (target) => {
  await build({ configFile: path.join(repoRoot, "vite.mobile.config.mts"), logLevel: "warn", build: { outDir: target, rollupOptions: { input: path.join(repoRoot, "src/mobile/parts.html") } } });
  await rename(path.join(target, "parts.html"), path.join(target, "index.html"));
  await cp(path.join(repoRoot, "src/renderer/assets/accordagents-mark.png"), path.join(target, "assets/accordagents-mark.png"));
};

const shows = (what) => app.waitFor(`${SHOWN} === ${JSON.stringify(what)}`, `the app shows ${what}`, 3_000);
const travel = (steps) => app.evaluate(`history.go(${steps})`);
/** Past every movement: a sheet's way in moves its buttons. */
const stands = () => app.waitFor(`document.getAnimations().every((animation) => animation.playState !== "running" || animation.effect.getTiming().iterations === Infinity)`, "everything stands", 3_000);
const measure = (selector, what) => app.evaluate(`((element) => ${what})(document.querySelector(${JSON.stringify(selector)}))`);

const finger = (type, ...points) => app.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y]) => ({ x, y })) });
const tapAt = async (point) => {
  await finger("touchStart", point);
  await finger("touchEnd");
};
const move = async ([x, from], to) => {
  for (let step = 1; step <= 8; step += 1) await finger("touchMove", [x, from + (to - from) * step / 8]);
};
const drag = async ([x, y], ...ways) => {
  await finger("touchStart", [x, y]);
  let at = y;
  for (const way of ways) {
    await move([x, at], at + way);
    at += way;
  }
};
/** The middle of what has this name on the screen or on what lies over it. */
const middleOf = (name) => app.evaluate(`{
  const parts = [...document.querySelectorAll(":is(button, a, input, textarea)")].filter((part) => !part.closest("[inert], .invisible"));
  const nameOf = (part) => part.getAttribute("aria-label") ?? part.labels?.[0]?.textContent ?? part.textContent;
  const box = parts.find((part) => nameOf(part) === ${JSON.stringify(name)}).getBoundingClientRect();
  [box.x + box.width / 2, box.y + box.height / 2];
}`);
/** A tap that is not the second of a double one (app/app.tsx). */
const tap = async (name) => {
  await sleep(400);
  await tapAt(await middleOf(name));
};
/** A second tap in the same place, sooner than she can have read what the first has opened. */
const tapTwice = async (name) => {
  await sleep(400);
  const point = await middleOf(name);
  await tapAt(point);
  await sleep(120);
  await tapAt(point);
};
const open = async (name, title) => {
  await tap(name);
  await shows(title);
  await stands();
};
const keyboard = (height) => app.evaluate(`{
  Object.defineProperty(visualViewport, "height", { configurable: true, value: innerHeight - ${height} });
  visualViewport.dispatchEvent(new Event("resize"));
}`);
const turn = (width, height) => app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });

const start = async (query = "") => {
  // The browser would give the page back where it was.
  await app.evaluate("history.replaceState(null, '')");
  await app.send("Page.navigate", { url: `${site.origin}/${query}` });
  await app.waitFor("document.readyState === 'complete' && Boolean(document.querySelector('h1'))", "the app starts");
};
const openChat = () => open("A chat", CHAT);
const openMembers = async () => {
  await openChat();
  await open("Members", `${CHAT} > Members`);
};

before(async () => {
  folder = await tempProfile("accordagents-phone-parts-");
  await buildParts(folder);
  site = await serveMobileShell({ root: () => folder });
  profile = await tempProfile("accordagents-phone-app-");
  chrome = launchChrome({ port: CDP_PORT, profile, url: site.origin });
  app = await attachApp({ port: CDP_PORT, title: "Parts of the phone app" });
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true });
});
after(async () => {
  app?.close?.();
  chrome?.kill();
  await site?.close();
  for (const each of [folder, profile]) if (each) await rm(each, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(async () => {
  // One that failed may have left the finger down; it is refused when there is none.
  await finger("touchCancel").catch(() => undefined);
  await turn(WIDTH, HEIGHT);
  await start();
});

test("back and forward walk over a sheet and the places under it", async () => {
  await openMembers();
  await travel(-1);
  await shows(CHAT);
  await travel(1);
  await shows(`${CHAT} > Members`);
  await travel(-2);
  await shows("Parts");
  await travel(2);
  await shows(`${CHAT} > Members`);
  await app.send("Page.reload");
  await shows(`${CHAT} > Members`);
  await stands();
  await tap("Close");
  await shows(CHAT);
  await stands();
  await tap("Back");
  await shows("Parts");
  assert.equal(await app.evaluate(`${HISTORY}.places.length`), 1, "the browser stands where the app does");
});

test("two steps back in one moment are both taken", async () => {
  await openChat();
  await open("1 reply", "thread");
  await tapTwice("Back");
  await shows("Parts");
  await app.waitFor(`${HISTORY}.places.length === 1`, "the browser follows", 3_000);
  await travel(1);
  await shows(CHAT);
});

test("the second tap of a double one presses nothing on what the first has opened or uncovered, a tap elsewhere does", async () => {
  await openChat();
  const request = await middleOf("1 request");
  await tapTwice("1 request");
  await sleep(120);
  await tapAt(request);
  await stands();
  await shows(`${CHAT} > Codex asks for approval`);
  await open("Cancel", CHAT);
  await tapTwice("Members");
  await stands();
  await shows(`${CHAT} > Members`);
  await tapTwice("Close");
  await stands();
  await shows(CHAT);
  await tap("1 request");
  await tapAt(await middleOf("Close"));
  await shows(CHAT);
});

test("a screen opened again is a new one, also while the one she has just left is still on its way out", async () => {
  await openChat();
  await tap("Message");
  await app.send("Input.insertText", { text: "Half a thought" });
  await tap("Back");
  await app.waitFor(`document.querySelector("section").inert === false`, "the list takes taps", 1_000);
  await tapAt(await middleOf("A chat"));
  // The one on its way out has the same title, and the list a field of the same name.
  const opened = `section[aria-label="Chat"]:not([inert])`;
  await app.waitFor(`Boolean(document.querySelector(${JSON.stringify(opened)}))`, "the chat is open again", 3_000);
  await shows(CHAT);
  assert.equal(await measure(`${opened} textarea`, "element.value"), "");
});

test("a tab takes the place of the other: there is nothing to go back to between them", async () => {
  await open("Settings", "Settings");
  await open("Send log", "Settings > Send log");
  await travel(-1);
  await shows("Settings");
  assert.equal(await app.evaluate(`${HISTORY}.places.length`), 1);
});

test("a notification closes what is open and leads to its chat, and Back from there to the list", async () => {
  const notice = (data) => app.evaluate(`navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: ${JSON.stringify(data)} }))`);
  await openMembers();
  await notice({ type: "accord-open-chat", conversationId: "other", messageId: "m1" });
  await shows(CHAT);
  await app.waitFor(`${HISTORY}.places.at(-1).messageId === 'm1'`, "the browser follows", 3_000);
  await travel(-1);
  await shows("Parts");
  await notice({ type: "accord-open-machine-starts" });
  await shows("new-chat");
});

test("a start from a notification opens its chat over the list, once", async () => {
  await start("?open=other&message=m1");
  await shows(CHAT);
  assert.equal(await app.evaluate("location.search"), "");
  await travel(-1);
  await shows("Parts");
});

test("what iOS's swipe has moved is not moved again", async () => {
  await openMembers();
  const moving = await app.evaluate(`{
    const where = { places: [{ kind: "chats" }], layers: [] };
    window.dispatchEvent(new PopStateEvent("popstate", { state: { where }, hasUAVisualTransition: true }));
    new Promise((resolve) => setTimeout(() => resolve(${SHOWN} + document.querySelectorAll("section").length)));
  }`);
  assert.equal(moving, "Parts1");
});

test("a layer that has nothing to show takes no taps away, and does not come between", async () => {
  await openChat();
  await tap("A picture that is not there");
  await app.waitFor(`${HISTORY}.layers.length === 1`, "it is open", 3_000);
  await open("Members", `${CHAT} > Members`);
  assert.deepEqual(await app.evaluate(`${HISTORY}.layers.map(({ name }) => name)`), ["members"]);
});

test("the focus goes back to what opened a sheet, also when it was held", async () => {
  await openMembers();
  assert.equal(await app.evaluate("document.activeElement.textContent"), "Members", "the title of the sheet");
  await tap("Close");
  await shows(CHAT);
  assert.equal(await app.evaluate("document.activeElement.getAttribute('aria-label')"), "Members");
  await stands();
  await open("Back", "Parts");
  await open("Settings", "Settings");
  await finger("touchStart", await middleOf("Hold this line"));
  await shows("Settings > Send log");
  await finger("touchEnd");
  await tap("Done");
  await shows("Settings");
  assert.equal(await app.evaluate("document.activeElement.textContent"), "Hold this line");
});

test("a list that fits is read anew by its first pull, and not by a finger that has opened something over it", async () => {
  const reads = () => app.evaluate("document.querySelector('section:not(.invisible) h1 + div').textContent");
  await open("Settings", "Settings");
  await drag([200, 600], -60);
  await finger("touchEnd");
  await drag([200, 300], 120);
  await finger("touchEnd");
  assert.equal(await reads(), "Read 1 times");
  await stands();
  const line = await middleOf("Hold this line");
  await finger("touchStart", line);
  await shows("Settings > Send log");
  await move(line, line[1] + 120);
  assert.equal(await measure("section:not(.invisible) .phone-scrolled", "element.style.translate"), "");
  await finger("touchEnd");
  assert.equal(await reads(), "Read 1 times");
});

test("a sheet follows one finger down and back up without scrolling, closes past the mark and opens again where a sheet stands", async () => {
  await openMembers();
  await drag([200, 300], 100, -100);
  await finger("touchEnd");
  await stands();
  assert.equal(await measure("[role=dialog] .phone-scroll", "element.scrollTop <= 1"), true);
  assert.equal(await measure("[role=dialog]", "element.getBoundingClientRect().bottom"), HEIGHT);
  await drag([200, 300], 200);
  await finger("touchEnd");
  await tapAt(await middleOf("Members"));
  await shows(`${CHAT} > Members`);
  await stands();
  assert.equal(await measure("[role=dialog]", "element.getBoundingClientRect().bottom"), HEIGHT);
});

test("under a finger only a list moves, never the app itself", async () => {
  await openChat();
  await open("1 request", `${CHAT} > Codex asks for approval`);
  const takes = (selector) => measure(selector, "getComputedStyle(element).touchAction");
  assert.deepEqual([await takes(".phone-scrim"), await takes("[role=dialog] > :last-child")], ["none", "none"]);
  assert.equal(await measure("[role=dialog] .phone-scroll", "element.scrollHeight - element.clientHeight"), 1, "a short text takes the drag too");
  assert.equal(await measure("[role=dialog] .phone-scroll", "getComputedStyle(element).overscrollBehaviorY"), "none", "a class wins over the app's own styles");
  assert.equal(await measure(".phone", "(element.scrollTop = 24, element.scrollTop)"), 0);
});

test("a sheet stands on the keyboard, and the strip of the home indicator is not counted twice", async () => {
  const foot = () => measure("[role=dialog]", "innerHeight - element.getBoundingClientRect().bottom");
  await openMembers();
  await app.evaluate(`document.documentElement.style.setProperty("--safe-bottom", "34px")`);
  await keyboard(300);
  assert.equal(await foot(), 300);
  await keyboard(0);
  assert.equal(await foot(), 34);
});

test("what is wrong with a field is seen above the keyboard", async () => {
  await openMembers();
  await app.evaluate(`document.querySelector("[role=dialog] input").scrollIntoView()`);
  await tap("Name");
  await keyboard(300);
  await app.send("Input.insertText", { text: "wrong" });
  await app.waitFor("Boolean(document.querySelector('[role=dialog] [role=alert]'))", "it is said", 3_000);
  assert.equal(await measure("[role=dialog] [role=alert]", "element.getBoundingClientRect().bottom <= innerHeight - 300"), true);
});

test("the composer grows with its text in a browser without field-sizing", async () => {
  await openChat();
  await app.evaluate(`document.styleSheets[0].insertRule("textarea { field-sizing: fixed !important }", 0)`);
  const height = () => measure("section:not([inert]) textarea", "element.clientHeight");
  const one = await height();
  await tap("Message");
  await app.send("Input.insertText", { text: "One\nTwo\nThree\nFour" });
  assert.equal(await height(), one + 3 * 24);
  await app.send("Input.insertText", { text: "\n5\n6\n7\n8\n9" });
  assert.equal(await height(), 158, "and scrolls from there");
});

test("a menu stays at its button when the phone is turned", async () => {
  await turn(HEIGHT, WIDTH);
  await openChat();
  await tap(CHAT);
  await stands();
  await turn(WIDTH, HEIGHT);
  await sleep(200);
  const below = `element.getBoundingClientRect().top - document.querySelector("section:not(.invisible) [aria-haspopup]").closest("div").getBoundingClientRect().bottom`;
  assert.equal(await measure("[role=menu]", below), 4);
});

test("the words of a link are copied with the rest", async () => {
  await openChat();
  assert.equal(await app.evaluate(`getSelection().selectAllChildren(document.querySelector("section:not([inert]) p")), getSelection().toString()`), "The numbers are in the July report, and the rest follows from them.");
});

test("a text that is replaced while it is read stays where it is, in an iPhone's engine", async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
    await page.goto(site.origin);
    await page.getByRole("button", { name: "A document" }).click();
    await page.getByText("Line 1 of version 1", { exact: true }).waitFor();
    const text = page.locator("section:not(.invisible) .phone-scroll").last();
    await text.evaluate((element) => { element.scrollTop = 400; });
    await sleep(400);
    await page.getByRole("button", { name: "New version" }).click();
    await page.getByText("Line 1 of version 2", { exact: true }).waitFor();
    assert.equal(await text.evaluate((element) => element.scrollTop), 400);
  } finally {
    await browser.close();
  }
});
