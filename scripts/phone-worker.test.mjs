/**
 * The new phone app put on the address of the old one, as an update puts it
 * there: the worker takes over a page of the old app that is still open, the
 * new page starts under the shipped headers and later without a connection,
 * and a push tells what happened in both. Real hub, real builds, real headers.
 *
 * This is desktop Chrome, not the installed phone: a tap on a notification is
 * dispatched to the worker by hand, and the window it brings forward is stood in for.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { attachApp, launchChrome, member, mobileRoot, pairPage, serveMobileShell, sleep, startMobileHub, tempProfile } from "./mobile-hub-fixture.mjs";
import { buildOldPhoneApp } from "./old-phone-app.mjs";
import { takeTurns } from "./phone-driver/lockScreen.mjs";

const WebSocket = createRequire(import.meta.url)("ws");
/** Where Chrome is asked for its worker. */
let cdpPort;
const DREW = member("drew");
const reply = (id, content) => ({ id, role: "participant", participantId: DREW.id, participantLabel: "@drew", content, status: "done", createdAt: new Date().toISOString() });
const approval = (id, conversationId) => ({ id, conversationId, requesterParticipantId: DREW.id, requesterHandle: "drew", requesterRoleConfigId: DREW.roleConfigId,
  toolName: "Bash", capability: "shell", status: "pending", request: { command: "ls" }, summary: "Use Bash", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

/** Runs code in the service worker itself. */
async function inWorker(expression) {
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
  const socket = new WebSocket(targets.find((target) => target.type === "service_worker").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => socket.once("open", resolve).once("error", reject));
  const answer = new Promise((resolve) => socket.on("message", (raw) => {
    const message = JSON.parse(raw);
    if (message.id === 1) resolve(message);
  }));
  socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  const { result, error } = await answer;
  socket.close();
  if (error || result.exceptionDetails) throw new Error(JSON.stringify(error || result.exceptionDetails));
  return result.result.value;
}

/** What stands on the lock screen, as `see` reads each. */
const shown = (see = "({ tag, body, data }) => ({ tag, body, data })") => inWorker(`(${takeTurns})(), self.registration.getNotifications().then((all) => all.map(${see}))`);

/** A tap on the notification with this tag; the address of the window it opened, if it opened one. */
const tap = (tag) => inWorker(`(async () => {
  let opened;
  // As in a browser that does not give back the window it brought forward.
  WindowClient.prototype.focus = async () => undefined;
  self.clients.openWindow = async (url) => { opened = url; };
  const [notification] = await self.registration.getNotifications({ tag: ${JSON.stringify(tag)} });
  const work = [];
  const event = new NotificationEvent("notificationclick", { notification });
  event.waitUntil = (promise) => work.push(promise);
  self.dispatchEvent(event);
  await Promise.all(work);
  return opened;
})()`);

test("the new worker takes over, opens the app offline and shows what a push is about", { timeout: 180_000 }, async (t) => {
  const hub = await startMobileHub();
  const old = await buildOldPhoneApp();
  let root = old.root;
  let siteAway = false;
  const site = await serveMobileShell({ hubOrigins: [hub.base], root: () => root,
    intercept: (request) => siteAway && Boolean(request.destroy()) });
  const profile = await tempProfile("aa-phone-worker-");
  const { chrome, port } = await launchChrome({ profile, url: `${site.origin}/` });
  cdpPort = port;
  let app;
  t.after(async () => {
    app?.close();
    chrome.kill("SIGKILL");
    await site.close();
    await hub.close();
    await old.remove();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  let registrationId;
  const push = async () => {
    await inWorker(`(${takeTurns})()`);
    await app.send("ServiceWorker.deliverPushMessage", { origin: site.origin, registrationId, data: "sync" });
  };
  const until = async (what, check) => {
    for (let tries = 0; tries < 100; tries += 1) {
      const found = await check();
      if (found) return found;
      await sleep(100);
    }
    throw new Error(`never happened: ${what}`);
  };
  // The page itself hears nothing meanwhile: what it shows came from the worker.
  const onlyNotices = (request) => request.path === "/v1/phone/notices" ? undefined : { drop: true };

  for (const [id, title] of [["conv-a", "Alpha"], ["conv-b", "Beta"]]) await hub.createChat(id, { title, participants: [DREW], messages: [reply(`${id}-1`, "Hello")] });
  app = await attachApp({ port });
  await pairPage(app, { hub, siteOrigin: site.origin });
  await app.evaluate("navigator.serviceWorker.ready.then(() => true)");
  await app.send("Browser.grantPermissions", { origin: site.origin, permissions: ["notifications"] });
  const registrations = app.waitForEvent("ServiceWorker.workerRegistrationUpdated");
  await app.send("ServiceWorker.enable", {});
  registrationId = (await registrations).registrations.find((entry) => !entry.isDeleted).registrationId;

  await t.test("a page of the old app, still open, hears the new worker and finds its pictures", async () => {
    root = mobileRoot;
    await app.evaluate("navigator.serviceWorker.ready.then((registration) => registration.update()).then(() => true)");
    await app.waitFor(`caches.keys().then((names) => names.length === 1 && names[0].startsWith("accordagents-phone-"))`, "only the new files are kept");
    hub.setGate(onlyNotices);
    await hub.writeMessage("conv-b", reply("b-2", "News"));
    // Without the permission for a number on the icon the rest goes on.
    await inWorker(`navigator.setAppBadge = () => Promise.reject(new Error("not allowed"))`);
    await push();
    await app.waitFor(`AccordAgentsMobile.loadUnreadConversationIds().includes("conv-b")`, "the old page marks the chat");
    assert.deepEqual(await shown(), [{ tag: "accordagents-chat-conv-b", body: "New message in Beta", data: { action: "open", conversationId: "conv-b", messageId: "b-2" } }]);
    hub.setGate(undefined);
    await tap("accordagents-chat-conv-b");
    await app.waitFor(`document.getElementById("message-list").dataset.conversationId === "conv-b"`, "the old page opens the chat of the notification");
    const pictures = (await readdir(path.join(old.root, "assets"), { recursive: true })).filter((name) => name.endsWith(".png"));
    assert.ok(pictures.length > 0);
    assert.deepEqual(await app.evaluate(`Promise.all(${JSON.stringify(pictures)}.map((name) => fetch("./assets/" + name).then((answer) => answer.ok ? [] : [name]))).then((gone) => gone.flat())`), []);
  });

  await t.test("the new page starts without a connection right after the update, and under the shipped policy", async () => {
    await app.send("Page.enable");
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.troubles = [];
      document.addEventListener("securitypolicyviolation", (event) => troubles.push(event.blockedURI + " " + event.violatedDirective));
      addEventListener("error", (event) => troubles.push(event.message));
      addEventListener("unhandledrejection", (event) => troubles.push(String(event.reason)));` });
    const script = `document.querySelector("script[type=module]")?.src`;
    const runs = `Boolean(${script}) && import(${script}).then(() => true)`;
    // The app takes the address out of the bar as it starts: a new page is told by when it began.
    const goTo = async (address, what) => {
      const before = await app.evaluate("performance.timeOrigin");
      await app.send("Page.navigate", { url: `${site.origin}${address}` });
      await app.waitFor(`performance.timeOrigin !== ${before} && ${runs}`, what);
    };
    // Before anything of the new page was read from the site: only what the worker took itself is there.
    siteAway = true;
    // Not the chat the next push is about, which has to stay unread.
    await goTo("/?open=conv-b", "the page and its script come from the phone");
    await app.waitFor(`[...document.querySelectorAll("section:not([inert]) h1")].some((title) => title.innerText.trim() === "Beta")`, "the app opens the chat of the notification");
    assert.deepEqual(await app.evaluate("troubles"), []);
    siteAway = false;
    const opened = new Date().toISOString();
    await goTo("/", "the page's script runs");
    // The start goes on after its script has run.
    await app.waitFor(`localStorage.getItem("accordagents.mobile.chatListAt.v1") > ${JSON.stringify(opened)}`, "the app reads her chats");
    assert.deepEqual(await app.evaluate("troubles"), []);
    assert.equal(await app.evaluate(`fetch("/assets/of-another-build.js").then((response) => response.status)`), 404);
  });

  await t.test("a push while the server is slow still shows something, and names the chat once it can", async () => {
    await shown("(one) => one.close()");
    await hub.quiet();
    hub.setGate((request) => request.path !== "/v1/phone/notices" ? { drop: true } : request.method === "GET" ? { delayMs: 4_500 } : undefined);
    await hub.raiseApproval("conv-a", approval("perm-1", "conv-a"), { participantId: DREW.id });
    await hub.writeMessage("conv-a", reply("a-2", "More"));
    await push();
    await until("the nameless one", async () => (await shown()).some((one) => one.tag === "accordagents-sync"));
    const [named] = await until("the named one alone", async () => {
      const all = await shown();
      return all.length === 1 && all[0].tag === "accordagents-chat-conv-a" && all;
    });
    assert.equal(named.body, "Approval needed in Alpha", "what waits for her comes before a reply");
    assert.ok((await app.evaluate(`new Promise((resolve) => { indexedDB.open("accordagents-mobile-control").onsuccess = (event) => {
      event.target.result.transaction("meta").objectStore("meta").get("unreadConversations").onsuccess = (read) => resolve(read.target.result.ids); }; })`)).includes("conv-a"));
  });

  await t.test("with no page open the server hears what was shown, and a tap opens the chat at its message", async () => {
    await app.send("Page.navigate", { url: "about:blank" });
    // The page and the push before end first: either could still tell the server what was seen.
    await until("no page is open", () => inWorker(`self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((pages) => pages.length === 0)`));
    await hub.quiet();
    hub.setGate(undefined);
    const from = Date.now();
    await hub.writeMessage("conv-b", reply("b-3", "Later news"));
    await push();
    await until("the server hears", async () => hub.requests.some((request) => request.path === "/v1/phone/seen" && request.method === "POST" && request.at > from && request.status === 200));
    assert.equal(await tap("accordagents-chat-conv-b"), "./?open=conv-b&message=b-3");
  });
});
