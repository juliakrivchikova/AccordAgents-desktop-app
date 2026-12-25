import type { HubMachineStatus } from "../../shared/hubProtocol";
import { normalizePhoneNumber } from "../../shared/urgentAlerts";
import { AnswerError, failureOf, isUnreached } from "../protocol/failures";
import type { Server } from "../protocol/server";
import { createStore, keepSame, type ReadableStore } from "./store";

const READ_EVERY_MS = 15_000;
const NUMBER_KEPT_MS = 60_000;
/** A server older than this app does not say the number; it updates itself later than the app does. */
const REFUSAL_KEPT_MS = 60 * 60_000;

/** What Settings shows of her server. */
export interface AccountState {
  machines: readonly HubMachineStatus[];
  /** The number her alert calls come from, once her server names one. */
  callFrom?: string;
}

export interface Account {
  /** Undefined until the first read has ended; without a connection the last answers stay. */
  state: ReadableStore<AccountState | undefined>;
  /** Settings opened, or a machine was woken. */
  read(): void;
  /** Goes on reading the machines while the app is in front. Returns how to stop. */
  start(): () => void;
}

/** `ofOneChat`: such a phone asks for nothing of the machines. */
export const createAccount = ({ server, isVisible, ofOneChat }: { server: Pick<Server, "machines" | "alertCallFrom">; isVisible(): boolean; ofOneChat: boolean }): Account => {
  const state = createStore<AccountState | undefined>(undefined);
  let isReading = false;
  let numberDueAt = 0;

  const readNumber = async (): Promise<string | undefined> => {
    numberDueAt = Date.now() + NUMBER_KEPT_MS;
    try {
      return normalizePhoneNumber((await server.alertCallFrom()).from ?? "");
    } catch (error) {
      const failure = failureOf(error);
      if ((error instanceof AnswerError && error.code === "access_denied") || failure.status === 404) {
        numberDueAt = Date.now() + REFUSAL_KEPT_MS;
        return undefined;
      }
      if (isUnreached(failure)) numberDueAt = 0;
      return state.get()?.callFrom;
    }
  };

  /** Both at once: Settings draws neither above the other later. */
  const read = async (withNumber: boolean): Promise<void> => {
    if (isReading || !isVisible()) return;
    isReading = true;
    const [machines, callFrom] = await Promise.all([
      ofOneChat ? [] : server.machines().catch(() => state.get()?.machines ?? []),
      (withNumber || numberDueAt === 0) && Date.now() >= numberDueAt ? readNumber() : state.get()?.callFrom
    ]);
    isReading = false;
    state.set(keepSame(state.get(), { machines, callFrom }));
  };

  const readMachines = (): void => void read(false);
  return {
    state,
    read: () => void read(true),
    start: () => {
      readMachines();
      const timer = setInterval(readMachines, READ_EVERY_MS);
      document.addEventListener("visibilitychange", readMachines);
      window.addEventListener("online", readMachines);
      return () => {
        clearInterval(timer);
        document.removeEventListener("visibilitychange", readMachines);
        window.removeEventListener("online", readMachines);
      };
    }
  };
};
