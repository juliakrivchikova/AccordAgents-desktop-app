/**
 * The engine of a real iPhone: the built app in Playwright's WebKit, under
 * exactly the policy the site ships. Every other file runs in Chrome, where a
 * policy WebKit reads more strictly would pass unseen.
 *
 * It needs Playwright's WebKit (npx playwright install webkit) and fails where
 * that is missing: a skip would pass unseen.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request as plainRequest } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { webkit } from "playwright";
import { serveMobileShell, startMobileHub } from "./mobile-hub-fixture.mjs";
import { handsOn } from "./phone-browser.mjs";
import { makesEveryKey } from "./phone-engine.mjs";
import { appRoot, eventually, member, minutesAgo, phoneDriver } from "./phone-suite.mjs";

const DREW = member("drew");

/** Her server as a phone reaches it: over https, which is all the policy lets through. The certificate is made for this run. */
async function overHttps(hub) {
  const folder = await mkdtemp(path.join(tmpdir(), "aa-phone-https-"));
  try {
    const [key, cert] = ["key.pem", "cert.pem"].map((name) => path.join(folder, name));
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=127.0.0.1"], { stdio: "ignore" });
    const server = createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
      const onward = plainRequest(`${hub.base}${req.url}`, { method: req.method, headers: req.headers }, (answer) => { res.writeHead(answer.statusCode, answer.headers); answer.pipe(res); });
      onward.on("error", () => res.destroy());
      res.on("close", () => onward.destroy());
      req.pipe(onward);
    });
    await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    return { base: `https://127.0.0.1:${server.address().port}`, close: async () => { server.closeAllConnections(); server.close(); } };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** WebKit's page behind the few words of Chrome's protocol the hands speak. */
function inChromesWords(page) {
  const said = {
    "Page.navigate": ({ url }) => page.goto(url),
    "Page.close": () => page.close(),
    "Input.insertText": ({ text }) => page.keyboard.insertText(text),
    "Input.dispatchKeyEvent": ({ type, commands = [] }) => (type === "keyDown" && commands.includes("selectAll") ? page.evaluate(() => document.activeElement.select()) : undefined),
    // One finger, put down and lifted: the point is known when it lands.
    "Input.dispatchTouchEvent": ({ type, touchPoints: [at] }) => (type === "touchStart" ? page.touchscreen.tap(at.x, at.y) : undefined)
  };
  return {
    async send(method, params) {
      if (!said[method]) throw new Error(`${method} has no counterpart in WebKit here`);
      return said[method](params);
    },
    evaluate: (expression) => page.evaluate(expression),
    waitForEvent: async (name) => { throw new Error(`${name} has no counterpart in WebKit here`); },
    close: () => undefined
  };
}

test("WEBKIT-1: under the shipped policy the app starts on an iPhone's engine, pairs with its server, reads and sends", async () => {
  const stops = [];
  const faults = [];
  const refused = [];
  let phoneWords = async () => "nothing";
  try {
    const hub = await startMobileHub();
    stops.push(() => hub.close());
    const secure = await overHttps(hub);
    stops.push(() => secure.close());
    const site = await serveMobileShell({ root: () => appRoot });
    stops.push(() => site.close());
    await hub.createChat("trip", { title: "Trip", participants: [DREW], messages: [
      { id: "t1", role: "participant", participantId: DREW.id, participantLabel: "@drew", content: "The train leaves at nine.", status: "done", createdAt: minutesAgo(5) }
    ] });
    const browser = await webkit.launch();
    stops.push(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, ignoreHTTPSErrors: true });
    await makesEveryKey(context);
    await context.exposeBinding("tellRefused", (source, what) => { refused.push(what); });
    await context.addInitScript(() => addEventListener("securitypolicyviolation", ({ violatedDirective, blockedURI }) => { globalThis.tellRefused(`${violatedDirective} ${blockedURI}`); }));
    const page = handsOn({
      async newPage() {
        const shown = await context.newPage();
        shown.on("pageerror", (error) => faults.push(error.message));
        return inChromesWords(shown);
      }
    });
    const phone = phoneDriver(page, { site: site.origin });
    phoneWords = phone.words;

    const code = (await hub.invite()).url(site.origin).replace(encodeURIComponent(hub.base), encodeURIComponent(secure.base));
    await phone.pairing.open(code);
    await eventually(async () => assert.ok((await phone.pairing.question())?.includes(new URL(secure.base).host)));
    await phone.pairing.accept();
    await phone.openChat("Trip");
    await phone.chat.says("The train leaves at nine.");
    await phone.composer.send("@drew from an iPhone");
    await eventually(async () => assert.deepEqual((await hub.storage.getConversation("trip")).messages.map(({ content }) => content), ["The train leaves at nine.", "@drew from an iPhone"]));
    assert.equal(await page.run(async () => (await navigator.serviceWorker.ready).active !== null), true, "its worker is there for the next start and for a push");
    assert.deepEqual([faults, refused], [[], []], "the policy refused nothing the app needs");

    // The policy was in force all the time: a server without https is refused.
    await page.run((see, plain) => fetch(plain).catch(() => undefined), `${hub.base}/v1/health`);
    await eventually(() => assert.equal(refused.length, 1));
    assert.match(refused[0], /^connect-src http:\/\/127\.0\.0\.1/);
  } catch (error) {
    console.error(`The phone showed:\n${await phoneWords().catch(() => "nothing")}\nFaults: ${faults}\nRefused by the policy: ${refused}`);
    throw error;
  } finally {
    for (const stop of stops.reverse()) await stop().catch((error) => console.error("a stop failed:", error));
  }
});
