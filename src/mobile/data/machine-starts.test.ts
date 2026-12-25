import assert from "node:assert/strict";
import test from "node:test";
import { HubAnswerError } from "../../shared/hubDeviceClient";
import type { MachineStartRequestView } from "../../shared/machineDiskKey";
import type { Server } from "../protocol/server";
import { settled } from "../storage/memory.test-helpers";
import { createMachineStarts } from "./machine-starts";

type Answer = Awaited<ReturnType<Server["machineStarts"]>>;
const naming = (...ids: string[]): Answer => ({ requests: ids.map((requestId) => ({ requestId }) as MachineStartRequestView) });

/** The page of a browser, as far as the starts listen to it: `returns` is her coming back to the app. */
const page = (): { returns(): void } => {
  const listeners: Array<() => void> = [];
  const target = { addEventListener: (_type: string, listener: () => void) => listeners.push(listener), removeEventListener: () => undefined };
  Object.defineProperty(globalThis, "document", { value: target, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: { serviceWorker: { addEventListener: () => undefined, removeEventListener: () => undefined } }, configurable: true });
  return { returns: () => listeners.forEach((listener) => listener()) };
};

for (const { name, late, left } of [
  { name: "it names a machine confirmed since", late: async () => naming("one"), left: [] },
  { name: "the server knew no machines then", late: async () => { throw new HubAnswerError(404, ""); }, left: ["one"] }
]) {
  test(`a read that a later one overtook changes nothing: ${name}`, async (context) => {
    const { returns } = page();
    let answerFirst = (): void => undefined;
    const answers = [new Promise<void>((resolve) => { answerFirst = resolve; }).then(late), Promise.resolve(naming(...left))];
    const server = { machineStarts: () => answers.shift()! } as Pick<Server, "machineStarts" | "confirmMachineStart" | "removeMachine">;
    const starts = createMachineStarts({ server, isVisible: () => true });
    context.after(starts.start());
    returns();
    await settled();
    answerFirst();
    await settled();
    assert.deepEqual(starts.all.get()?.map(({ requestId }) => requestId), left);
  });
}
