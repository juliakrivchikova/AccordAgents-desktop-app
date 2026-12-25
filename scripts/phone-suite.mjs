/**
 * The phone suite: the built phone app in headless Chrome against the real
 * hub with its real SQLite, scenarios that act and look only as a person does.
 *
 * All of it: npm run test:phone
 * One file, once both are built (npm run build:main && npm run build:mobile):
 *   node --test --test-force-exit --test-timeout 120000 scripts/phone-send.test.mjs
 * One scenario of it: add --test-name-pattern "SEND-2".
 * PHONE_SHOTS=<folder> keeps a picture of the screen a scenario failed on.
 * PHONE_APP=next runs them on the new app (npm run build:phone) instead of today's.
 */
import path from "node:path";
import { mobileRoot, phoneRoot, serveMobileShell, startMobileHub } from "./mobile-hub-fixture.mjs";
import { eventually, startPhoneBrowser } from "./phone-browser.mjs";
import { layDown, pairedBefore } from "./phone-earlier.mjs";

const next = process.env.PHONE_APP === "next";
const { phoneDriver } = await import(next ? "./phone-driver-next.mjs" : "./phone-driver.mjs");
export { phoneDriver };
/** The built app the scenarios run on. */
export const appRoot = next ? phoneRoot : mobileRoot;
/** The screen a paired phone starts on when nothing says where to go. */
export const FIRST_SCREEN = next ? "chats" : "new chat";
/** From a fresh start to New chat, which today's app starts on. */
export const toNewChat = (phone) => (FIRST_SCREEN === "new chat" ? undefined : phone.newChat.open());

export { member } from "./mobile-hub-fixture.mjs";
export { eventually, stays } from "./phone-browser.mjs";

/** A time so many minutes ago, as messages carry it. */
export const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

/** Which of the phone's requests the gate acts on: what it writes (operations of these kinds, or any), or what it reads. */
export const writes = (...kinds) => (request) => request.method === "POST" && request.path === "/v3/ops" &&
  (kinds.length === 0 || (request.ops || []).some((op) => kinds.includes(op.kind)));
export const reads = (...names) => (request) => request.method === "GET" &&
  (names.length === 0 ? request.path.startsWith("/v1/phone/") : names.some((name) => request.path === `/v1/phone/${name}`));
export const everything = () => true;

/** The gate in front of the hub. Each act lasts until the function it returns is called. */
function gateOf(hub) {
  const acts = new Set();
  hub.setGate(async (request) => {
    // The browser's own question before a request is let through: what is dropped or held is what the phone asks.
    if (request.method === "OPTIONS") return undefined;
    for (const act of [...acts]) {
      const answer = act.on(request) ? await act.answer(request) : undefined;
      if (answer) return answer;
    }
    return undefined;
  });
  const start = (on, answer, end = () => undefined) => {
    const act = { on, answer };
    acts.add(act);
    return () => { acts.delete(act); end(); };
  };
  return {
    /** Such requests wait at the gate; let go, they reach the server. */
    hold(on) {
      let letGo;
      const open = new Promise((resolve) => { letGo = resolve; });
      return start(on, () => open, letGo);
    },
    /** Answered by an error in the server's place. */
    refuse: (on, status, error) => start(on, () => ({ status, body: { ok: false, error } })),
    /** No answer: the connection breaks. */
    drop: (on) => start(on, () => ({ drop: true })),
    /** Answered with this in the server's place, as one of another version would. */
    answer: (on, body) => start(on, () => ({ status: 200, body: { ok: true, ...body } })),
    /** The server answers that it does not take these operations, and why. */
    turnDown: (on, reason) => start(on, (request) => ({ status: 200, body: {
      ok: true, head: 0, results: request.ops.map((op) => ({ opId: op.opId, status: "rejected", reason }))
    } }))
  };
}

/** Answers on a slow way back: each is given by the server at once and reaches the phone when it is let go. For `onEveryPage`; slowAnswers holds and lets go. */
export const SLOW_ANSWERS = `{
  const ask = globalThis.fetch;
  const held = [];
  globalThis.slowAnswers = { about: undefined, count: () => held.length, letGo() { this.about = undefined; for (const arrive of held.splice(0)) arrive(); } };
  globalThis.fetch = async (...request) => {
    const answer = await ask(...request);
    const { about } = globalThis.slowAnswers;
    if (about && String(request[0].url || request[0]).includes(about)) await new Promise((arrive) => { held.push(arrive); });
    return answer;
  };
}`;
export const slowAnswers = (page) => ({
  start: (about) => page.run((see, what) => { globalThis.slowAnswers.about = what; }, about),
  given: () => eventually(() => page.run(() => { if (!globalThis.slowAnswers.count()) throw new Error("the server has not answered yet"); })),
  /** What is asked from now on comes at once; what is held stays held. */
  end: () => page.run(() => { globalThis.slowAnswers.about = undefined; }),
  letGo: () => page.run(() => { globalThis.slowAnswers.letGo(); })
});

/** Every operation of a kind the phone asked for, once each however often it was tried, taken or not. */
export function asked(hub, kind) {
  const ops = hub.requests.flatMap((request) => request.ops || []).filter((op) => op.kind === kind);
  return [...new Map(ops.map((op) => [op.opId, op])).values()];
}

/**
 * Runs a scenario on a phone of its own, paired unless `paired: false`, and
 * stops all it started, whatever happens. `seed(hub)` writes what is on the
 * server before the phone is opened. The other options go where they belong:
 * `hub` to startMobileHub, `intercept` to the site, the rest (width, height,
 * onEveryPage, args) to the browser.
 */
export async function withPhone({ seed, paired = true, hub: hubOptions, otherHubs = [], intercept, ...browserOptions }, scenario) {
  const stops = [];
  try {
    const hub = await startMobileHub(hubOptions);
    stops.push(() => hub.close());
    const site = await serveMobileShell({ hubOrigins: [hub.base, ...otherHubs.map((other) => other.base)], intercept, root: () => appRoot });
    stops.push(() => site.close());
    await seed?.(hub);
    const { browser, page } = await startPhoneBrowser(browserOptions);
    stops.push(() => browser.stop());
    const phone = phoneDriver(page, { site: site.origin });
    try {
      if (paired && !phone.pairing.accept) await pairedAlready({ phone, hub, site, page });
      else await page.startAt(paired ? (await hub.invite()).url(site.origin) : phone.home);
      if (paired) {
        await phone.pairing.accept?.();
        const { length } = await hub.storage.listConversations();
        if (length) await eventually(async () => { if (!(await phone.chats.sections()).length) throw new Error("the chats are not listed yet"); });
      }
      await scenario({ phone, hub, gate: gateOf(hub), site, page });
    } catch (error) {
      await tellWhatWasSeen(page, error).catch(() => undefined);
      throw error;
    }
  } finally {
    for (const stop of stops.reverse()) await stop().catch((error) => console.error("a stop of the phone suite failed:", error));
  }
}

/** Until the new app has its pairing screen: its phone was paired by an earlier build. */
async function pairedAlready({ phone, hub, site, page }) {
  const before = await pairedBefore(hub, { sealed: true });
  await layDown(page, site, { version: 7, rows: { meta: before.meta }, local: before.local });
  await phone.relaunch();
}

async function tellWhatWasSeen(page, error) {
  console.error(`${error.message.split("\n")[0]}\nThe phone showed:\n${await page.run(() => document.body.innerText.replace(/\n\s*\n+/g, "\n").slice(0, 3000))}`);
  if (process.env.PHONE_SHOTS) await page.picture(path.join(process.env.PHONE_SHOTS, `phone-${Date.now()}.png`));
}
