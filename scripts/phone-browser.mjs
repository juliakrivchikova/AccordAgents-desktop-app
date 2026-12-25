/**
 * Chrome as an iPhone, for the phone suite: headless, with a finger, a
 * keyboard and eyes. It knows nothing of the app's page (that is
 * phone-driver.mjs), so the next page is driven by the same hands.
 */
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { CHROME, attachApp, sleep, tempProfile } from "./mobile-hub-fixture.mjs";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
const WAIT_MS = 15_000;

/** Reads until the check stops throwing and gives what it returned; at the end throws what it said last. */
export async function eventually(check, { timeoutMs = WAIT_MS } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() >= end) throw error;
    }
    await sleep(60);
  }
}

/** The check holds all the time given. `why` says what could still break it: nothing else is worth waiting for. */
export async function stays(ms, why, check) {
  if (!why) throw new Error("say why this waits");
  const end = Date.now() + ms;
  do {
    await check();
    await sleep(100);
  } while (Date.now() < end);
}

/**
 * What a function run in the page is handed as its first argument, `see`.
 * Each of these runs there too: no closures, only `see` and the page.
 */
const EYES = {
  shown: (see, node) => Boolean(node) && node.getClientRects().length > 0 && node.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
  /** The words on the screen, spaces evened out. */
  words: (see, node) => (node && see.shown(node) ? node.innerText.replace(/\s+/g, " ").trim() : ""),
  /** On all of the page, or in the thing given as `scope`: one that is not there holds nothing, and what stands elsewhere is not taken for it. */
  all: (see, selector, ...scope) => {
    const [root] = scope.length ? scope : [document];
    return root ? [...root.querySelectorAll(selector)].filter((node) => see.shown(node)) : [];
  },
  one: (see, selector, ...scope) => see.all(selector, ...scope)[0],
  /** What a screen reader calls it. */
  name: (see, node) => (node.getAttribute("aria-label") || node.innerText || node.getAttribute("title") || "").replace(/\s+/g, " ").trim(),
  /** A control by its name or the words on it, a string whole or a pattern given as { match }. */
  control: (see, name, ...scope) => see.all("button, a, [role=button], [role=menuitem], [role=option], [role=radio], [role=checkbox]", ...scope)
    .find((node) => [see.name(node), see.words(node)].some((said) => (typeof name === "string" ? said === name : new RegExp(name.match).test(said)))),
  /** Where a finger lands on it, or why it cannot. */
  spot: (see, node) => {
    if (!see.shown(node)) return { why: "it is not on the screen" };
    if (node.disabled || node.getAttribute("aria-disabled") === "true") return { why: "it is off" };
    const place = () => {
      const box = node.getClientRects()[0];
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    };
    const onTop = ({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return node.contains(hit) ? undefined : `${hit ? `<${hit.tagName.toLowerCase()} class="${hit.className}">` : "nothing"} is there`;
    };
    let hadToScroll = false;
    // A person scrolls to what is out of sight; under a bar, a little further. The app is told of it as of a finger or a wheel:
    // until it hears one it keeps her at the message she came for.
    for (const block of ["nearest", "center"]) {
      if (!onTop(place())) break;
      hadToScroll = true;
      node.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
      node.scrollIntoView({ block });
    }
    const at = { ...place(), hadToScroll };
    const why = onTop(at);
    return why ? { why } : at;
  }
};

const inPage = (taught, fn, args) => `(() => {
  const see = {};
  for (const [name, eye] of Object.entries({ ${Object.entries({ ...EYES, ...taught }).map(([name, eye]) => `${JSON.stringify(name)}: ${eye}`).join(",\n")} })) see[name] = (...args) => eye(see, ...args);
  return (${fn})(see, ...${JSON.stringify(args)});
})()`;

/** One page of the app and the hands on it. `page.cdp` is the way below them, for what no hand does. */
function handsOn(browser) {
  let cdp;
  let offline = false;
  let taught = {};
  const page = {
    get cdp() { return cdp; },
    /** More eyes: functions `(see, ...args) =>` every run finds as `see.<name>`, each name taught once. */
    teach(eyes) {
      const twice = Object.keys(eyes).find((name) => name in EYES || name in taught);
      if (twice) throw new Error(`see.${twice} is taught already: name this one otherwise`);
      taught = { ...taught, ...eyes };
    },
    /** Runs `fn(see, ...args)` in the page and gives what it returned. */
    run: (fn, ...args) => cdp.evaluate(inPage(taught, fn, args)),
    /** Where the finger goes: `find(see, ...args)` gives the element, which must be still, on top and not off. */
    async locate(find, ...args) {
      let before;
      return eventually(async () => {
        const at = await cdp.evaluate(inPage({ ...taught, target: find }, (see, ...given) => see.spot(see.target(...given)), args));
        // Scrolled to anew, it had gone since the look before, though it is found at the same point again.
        const settled = before && !at.why && !at.hadToScroll && at.x === before.x && at.y === before.y;
        before = at.why ? undefined : at;
        if (!settled) throw new Error(`no finger could reach this: ${at.why || "it kept moving"}. ${JSON.stringify(args)} by ${find}`);
        return at;
      });
    },
    async tap(find, ...args) {
      const at = await page.locate(find, ...args);
      await page.touch(at);
    },
    /** One touch at a point, held `holdMs` and moved by `move` before it is lifted, resting `restMs` where it came to. */
    async touch(at, { holdMs = 0, move, restMs = 0 } = {}) {
      const send = (type, point) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [{ x: point.x, y: point.y, radiusX: 4, radiusY: 4, force: 1 }] : [] });
      await send("touchStart", at);
      if (holdMs) await sleep(holdMs);
      for (let step = 1; move && step <= 12; step += 1) {
        await send("touchMove", { x: at.x + ((move.x || 0) * step) / 12, y: at.y + ((move.y || 0) * step) / 12 });
        await sleep(16);
      }
      if (restMs) await sleep(restMs);
      await send("touchEnd");
    },
    async press(find, ...args) {
      await page.touch(await page.locate(find, ...args), { holdMs: 700 });
    },
    /** Taps a field and types there; what it held goes. */
    async write(text, find, ...args) {
      await page.tap(find, ...args);
      await eventually(async () => {
        const typing = await cdp.evaluate(inPage({ ...taught, target: find }, (see, ...given) => see.target(...given) === document.activeElement, args));
        if (!typing) throw new Error(`the field ${JSON.stringify(args)} did not take the keyboard`);
      });
      await page.key("a", { commands: ["selectAll"] });
      if (text) await cdp.send("Input.insertText", { text });
      else await page.key("Backspace", { code: 8, commands: ["deleteBackward"] });
    },
    /** Types on where the caret is. */
    typeOn: (text) => cdp.send("Input.insertText", { text }),
    async key(key, { code = 0, commands = [] } = {}) {
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, windowsVirtualKeyCode: code, commands });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, windowsVirtualKeyCode: code });
    },
    /** Done on the iPhone's keyboard: the field lets go of it. */
    putKeyboardAway: () => page.run(() => { document.activeElement?.blur(); }),
    /** Taps what opens the phone's own picker and picks these files there. */
    async pickFiles(files, find, ...args) {
      await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true });
      const [{ backendNodeId }] = await Promise.all([cdp.waitForEvent("Page.fileChooserOpened"), page.tap(find, ...args)]);
      await cdp.send("DOM.setFileInputFiles", { files, backendNodeId });
    },
    goTo: (url) => cdp.send("Page.navigate", { url }),
    /** Whether the phone has a connection at all, kept through a start of the app. */
    async connect(on) {
      offline = !on;
      const [method, params] = ["Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }];
      await cdp.send("Network.enable");
      await cdp.send(method, params);
      // The page's reads go out through its worker, which keeps a connection of its own.
      const { targetInfos } = await cdp.send("Target.getTargets");
      for (const { targetId } of targetInfos.filter((target) => target.type === "service_worker" && /^https?:/.test(target.url))) {
        const { sessionId } = await cdp.send("Target.attachToTarget", { targetId });
        for (const message of [{ id: 1, method: "Network.enable", params: {} }, { id: 2, method, params }]) {
          await cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify(message) });
        }
      }
    },
    /** Closes the app and starts it anew at this address, as from the Home Screen: what it stored stays, what it held in memory does not. */
    async startAt(url) {
      const old = cdp;
      cdp = await browser.newPage(old);
      if (offline) await page.connect(false);
      if (old) {
        await old.send("Page.close").catch(() => undefined);
        old.close();
      }
      await page.goTo(url);
    },
    async picture(file) {
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
      const { writeFile } = await import("node:fs/promises");
      await writeFile(file, Buffer.from(data, "base64"));
    }
  };
  return page;
}

/** Starts Chrome on a profile of its own and a port it picks itself; `stop()` ends that very process. */
export async function startPhoneBrowser({ width = 390, height = 844, onEveryPage = "", args = [] } = {}) {
  const profile = await tempProfile("aa-phone-suite-");
  const chrome = spawn(CHROME, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, `--window-size=${width},${height}`,
    "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--mute-audio", "--use-mock-keychain", "--password-store=basic",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-background-timer-throttling",
    ...args, "about:blank"
  ], { stdio: "ignore" });
  const gone = new Promise((resolve) => chrome.once("exit", resolve));
  // A crash or the runner's own timeout ends the process before any finally: Chrome must not outlive it.
  const lastStop = () => { chrome.kill("SIGKILL"); rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); };
  const told = () => process.exit(1);
  process.on("exit", lastStop).on("SIGTERM", told).on("SIGINT", told);
  const stop = async () => {
    chrome.kill("SIGKILL");
    await gone;
    process.off("exit", lastStop).off("SIGTERM", told).off("SIGINT", told);
    // Its helpers write a moment longer than it lives.
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    const port = await eventually(async () => {
      if (chrome.exitCode !== null) throw new Error(`Chrome ended with ${chrome.exitCode}`);
      return Number((await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]);
    });
    const browser = {
      port,
      /** A page nothing has been opened on yet, seen and touched as an iPhone's. */
      async newPage(from) {
        // By its id: a closed app and another one in front are blank pages too.
        const { targetId } = from ? await from.send("Target.createTarget", { url: "about:blank" }) : {};
        const cdp = await attachApp({ port, title: "about:blank", id: targetId });
        await cdp.send("Page.enable");
        await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 3, mobile: true });
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await cdp.send("Emulation.setUserAgentOverride", { userAgent: IPHONE, platform: "iPhone" });
        await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
        // The phone's clipboard: the Mac's own must stay the user's.
        await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `navigator.clipboard && Object.assign(navigator.clipboard, {
          writeText: async (text) => { globalThis.phoneClipboard = text; }, readText: async () => globalThis.phoneClipboard || "" });${onEveryPage}` });
        return cdp;
      },
      stop
    };
    return { browser, page: handsOn(browser) };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** For another engine: `browser.newPage(old)` gives what the hands work through, `send`, `evaluate`, `waitForEvent` and `close`. */
export { handsOn };
