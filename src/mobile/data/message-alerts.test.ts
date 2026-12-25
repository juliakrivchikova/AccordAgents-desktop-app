import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { HubAnswerError, HubUnreachableError } from "../../shared/hubDeviceClient";
import { settled } from "../storage/memory.test-helpers";
import { createMessageAlerts, type AlertsState } from "./message-alerts";

/** A phone whose browser gives out subscriptions, and a server that knows those it was told of. */
const phoneWith = (t: TestContext, { permission = "default", subscribed = false }: { permission?: NotificationPermission; subscribed?: boolean }) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let given = 0;
  const known: number[] = subscribed ? [0] : [];
  const phone = { held: subscribed ? 0 : undefined as number | undefined, says: undefined as Error | undefined, known };
  const subscriptionOf = (id: number) => ({ toJSON: () => ({ endpoint: String(id) }), unsubscribe: async () => { phone.held = undefined; } });
  const pushManager = {
    getSubscription: async () => phone.held === undefined ? null : subscriptionOf(phone.held),
    subscribe: async () => subscriptionOf(phone.held = ++given)
  };
  const Notification = { permission, requestPermission: async () => { Notification.permission = "granted"; } };
  const globals = {
    window: Object.assign(new EventTarget(), { Notification, PushManager: {} }), Notification, document: new EventTarget(),
    navigator: { serviceWorker: { ready: Promise.resolve({ pushManager }) } }
  };
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => before ? Object.defineProperty(globalThis, name, before) : Reflect.deleteProperty(globalThis, name));
  }
  const answer = <T>(value: T): T => {
    if (phone.says) throw phone.says;
    return value;
  };
  const alerts = createMessageAlerts({
    isVisible: () => true,
    server: { pushKey: async () => answer("AAAA"), subscribeToPush: async ({ endpoint }) => { answer(0); known.push(Number(endpoint)); return {} as never; } }
  });
  const told = async (): Promise<[AlertsState["is"], string]> => {
    for (let turn = 0; turn < 5; turn += 1) await settled();
    const { is, renewal = "" } = alerts.state.get();
    return [is, typeof renewal === "string" ? renewal : renewal.cause];
  };
  return { phone, alerts, told };
};

test("alerts are on only once her server knows the phone, and it is tried until then", async (t) => {
  const { phone, alerts, told } = phoneWith(t, {});
  phone.says = new HubUnreachableError("offline");
  await alerts.turnOn();
  assert.deepEqual([await told(), phone.held], [["turning-on", "network"], undefined]);
  phone.says = undefined;
  t.mock.timers.tick(2_000);
  assert.deepEqual([await told(), phone.known], [["on", ""], [phone.held]]);
});

test("a start without a connection keeps the subscription it has, and renews it later", async (t) => {
  const { phone, alerts, told } = phoneWith(t, { permission: "granted", subscribed: true });
  phone.says = new HubUnreachableError("offline");
  alerts.start();
  assert.deepEqual([await told(), phone.held], [["on", ""], 0]);
  phone.says = undefined;
  t.mock.timers.tick(2_000);
  assert.deepEqual([await told(), phone.known], [["on", ""], [0, 1]]);
});

test("allowed before, but unknown to her server: that is not on", async (t) => {
  const { phone, alerts, told } = phoneWith(t, { permission: "granted" });
  phone.says = new HubUnreachableError("offline");
  alerts.start();
  assert.deepEqual(await told(), ["turning-on", "network"]);
});

test("Reconnect says that it did, also while the renewal of the start runs", async (t) => {
  const { alerts, told } = phoneWith(t, { permission: "granted", subscribed: true });
  alerts.start();
  alerts.reconnect();
  assert.deepEqual(await told(), ["on", "done"]);
});

test("a Reconnect that failed after the start's renewal is tried again on a return to the app", async (t) => {
  const { phone, alerts, told } = phoneWith(t, { permission: "granted", subscribed: true });
  alerts.start();
  await told();
  phone.says = new HubAnswerError(403, "");
  alerts.reconnect();
  assert.equal((await told())[0], "on");
  phone.says = undefined;
  window.dispatchEvent(new Event("online"));
  assert.deepEqual([await told(), phone.known], [["on", ""], [0, 1, 2]]);
});

test("a server that does not ring this browser is not asked again", async (t) => {
  const { phone, alerts, told } = phoneWith(t, {});
  phone.says = new HubAnswerError(400, `{"error":"push service not allowed"}`);
  await alerts.turnOn();
  assert.deepEqual(await told(), ["refused", ""]);
});
