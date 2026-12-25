import { urgentAlertAwaitsGotIt, type UrgentAlertView } from "../../shared/urgentAlerts";
import { failureOf } from "../protocol/failures";
import type { Server } from "../protocol/server";
import { createStore, type ReadableStore } from "./store";

/** Where a Got it, or the cross of an alert, stands. A failure stays until the next try, wherever she goes meanwhile. */
export type AlertClosing = { state: "sending" } | { state: "failed"; reason: string; awaited: boolean };

export interface Alerts {
  closing: ReadableStore<Readonly<Record<string, AlertClosing | undefined>>>;
  /** Those closed here, as her server answered: a page read before does not know it. */
  closed: ReadableStore<Readonly<Record<string, UrgentAlertView>>>;
  /** Straight to the server and never queued: she has to know at once whether her phone will ring. */
  close(alert: UrgentAlertView): Promise<void>;
}

export const createAlerts = (server: Pick<Server, "closeAlert">): Alerts => {
  const closing = createStore<Readonly<Record<string, AlertClosing | undefined>>>({});
  const closed = createStore<Readonly<Record<string, UrgentAlertView>>>({});
  const show = (alertId: string, stands: AlertClosing | undefined): void => closing.set({ ...closing.get(), [alertId]: stands });
  return {
    closing,
    closed,
    close: async (alert) => {
      show(alert.id, { state: "sending" });
      try {
        const answered = await server.closeAlert(alert.id);
        closed.set({ ...closed.get(), [alert.id]: answered });
        show(alert.id, undefined);
      } catch (error) {
        show(alert.id, { state: "failed", reason: failureOf(error).reason, awaited: urgentAlertAwaitsGotIt(alert) });
      }
    }
  };
};
