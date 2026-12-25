/**
 * Both builds of the phone app on one address, in the engines Playwright
 * brings: a phone whose app is updated, taken back, closed, opened and left
 * without a connection while its storage and its worker stay.
 *
 * The new build is driven through `/harness.html`, a page of the same address
 * with the app's data and no screen (src/mobile/page/harness.test-helpers.ts).
 */
import { rm } from "node:fs/promises";
import path from "node:path";
import { after } from "node:test";
import { build } from "esbuild";
import { mobileRoot, openChat, serveMobileShell, sleep, tempProfile } from "./mobile-hub-fixture.mjs";
import { buildOldPhoneApp } from "./old-phone-app.mjs";
import { takeTurns } from "./phone-driver/lockScreen.mjs";
import { engineWatch, makesEveryKey } from "./phone-engine.mjs";

const PICTURE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const old = await buildOldPhoneApp();
after(() => old.remove());
/** Where each build lies, and what `caches` names its files by. */
export const TODAYS_APP = { root: old.root, files: "accordagents-mobile-shell-" };
export const NEW_APP = { root: mobileRoot, files: "accordagents-phone-" };

export async function until(what, check, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(50);
  }
  throw new Error(`never happened: ${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

/** `engine`: Playwright's chromium or webkit. The page that is open is `app`, with the words of the hub fixture's `attachApp`. */
export async function startPhone({ engine, hub }) {
  const harness = await build({ entryPoints: [path.resolve(import.meta.dirname, "../src/mobile/page/harness.test-helpers.ts")], bundle: true, format: "iife", target: "es2022", write: false });
  const pages = { "/harness.html": ["text/html", "<!doctype html><title>AccordAgents</title><script src=\"/harness.js\"></script>"], "/harness.js": ["text/javascript", harness.outputFiles[0].text] };
  let deployed = TODAYS_APP;
  let down = false;
  const site = await serveMobileShell({ hubOrigins: [hub.base], root: () => deployed.root, intercept: (req, res, url) => {
    const page = pages[url.pathname];
    if (down) req.socket.destroy();
    else if (page) res.writeHead(200, { "content-type": page[0] }).end(page[1]);
    return down || Boolean(page);
  } });
  // Kept on the disk, as a phone keeps it: from memory alone WebKit loses all of it whenever its own process fails.
  const storage = await tempProfile("aa-phone-builds-");
  // The smaller Chromium Playwright starts by itself shows no notifications.
  const context = await engine.launchPersistentContext(storage, { ...(engine.name() === "chromium" ? { channel: "chromium" } : {}), viewport: { width: 390, height: 844 } });
  await makesEveryKey(context);
  const fallen = engineWatch();
  const faults = [];
  let page;
  const app = {
    evaluate: (expression) => page.evaluate(expression),
    waitFor: (expression, what, timeoutMs) => until(what ?? expression, async () => await page.evaluate(expression) === true, timeoutMs),
    /** What `pairPage` asks for. */
    send: async (method, { url }) => {
      if (method !== "Page.navigate") throw new Error(`${method} has no counterpart here`);
      await page.goto(url);
    }
  };
  /** In the app's worker; only Chrome's engine lets a test in. */
  const inWorker = (run) => context.serviceWorkers().at(-1).evaluate(run);
  const phone = {
    app,
    origin: site.origin,
    /** What went wrong on any page, with nobody to hear it. */
    faults,
    /** The engine itself failed, which says nothing of the app. */
    engineBroke: fallen.broke,
    /** The app is closed, whatever it was doing. */
    async shut() {
      await page?.close();
      page = undefined;
    },
    /** The app is opened anew, and stands once `ready` is there. */
    async open(address, ready) {
      await phone.shut();
      page = await context.newPage();
      page.on("pageerror", (error) => faults.push(error.message));
      fallen.watch(page);
      await page.goto(`${site.origin}${address}`);
      if (ready) await app.waitFor(ready, `${address} is up`);
    },
    openToday: () => phone.open("/", "Boolean(globalThis.AccordAgentsMobile)"),
    // Its page says that it is still loading until the app draws a screen in place of that.
    openNew: () => phone.open("/", `Boolean(document.querySelector("#root section"))`),
    openHarness: () => phone.open("/harness.html", "Boolean(globalThis.phone)"),
    /** The site serves this build from now on. */
    deploy(next) { deployed = next; },
    /** The page that is open learns of it, as it does within a day or at the next start. */
    async update() {
      await app.evaluate("navigator.serviceWorker.ready.then((registration) => registration.update()).then(() => true)");
      await phone.updated();
    },
    /** The worker of the build the site serves has taken over, and cleared the other's files. */
    updated: () => app.waitFor(`caches.keys().then((names) => names.length === 1 && names[0].startsWith(${JSON.stringify(deployed.files)}))`, `only ${deployed.files}'s files are kept`),
    /** The open app has kept that the server took these: closed before that, it would send them again. */
    keptAsTaken: (ids) => app.waitFor(`new Promise((resolve, reject) => {
      const opening = indexedDB.open("accordagents-mobile-control");
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const asking = opening.result.transaction("outbox").objectStore("outbox").getAll();
        asking.onsuccess = () => { opening.result.close(); resolve(!asking.result.some((entry) => entry.status === "queued" && ${JSON.stringify(ids)}.includes(entry.eventId))); };
      };
    })`, "what the server took is kept as taken"),
    siteIsDown(is) { down = is; },
    allowNotifications: () => context.grantPermissions(["notifications"], { origin: site.origin }),
    /** The push service wakes the worker; only Chrome's engine lets a test do it. */
    async push() {
      await inWorker(takeTurns);
      const chrome = await context.newCDPSession(page);
      const registered = new Promise((resolve) => chrome.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => registrations.filter((one) => !one.isDeleted).forEach(resolve)));
      await chrome.send("ServiceWorker.enable");
      await chrome.send("ServiceWorker.deliverPushMessage", { origin: site.origin, registrationId: (await registered).registrationId, data: "sync" });
      await chrome.detach();
    },
    /** What stands on the lock screen, and the chat each is about. */
    async notifications() {
      await inWorker(takeTurns);
      return inWorker(async () => (await self.registration.getNotifications()).map(({ body, data }) => ({ body, chat: data.conversationId })));
    },
    async close() {
      await context.close();
      await site.close();
      await rm(storage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  };
  return phone;
}

/** Her taps in the old app. */
export function handsOnToday(app) {
  const seen = (selector) => app.waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, selector);
  const click = async (selector) => {
    await seen(selector);
    await app.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  };
  const type = (id, text) => app.evaluate(`(() => { const input = document.getElementById(${JSON.stringify(id)}); input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const entries = () => app.evaluate("AccordAgentsMobile.listOutboxEntries()");
  /** Does it and waits until the phone has kept what it did. */
  const keeping = async (kind, act) => {
    const count = async () => (await entries()).filter((entry) => entry.kind === kind).length;
    const before = await count();
    await act();
    await until(`${kind} is kept`, async () => await count() > before);
  };
  return {
    entries,
    openChat: (id) => openChat(app, id),
    back: () => click("#back-to-chats"),
    write: (text, { picture = false } = {}) => keeping("message.created", async () => {
      if (picture) await app.evaluate(`AccordAgentsMobile.addPendingAttachments([new File([Uint8Array.from(atob(${JSON.stringify(PICTURE)}), (c) => c.charCodeAt(0))], "shot.png", { type: "image/png" })])`);
      await type("composer-input", text);
      await app.evaluate(`document.getElementById("composer-form").requestSubmit()`);
    }),
    allow: (cardId) => keeping("card.answer", async () => {
      await seen(`[data-card-id="${cardId}"] button`);
      await app.evaluate(`[...document.querySelectorAll('[data-card-id="${cardId}"] button')].find((button) => /allow/i.test(button.textContent)).click()`);
    }),
    pin: (chatId) => keeping("conversation.pin", async () => {
      await app.evaluate(`document.querySelector('.mobile-chat-row[data-conversation-id="${chatId}"]').dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))`);
      await app.waitFor(`!document.getElementById("chat-actions-sheet").hidden`, "the chat's actions");
      await click("#chat-actions-pin");
    }),
    startChat: (text) => keeping("conversation.create", async () => {
      await click("#new-chat-button");
      await app.waitFor(`document.getElementById("new-chat-input").offsetParent !== null`, "New chat is open");
      await type("new-chat-input", text);
      await app.waitFor(`!document.getElementById("new-chat-start").disabled`, "the chat can start");
      await click("#new-chat-start");
    }),
    /** The list as it stands: which chats, and which of them say something is new. */
    chats: () => app.evaluate(`[...document.querySelectorAll("#chat-list .mobile-chat-row")].map((row) => ({ id: row.dataset.conversationId, title: row.querySelector("strong").textContent, unread: row.dataset.mark === "unread" }))`),
    /** All that stands in the open chat. */
    words: () => app.evaluate(`document.getElementById("message-list").innerText`),
    unread: () => app.evaluate("AccordAgentsMobile.loadUnreadConversationIds()"),
    asks: (cardId) => app.evaluate(`Boolean(document.querySelector('[data-card-id="${cardId}"] button:not([aria-expanded])'))`)
  };
}

/** The same in the new app, through its data: its screens call these very functions. */
export function handsOnNew(app) {
  const add = (entries) => app.evaluate(`(async () => {
    const entries = ${entries};
    await phone.queue.add(entries);
    return entries.map((entry) => entry.eventId);
  })()`);
  return {
    /** `entries`: what a builder of queue/operations.ts makes, as the page's own expression. */
    add,
    entries: () => app.evaluate("phone.queue.state.get().entries"),
    async openChat(id) {
      await app.evaluate(`phone.openChat(${JSON.stringify(id)})`);
      await app.waitFor(`phone.data.opened.get()[${JSON.stringify(id)}]?.newest.state === "idle" && Boolean(phone.data.opened.get()[${JSON.stringify(id)}].page)`, `${id} is read`);
    },
    back: () => app.evaluate("phone.openChat(undefined)"),
    write: (text, { picture = false } = {}) => add(`operations.sendMessage(phone.chat.get(), phone.rows.get(), { content: ${JSON.stringify(text)}${picture ? `, attachments: [{ dataBase64: ${JSON.stringify(PICTURE)}, mimeType: "image/png", filename: "shot.png", width: 1, height: 1 }]` : ""} })`),
    allow: (cardId) => add(`operations.answerCard(phone.data.opened.get()[phone.data.openId.get()].page.cards.find((card) => card.id === ${JSON.stringify(cardId)}), { option: "allow" })`),
    pin: (chatId, pinned = true) => add(`operations.pinChat(${JSON.stringify(chatId)}, ${pinned})`),
    startChat: (text, participants) => add(`operations.startChat({ title: ${JSON.stringify(text)}, participants: ${JSON.stringify(participants)} }, { content: ${JSON.stringify(text)} })`),
    chats: () => app.evaluate("phone.chats.get().map((chat) => ({ id: chat.id, title: chat.title, unread: phone.unread.ids.get().includes(chat.id) }))"),
    unread: () => app.evaluate("phone.unread.ids.get()"),
    /** The list was read since this page began, or could not be. */
    listed: () => app.waitFor("phone.data.list.get().askedAt > new Date(performance.timeOrigin).toISOString()", "the list is read")
  };
}
