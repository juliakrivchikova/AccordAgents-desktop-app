import assert from "node:assert/strict";
import test from "node:test";
import type { PageViewAsk } from "../../../shared/pageView";
import type { ViewRoom, ViewRoomOptions } from "../viewRoom";
import { MachinePage, type MachinePagePlace } from "./machinePage";

test("a lost picture begins the video again; only one lost soon after ends it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const asked: PageViewAsk[] = [];
  let peer!: ViewRoomOptions["onPeer"];
  const page = new MachinePage({
    window: () => undefined, invite: async () => undefined, emit: () => undefined, openTab: () => undefined, openOutside: () => undefined, command: () => undefined, log: () => undefined,
    openRoom: async (_machineId, handlers) => {
      peer = handlers.onPeer;
      return { send: (ask: PageViewAsk) => asked.push(ask), close: () => undefined } as unknown as ViewRoom;
    }
  });
  page.show({ conversationId: "chat", tab: { id: "a", machineId: "vm" }, width: 800, height: 600, scale: 2, zoom: 1 } as MachinePagePlace);
  t.after(() => page.show(undefined));
  await new Promise(setImmediate);
  peer(true);
  const watched = () => asked.filter((ask) => ask.type === "watch").at(-1)!;
  const lose = (): boolean => {
    const { view } = watched();
    // Every picture that was on its way says so.
    for (let left = 3; left > 0; left -= 1) page.take("a", { type: "no-video", view });
    assert.equal(watched().view, view + 1);
    return watched().video;
  };
  assert.equal(lose(), true);
  t.mock.timers.tick(120_000);
  assert.equal(lose(), true);
  assert.equal(lose(), false);
});
