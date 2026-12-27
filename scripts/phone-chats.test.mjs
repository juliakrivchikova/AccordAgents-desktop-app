/**
 * The list of chats of the new phone app in a real browser: what she reads
 * keeps its place while chats come, go and move around it, and a server that is
 * not reached is said at once.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { chromium, webkit } from "playwright";
import { member, serveMobileShell, sleep, startMobileHub } from "./mobile-hub-fixture.mjs";

const DREW = member("drew");
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const reply = (id, minutes, content) => ({ id, role: "participant", participantId: DREW.id, participantLabel: "@drew", content, status: "done", createdAt: minutesAgo(minutes) });
const LIST = "section:not([inert]) .phone-scroll";

const withChats = async (engine, run) => {
  const hub = await startMobileHub();
  const site = await serveMobileShell({ hubOrigins: [hub.base] });
  const browser = await engine.launch();
  try {
    for (let n = 1; n <= 30; n += 1) {
      await hub.createChat(`c${n}`, { title: `Chat ${n}`, participants: [DREW], repoPath: `/work/p${n % 3}`, createdAt: minutesAgo(100 * n), messages: [reply(`m${n}`, 100 * n - 1, "Done.")] });
    }
    const context = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, serviceWorkers: "block" });
    const page = await context.newPage();
    const failures = [];
    page.on("pageerror", (error) => failures.push(error));
    await page.goto((await hub.invite()).url(site.origin));
    await page.getByRole("button", { name: "Pair", exact: true }).tap();
    await page.getByText("Recents").waitFor();
    await hub.quiet();
    await run({ hub, context, page });
    assert.deepEqual(failures, [], "nothing failed in the app meanwhile");
  } finally {
    await browser.close();
    await site.close();
    await hub.close();
  }
};

/** A finger lies on the list, or has left it. */
const finger = (page, name, fingers) => page.evaluate(([list, type, count]) => {
  document.querySelector(list).dispatchEvent(Object.assign(new Event(type), { touches: Array.from({ length: count }, () => ({ clientX: 200, clientY: 400 })) }));
}, [LIST, name, fingers]);

for (const engine of [chromium, webkit]) {
  test(`${engine.name()}: what she reads in the list stays where it is, and waits for her finger`, () => withChats(engine, async ({ hub, page }) => {
    const list = page.locator(LIST);
    const read = page.locator(`${LIST} button`, { hasText: /^Chat 14/ }).last();
    const top = async () => Math.round((await read.boundingBox()).y);
    await list.evaluate((element) => { element.scrollTop = 1200; });
    await sleep(300);
    const before = await top();
    assert.ok(before > 100 && before < 800, `she sees it at ${before}`);

    // Its project goes above the others, and a chat into Recents.
    await hub.addMessages("c25", [reply("n25", 0, "News of 25.")]);
    await page.getByText("News of 25.").first().waitFor({ state: "attached" });
    assert.ok(Math.abs(await top() - before) <= 1, `it moved from ${before} to ${await top()}`);

    await finger(page, "touchstart", 1);
    const told = page.waitForResponse(async (answer) => new URL(answer.url()).pathname === "/v1/phone/chats" && (await answer.text()).includes("News of 27."));
    await hub.addMessages("c27", [reply("n27", 0, "News of 27.")]);
    await told;
    await sleep(500);
    assert.equal(await page.getByText("News of 27.").count(), 0, "nothing changes under her finger");
    await finger(page, "touchend", 0);
    await page.getByText("News of 27.").first().waitFor({ state: "attached" });
    assert.ok(Math.abs(await top() - before) <= 1, `it moved from ${before} to ${await top()}`);

    await list.evaluate((element) => { element.scrollTop = 0; });
    await sleep(300);
    await hub.addMessages("c29", [reply("n29", 0, "News of 29.")]);
    await page.getByText("News of 29.").first().waitFor({ state: "attached" });
    assert.equal(await list.evaluate((element) => element.scrollTop), 0, "at the top the news come into view");
  }));
}

test("a server that is not reached is said at once, and only on the screen in front", () => withChats(chromium, async ({ hub, context, page }) => {
  const header = page.locator("section:not([inert]) header");
  const pull = async () => {
    const chrome = await context.newCDPSession(page);
    const touch = (type, y) => chrome.send("Input.dispatchTouchEvent", { type, touchPoints: y ? [{ x: 200, y }] : [] });
    await touch("touchStart", 300);
    for (let y = 310; y <= 400; y += 10) await touch("touchMove", y);
    await touch("touchEnd");
  };
  await context.setOffline(true);
  await header.getByText("Not connected").waitFor({ timeout: 1_000 });
  await context.setOffline(false);
  await header.getByText("Not connected").waitFor({ state: "detached" });

  hub.setGate(({ path }) => path === "/v1/phone/chats" ? { drop: true } : undefined);
  await pull();
  await header.getByRole("button", { name: "Try again" }).waitFor({ timeout: 3_000 });
  await page.getByRole("button", { name: "Search chats" }).tap();
  const field = page.getByRole("searchbox");
  await field.waitFor();
  await sleep(500);
  assert.equal(await field.evaluate((input) => {
    const { left, right, top, bottom } = input.getBoundingClientRect();
    return [0.3, 0.5, 0.7].every((part) => document.elementFromPoint(left + (right - left) * part, (top + bottom) / 2) === input);
  }), true, "what the list says does not lie on the field");
}));
