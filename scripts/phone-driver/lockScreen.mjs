/**
 * The phone around the app: its lock screen, the number on the app's icon,
 * the question whether the app may notify. The app's worker is the shipped
 * one, woken by a push Chrome delivers to it; only what headless Chrome has
 * no part for is stood in for, at the browser's edge (`homeScreen`).
 */
import { eventually } from "../phone-browser.mjs";

/**
 * For withPhone: a push service that hands out subscriptions (the real one is
 * never asked) and an owner who says yes when asked to allow alerts.
 * `address` is where this browser's push service would ring.
 */
export function homeScreen({ address = "https://fcm.googleapis.com/fcm/send/" } = {}) {
  return { onEveryPage: `(() => {
    // Kept by the phone, not by the page: it outlives a start of the app.
    const kept = () => JSON.parse(localStorage.getItem("the phone itself") || '{ "made": 0 }');
    const keep = (change) => localStorage.setItem("the phone itself", JSON.stringify({ ...kept(), ...change }));
    const subscription = () => {
      const endpoint = ${JSON.stringify(address)} + kept().held;
      return { endpoint, expirationTime: null, toJSON: () => ({ endpoint, keys: { p256dh: "p256dh", auth: "auth" } }), unsubscribe: async () => { keep({ held: undefined }); return true; } };
    };
    PushManager.prototype.getSubscription = async () => (kept().held ? subscription() : null);
    // As a push service does: another one only once the one it gave was given back.
    PushManager.prototype.subscribe = async () => { const { made, held } = kept(); if (!held) keep({ made: made + 1, held: made + 1 }); return subscription(); };
    Object.defineProperty(Notification, "permission", { get: () => (kept().allowed ? "granted" : "default") });
    Notification.requestPermission = async () => { keep({ allowed: true }); return "granted"; };
    (${paintIcon})(navigator);
  })();` };
}

/** Headless Chrome has no Home Screen to draw the number on: it is kept with its time, in the page and in the worker. */
function paintIcon(navigator) {
  const paint = (number) => async () => { globalThis.phoneIcon = { number, at: Date.now() }; };
  navigator.setAppBadge = (number) => paint(number)();
  navigator.clearAppBadge = paint(0);
}

/**
 * For the app's worker, before a push and before each look: Chrome forgets a
 * notification when it is asked for the list while it shows it, so showing
 * and asking take turns. The app asks only for what it has shown; a test
 * that waits for a notification asks all the time.
 */
export function takeTurns() {
  if (globalThis.phoneTurn) return;
  globalThis.phoneTurn = Promise.resolve();
  const { prototype } = ServiceWorkerRegistration;
  for (const name of ["showNotification", "getNotifications"]) {
    const real = prototype[name];
    prototype[name] = function (...given) {
      const done = globalThis.phoneTurn.then(() => real.apply(this, given));
      globalThis.phoneTurn = done.catch(() => undefined);
      return done;
    };
  }
}

export function lockScreen(page, { home, comeBack }) {
  const { origin } = new URL(home);
  let icon = { number: 0, at: 0 };

  /** Runs a function in the app's worker, started if it sleeps. */
  async function inWorker(fn, ...args) {
    const { sessionId } = await eventually(async () => {
      const { targetInfos } = await page.cdp.send("Target.getTargets");
      const worker = targetInfos.find((target) => target.type === "service_worker" && target.url.startsWith(origin));
      if (!worker) {
        await page.cdp.send("ServiceWorker.enable");
        await page.cdp.send("ServiceWorker.startWorker", { scopeURL: home });
        throw new Error("the app's worker is not running");
      }
      return page.cdp.send("Target.attachToTarget", { targetId: worker.targetId });
    });
    const answered = page.cdp.waitForEvent("Target.receivedMessageFromTarget", { predicate: (event) => event.sessionId === sessionId && JSON.parse(event.message).id === 1 });
    await page.cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id: 1, method: "Runtime.evaluate",
      params: { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true } }) });
    const { result: answer, error } = JSON.parse((await answered).message);
    await page.cdp.send("Target.detachFromTarget", { sessionId });
    if (error || answer.exceptionDetails) throw new Error(`in the worker: ${error?.message || answer.exceptionDetails.exception?.description || answer.exceptionDetails.text}`);
    return answer.result.value;
  }

  const notifications = async () => {
    await inWorker(takeTurns);
    return inWorker(async () => (await self.registration.getNotifications()).map(({ title, body }) => ({ title, body })));
  };

  return {
    /** Closes the app, as a swipe up in the app switcher does. */
    closeApp: () => page.startAt("about:blank"),
    lockScreen: {
      /** The push service rings the phone: a push that says nothing, as the server sends it. */
      async ring() {
        await page.cdp.send("Browser.grantPermissions", { origin, permissions: ["notifications"] });
        await inWorker(`() => (${paintIcon})(self.navigator)`);
        await inWorker(takeTurns);
        const known = page.cdp.waitForEvent("ServiceWorker.workerRegistrationUpdated", { predicate: ({ registrations }) => registrations.some((one) => one.scopeURL === home && !one.isDeleted) });
        await page.cdp.send("ServiceWorker.disable");
        await page.cdp.send("ServiceWorker.enable");
        const { registrations } = await known;
        await page.cdp.send("ServiceWorker.deliverPushMessage", { origin, registrationId: registrations.find((one) => one.scopeURL === home && !one.isDeleted).registrationId, data: "" });
      },
      /** What stands on it: `title` and `body` of each notification. */
      notifications,
      /** Waits for the one that says this and taps it: the app comes in front, or is opened where its worker says. */
      async tap(words) {
        await eventually(async () => {
          const shown = await notifications();
          if (!shown.some(({ title, body }) => `${title} ${body}`.includes(words))) throw new Error(`no notification says "${words}": ${JSON.stringify(shown)}`);
        });
        const { address, isAsked } = await inWorker(async (said) => {
          const notification = (await self.registration.getNotifications()).find(({ title, body }) => `${title} ${body}`.includes(said));
          const event = new NotificationEvent("notificationclick", { notification });
          const work = [];
          let address;
          let isAsked = false;
          // Only a finger lets a worker bring a page in front or open one: the phone does both below, when it is asked to.
          event.waitUntil = (one) => { work.push(one); };
          WindowClient.prototype.focus = async function () { isAsked = true; return this; };
          self.clients.openWindow = async (url) => { address = new URL(url, self.registration.scope).href; return null; };
          self.dispatchEvent(event);
          await Promise.all(work);
          return { address, isAsked };
        }, words);
        if (address) return page.startAt(address);
        if (!isAsked) throw new Error(`a tap on "${words}" leaves her where she is: the worker neither opens the app nor asks for it in front`);
        await comeBack();
      }
    },
    /** The number on the app's icon: 0 while there is none. */
    async iconNumber() {
      // The page last: it answers the worker, now and then within the same millisecond.
      const seen = await Promise.all([inWorker(() => globalThis.phoneIcon), page.run(() => globalThis.phoneIcon)]);
      icon = [icon, ...seen.filter(Boolean)].reduce((last, one) => (one.at >= last.at ? one : last));
      return icon.number;
    },
    /** Where the browser's push service rings this phone now, or undefined while it has given nothing out. */
    rungAt: () => page.run(async () => (await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.endpoint)
  };
}
