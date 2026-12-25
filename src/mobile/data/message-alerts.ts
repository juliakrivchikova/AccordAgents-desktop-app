import { base64ToBytes } from "../../shared/hubDeviceClient";
import { failureOf, isUnreached, type Failure } from "../protocol/failures";
import type { Server } from "../protocol/server";
import { createStore, type ReadableStore } from "./store";

/** Whether her server rings this phone. `refused`: it does not ring the push service of this browser. `renewal`: how the last one went that she asked for or has to know of. */
export interface AlertsState {
  is: "off" | "on" | "denied" | "unsupported" | "refused";
  renewal?: "running" | "done" | Failure;
}

export interface MessageAlerts {
  state: ReadableStore<AlertsState>;
  /** Asks the system for permission. Only straight from a tap: iOS does not ask otherwise. */
  turnOn(): Promise<void>;
  /** A subscription can be dead and look alive: another one is the only cure from here. */
  reconnect(): Promise<void>;
  /** Takes up what she chose in the system's settings, and renews the subscription: once at each launch. */
  start(): () => void;
}

const chosen = (): AlertsState => {
  if (!("Notification" in window && "PushManager" in window && "serviceWorker" in navigator)) return { is: "unsupported" };
  return { is: Notification.permission === "granted" ? "on" : Notification.permission === "denied" ? "denied" : "off" };
};

export const createMessageAlerts = (server: Pick<Server, "pushKey" | "subscribeToPush">): MessageAlerts => {
  const state = createStore(chosen());
  let renewing: Promise<AlertsState> | undefined;

  const subscribeAnew = async (): Promise<void> => {
    const { pushManager } = await navigator.serviceWorker.ready;
    // Before the old one is given up: a phone that cannot reach her server keeps it.
    const key = base64ToBytes((await server.pushKey()).replace(/-/g, "+").replace(/_/g, "/"));
    const old = await pushManager.getSubscription();
    await old?.unsubscribe().catch((error: unknown) => console.warn("The old subscription stays.", error));
    const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await server.subscribeToPush(subscription.toJSON());
  };

  /** One at a time: two would undo each other's. */
  const renew = (): Promise<AlertsState> => {
    renewing ??= subscribeAnew().then(
      (): AlertsState => ({ is: "on", renewal: "done" }),
      (error: unknown): AlertsState => {
        const failure = failureOf(error);
        return failure.status === 400 ? { is: "refused" } : { is: "on", renewal: failure };
      }
    ).finally(() => { renewing = undefined; });
    return renewing;
  };

  const renewAtLaunch = async (): Promise<void> => {
    const now = await renew();
    // Of a start without a connection there is nothing to tell: the subscription it had stays.
    if (now.is === "refused" || (typeof now.renewal === "object" && !isUnreached(now.renewal))) state.set(now);
  };

  const reconnect = async (): Promise<void> => {
    state.set({ is: "on", renewal: "running" });
    state.set(await renew());
  };

  const followHerChoice = (): void => {
    const now = chosen();
    if (document.visibilityState !== "visible" || state.get().is === "refused" || now.is === state.get().is) return;
    state.set(now);
    if (now.is === "on") void renewAtLaunch();
  };

  return {
    state,
    reconnect,
    turnOn: async () => {
      await Notification.requestPermission();
      state.set(chosen());
      if (state.get().is !== "on") return;
      const now = await renew();
      state.set(now.is === "on" && now.renewal === "done" ? { is: "on" } : now);
    },
    start: () => {
      if (state.get().is === "on") void renewAtLaunch();
      document.addEventListener("visibilitychange", followHerChoice);
      return () => document.removeEventListener("visibilitychange", followHerChoice);
    }
  };
};
