import type { MachineStartRequestView } from "../../shared/machineDiskKey";
import { failureOf } from "../protocol/failures";
import type { Server } from "../protocol/server";
import { onForeground } from "./foreground";
import { createStore, keepSame, type ReadableStore } from "./store";
import { onWorkerMessage } from "./worker";

const POLL_MS = 60_000;

/** Begins the name of its layer, which its number ends. By itself it is whichever asks first: the notification does not say which. */
export const MACHINE_START = "machine-start:";

/** A machine that waits for her word to start, and what became of the word she gave here. */
export interface MachineStart extends MachineStartRequestView {
  answer?: { act: "confirm" | "remove"; state: "going" | "taken" } | { failure: string };
}

export interface MachineStarts {
  /** Undefined until they are read. */
  all: ReadableStore<readonly MachineStart[] | undefined>;
  /** Straight to the server, never kept for later: a start is confirmed for the moment it asks. */
  answer(start: MachineStart, act: "confirm" | "remove"): Promise<void>;
  /** Reads them at once, every minute while the app is in front, on return to it and when the worker hears of one. Returns how to stop. */
  start(): () => void;
}

export const createMachineStarts = (deps: { server: Pick<Server, "machineStarts" | "confirmMachineStart" | "removeMachine">; isVisible(): boolean }): MachineStarts => {
  const all = createStore<readonly MachineStart[] | undefined>(undefined);
  const answerOf = (requestId: string): MachineStart["answer"] => all.get()?.find((start) => start.requestId === requestId)?.answer;
  const mark = (requestId: string, answer: MachineStart["answer"]): void =>
    all.set(all.get()?.map((start) => start.requestId === requestId ? { ...start, answer } : start));
  let reads = 0;
  const read = async (): Promise<void> => {
    if (!deps.isVisible()) return;
    const mine = ++reads;
    // A server without machines has none that ask. After any other failure those shown may still ask.
    const requests = await deps.server.machineStarts().then((answer) => answer.requests, (error: unknown) => failureOf(error).status === 404 ? [] : undefined);
    // What was asked for before a later read says less than that one.
    if (!requests || mine !== reads) return;
    // One she has answered here stays marked until the server lists it no more.
    all.set(keepSame(all.get(), requests.filter(({ confirmedAt }) => !confirmedAt).map((request) => ({ ...request, answer: answerOf(request.requestId) }))));
  };
  return {
    all,
    answer: async ({ requestId, startHash, deviceId }, act) => {
      const last = answerOf(requestId);
      if (last && "act" in last) return;
      mark(requestId, { act, state: "going" });
      try {
        await (act === "confirm" ? deps.server.confirmMachineStart(requestId, startHash) : deps.server.removeMachine(deviceId));
        mark(requestId, { act, state: "taken" });
      } catch (error) {
        const { reason, status = 0 } = failureOf(error);
        mark(requestId, { failure: reason });
        // Answered on the computer meanwhile: the list names it no more.
        if ([404, 409, 410].includes(status)) await read();
      }
    },
    start: () => {
      const again = (): void => void read();
      const timer = setInterval(again, POLL_MS);
      const stopForeground = onForeground(again);
      const stopHearing = onWorkerMessage(({ type }) => {
        if (type === "accord-machine-starts" || type === "accord-open-machine-starts") again();
      });
      again();
      return () => {
        clearInterval(timer);
        stopForeground();
        stopHearing();
      };
    }
  };
};

/** Those that still ask her. */
export const askingStarts = (starts: readonly MachineStart[]): MachineStart[] => starts.filter(({ answer }) => !answer || !("act" in answer) || answer.state === "going");
