import assert from "node:assert/strict";
import test from "node:test";
import { HubAnswerError } from "../../shared/hubDeviceClient";
import type { MachineStartRequestView } from "../../shared/machineDiskKey";
import type { Server } from "../protocol/server";
import { settled } from "../storage/memory.test-helpers";
import { createMachineStarts } from "./machine-starts";

type Answer = Awaited<ReturnType<Server["machineStarts"]>>;
const naming = (...ids: string[]): Answer => ({ requests: ids.map((requestId) => ({ requestId }) as MachineStartRequestView) });

/** The page of a browser, as far as the starts listen to it: `online` is the phone finding its network again with the app in front. */
const page = (): { online(): void } => {
  const window = new EventTarget();
  Object.defineProperty(globalThis, "window", { value: window, configurable: true });
  Object.defineProperty(globalThis, "document", { value: new EventTarget(), configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: { serviceWorker: { addEventListener: () => undefined, removeEventListener: () => undefined } }, configurable: true });
  return { online: () => void window.dispatchEvent(new Event("online")) };
};

for (const { name, late, left } of [
  { name: "it names a machine confirmed since", late: async () => naming("one"), left: [] },
  { name: "the server knew no machines then", late: async () => { throw new HubAnswerError(404, ""); }, left: ["one"] }
]) {
  test(`a read that a later one overtook changes nothing: ${name}`, async (context) => {
    const { online } = page();
    let answerFirst = (): void => undefined;
    const answers = [new Promise<void>((resolve) => { answerFirst = resolve; }).then(late), Promise.resolve(naming(...left))];
    const server = { machineStarts: () => answers.shift()! } as Pick<Server, "machineStarts" | "confirmMachineStart" | "removeMachine">;
    const starts = createMachineStarts({ server, isVisible: () => true });
    context.after(starts.start());
    online();
    await settled();
    answerFirst();
    await settled();
    assert.deepEqual(starts.all.get()?.map(({ requestId }) => requestId), left);
  });
}

test("a start answered elsewhere goes with the server's refusal, one that failed otherwise stays", async (context) => {
  page();
  let refusal = 503;
  const server = {
    machineStarts: async () => refusal === 409 ? naming() : naming("one"),
    confirmMachineStart: async () => { throw new HubAnswerError(refusal, ""); }
  } as unknown as Pick<Server, "machineStarts" | "confirmMachineStart" | "removeMachine">;
  const starts = createMachineStarts({ server, isVisible: () => true });
  context.after(starts.start());
  await settled();
  const leftAfter = async (status: number): Promise<number | undefined> => {
    refusal = status;
    await starts.answer(starts.all.get()![0]!, "confirm");
    return starts.all.get()?.length;
  };
  assert.deepEqual([await leftAfter(503), await leftAfter(409)], [1, 0]);
});
