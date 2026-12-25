import { base64ToBytes } from "../../shared/hubDeviceClient";
import { failureOf, isUnreached, type Failure } from "../protocol/failures";
import type { Server } from "../protocol/server";
import { onForeground } from "./foreground";
import { IDLE, readInto, type Load } from "./load";
import { createStore, type ReadableStore } from "./store";
import { workerReady } from "./worker";

/**
 * Whether her server rings this phone. `turning-on`: she allowed it, and the
 * server does not know yet where to ring. `refused`: it does not ring the push
 * service of this browser. `renewal`: how the last try went that she asked for
 * or has to know of.
 */
export interface AlertsState {
  is: "off" | "turning-on" | "on" | "denied" | "unsupported" | "refused";
  renewal?: "running" | "done" | Failure;
}

export interface MessageAlerts {
  state: ReadableStore<AlertsState>;
  /** Asks the system for permission. Only straight from a tap: iOS does not ask otherwise. */
  turnOn(): Promise<void>;
  /** Tries once more. A subscription can be dead and look alive: another one is the only cure from here. */
  reconnect(): void;
  /** Takes up what she chose in the system's settings, and renews the subscription: once in each start, at a time the server is there. */
  start(): () => void;
}

/** `on`: she allowed them. */
const chosen = (): "off" | "on" | "denied" | "unsupported" => {
  if (!("Notification" in window && "PushManager" in window && "serviceWorker" in navigator)) return "unsupported";
  return Notification.permission === "granted" ? "on" : Notification.permission === "denied" ? "denied" : "off";
};

export const createMessageAlerts = ({ server, isVisible }: { server: Pick<Server, "pushKey" | "subscribeToPush">; isVisible(): boolean }): MessageAlerts => {
  const state = createStore<AlertsState>({ is: chosen() });
  let load: Load = IDLE;
  let renewing: Promise<void> | undefined;
  let isRenewed = false;
  let isStopped = false;
  /** The browser holds a subscription only while her server knows of it: one it did not take is given back. */
  let isSubscribed = false;

  const subscribeAnew = async (): Promise<void> => {
    const { pushManager } = await workerReady();
    const old = await pushManager.getSubscription();
    isSubscribed = old !== null;
    if (!isSubscribed && state.get().is === "on") state.set({ is: "turning-on" });
    // Before the old one is given up: a phone that cannot reach her server keeps it.
    const key = base64ToBytes((await server.pushKey()).replace(/-/g, "+").replace(/_/g, "/"));
    await old?.unsubscribe().catch((error: unknown) => console.warn("The old subscription stays.", error));
    isSubscribed = false;
    const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      // An AbortError of the push service, which is not one of her server.
      .catch((error: unknown) => { throw new Error((error as Error).message, { cause: error }); });
    try {
      await server.subscribeToPush(subscription.toJSON());
      isSubscribed = true;
    } catch (error) {
      await subscription.unsubscribe().catch((again: unknown) => console.warn("The subscription her server does not know stays.", again));
      throw error;
    }
  };

  /** Tried until it is done, as long as she has the app in front. One at a time: two would undo each other's. */
  const renew = (): void => {
    void readInto({
      ask: () => renewing ??= subscribeAnew().finally(() => { renewing = undefined; }),
      take: () => {
        const { is, renewal } = state.get();
        isRenewed = true;
        state.set(is === "on" && (renewal === "running" || renewal === "done") ? { is, renewal: "done" } : { is: "on" });
      },
      load: () => load,
      show: (next) => {
        load = next;
        if (next.state !== "failed") return;
        const { failure } = next;
        if (failure.status === 400) state.set({ is: "refused" });
        // Of a start without a connection there is nothing to tell: the subscription it had stays.
        else if (state.get().renewal === "running" || !isSubscribed || !isUnreached(failure)) state.set({ is: isSubscribed ? "on" : "turning-on", renewal: failure });
      },
      isWanted: () => !isStopped && isVisible()
    });
  };

  const reconnect = (): void => {
    isRenewed = false;
    state.set({ is: state.get().is === "on" ? "on" : "turning-on", renewal: "running" });
    renew();
  };

  const followHerChoice = (): void => {
    const { is } = state.get();
    if (!isVisible() || is === "refused") return;
    const now = chosen();
    if (now !== "on") {
      isRenewed = false;
      if (now !== is) state.set({ is: now });
    } else if (!isRenewed) {
      if (is === "off" || is === "denied") state.set({ is: "turning-on" });
      renew();
    }
  };

  return {
    state,
    reconnect,
    turnOn: async () => {
      try {
        await Notification.requestPermission();
      } catch (error) {
        return state.set({ is: "off", renewal: failureOf(error) });
      }
      if (chosen() === "on") reconnect();
      else state.set({ is: chosen() });
    },
    start: () => {
      followHerChoice();
      const stopForeground = onForeground(followHerChoice);
      return () => {
        isStopped = true;
        stopForeground();
      };
    }
  };
};
