import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { MachinePageEvent, PageViewAsk } from "../../../shared/pageView";
import type { ViewRoom, ViewRoomOptions } from "../viewRoom";
import { MachinePage, type MachinePagePlace } from "./machinePage";

async function shown(t: TestContext) {
  const asked: PageViewAsk[] = [];
  const events: MachinePageEvent[] = [];
  let room!: Pick<ViewRoomOptions, "onMessage" | "onPeer">;
  const page = new MachinePage({
    window: () => undefined, invite: async () => undefined, emit: (event) => events.push(event), openTab: () => undefined, openOutside: () => undefined, command: () => undefined, log: () => undefined,
    openRoom: async (_machineId, handlers) => {
      room = handlers;
      return { send: (ask: PageViewAsk) => asked.push(ask), close: () => undefined } as unknown as ViewRoom;
    }
  });
  page.show({ conversationId: "chat", tab: { id: "a", machineId: "vm" }, width: 800, height: 600, scale: 2, zoom: 1 } as MachinePagePlace);
  t.after(() => page.show(undefined));
  await new Promise(setImmediate);
  room.onPeer(true);
  return { asked, events, page, room };
}

test("a lost picture begins the video again; only one lost soon after ends it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { asked, page } = await shown(t);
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

test("a folder goes with all that is in it, no faster than it is taken, beside other files; what fails is told", async (t) => {
  const { asked, events, page, room } = await shown(t);
  const own = await mkdtemp(path.join(tmpdir(), "page-files-"));
  t.after(() => rm(own, { recursive: true, force: true }));
  const trip = path.join(own, "Trip");
  const note = path.join(own, "note.txt");
  await mkdir(path.join(trip, "days", "empty"), { recursive: true });
  for (let at = 0; at < 70; at += 1) await writeFile(path.join(trip, "days", `${at}.txt`), "x");
  await writeFile(note, "note");
  await writeFile(path.join(trip, "locked.txt"), "x");
  await chmod(path.join(trip, "locked.txt"), 0);
  await symlink(trip, path.join(trip, "loop"));
  await symlink(path.join(own, "gone"), path.join(trip, "dangling"));
  const sent = (id: number) => asked.filter((ask) => ask.type === "file" && ask.id === id) as Array<Extract<PageViewAsk, { type: "file" }>>;
  const all = (id: number) => asked.find((ask) => ask.type === "files" && ask.id === id) as Extract<PageViewAsk, { type: "files" }> | undefined;
  const told = () => events.filter((event) => event.type === "sending").map(({ active, failed }) => failed ?? active);
  const until = async (done: () => unknown): Promise<void> => { while (!done()) await new Promise((resolve) => setTimeout(resolve, 5)); };
  const keep = (id: number): void => room.onMessage({ type: "kept", id, pieces: sent(id).length }, Buffer.alloc(0));
  const given = (id: number, failed?: "machine" | "page"): void => room.onMessage({ type: "given", id, failed }, Buffer.alloc(0));
  page.take("a", { type: "drop", at: { x: 1, y: 1 } }, [trip]);
  await until(() => sent(-1).length === 64);
  page.take("a", { type: "paste", text: "note.txt" }, [note, path.join(trip, "days", "empty")]);
  await until(() => all(-2));
  keep(-2);
  given(-2);
  await until(() => told().length === 3);
  assert.equal(sent(-1).length, 64);
  await until(() => { keep(-1); return all(-1); });
  given(-1);
  await until(() => told().length === 4);
  assert.deepEqual(told(), [true, true, true, "some"]);
  const names = sent(-1).map(({ name }) => name);
  assert.equal(names.length, 73);
  assert.deepEqual(names.filter((name) => name.endsWith("/")), ["Trip/", "Trip/days/", "Trip/days/empty/"]);
  assert.deepEqual(sent(-2).map(({ name }) => name), ["note.txt", "empty/"]);
  assert.deepEqual([all(-1)!.count, all(-2)!.count], [1, 2]);

  page.take("a", { type: "paste", text: "gone" }, [path.join(own, "gone")]);
  await until(() => all(-3));
  assert.equal(all(-3)!.count, 0);
  page.take("a", { type: "drop", at: { x: 1, y: 1 } }, [note]);
  await until(() => sent(-4).length);
  given(-4, "machine");
  await until(() => told().length === 8);
  assert.deepEqual(told().slice(4), [true, "reading", true, "machine"]);
});
