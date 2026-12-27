import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { TunnelClient } from "./hubTunnelClient";
import { ViewRoom } from "./viewRoom";

const KEY = Buffer.alloc(32, 7).toString("base64url");

/** Two devices' places in one room, and everything the server passed between them. */
function room(keys: [string, string] = [KEY, KEY]) {
  const passed: Array<{ to: number; ciphertext: string }> = [];
  /** What goes to these sides is kept until later, as on a line that broke without a word. */
  const held = { to: new Set<number>(), waiting: [] as typeof passed };
  const sides = ["computer", "machine"].map((deviceId, index) => {
    const events = new EventEmitter();
    const heard: Array<{ body: unknown; bytes: string }> = [];
    const there: boolean[] = [];
    let opened = 0;
    const client = {
      on: (event: string, listener: (...args: unknown[]) => void) => { events.on(event, listener); return () => undefined; },
      sendCiphertext: async ({ ciphertext }: { ciphertext: string }) => {
        passed.push({ to: 1 - index, ciphertext });
        if (held.to.has(1 - index)) held.waiting.push({ to: 1 - index, ciphertext });
        else sides[1 - index]!.events.emit("message", { ciphertext });
      },
      currentState: () => "connected",
      connect: async () => { opened += 1; },
      close: () => undefined
    } as unknown as TunnelClient;
    const view = new ViewRoom({
      client, key: keys[index]!, peerDeviceId: index ? "computer" : "machine",
      onMessage: (body, bytes) => heard.push({ body, bytes: Buffer.from(bytes).toString("latin1") }), onPeer: (is) => there.push(is)
    });
    return { deviceId, events, heard, there, view, opened: () => opened };
  });
  const [computer, machine] = sides as [typeof sides[0], typeof sides[0]];
  const meet = (): void => {
    computer.events.emit("peer", { type: "ready", peers: [] });
    machine.events.emit("peer", { type: "ready", peers: [{ deviceId: "computer" }] });
    computer.events.emit("peer", { type: "peer-connected", peer: { deviceId: "machine" } });
  };
  const release = (): void => {
    held.to.clear();
    for (const { to, ciphertext } of held.waiting.splice(0)) sides[to]!.events.emit("message", { ciphertext });
  };
  return { computer, machine, passed, meet, held, release };
}

test("what one side says the other hears whole, and the server sees none of it", () => {
  const { computer, machine, passed, meet } = room();
  meet();
  assert.deepEqual([computer.there.at(-1), machine.there.at(-1)], [true, true]);
  const picture = "x".repeat(4_000_000);
  computer.view.send({ type: "input", text: "hunter2" });
  machine.view.send({ type: "frame" }, Buffer.from(picture));
  assert.deepEqual(machine.heard, [{ body: { type: "input", text: "hunter2" }, bytes: "" }]);
  assert.deepEqual(computer.heard, [{ body: { type: "frame" }, bytes: picture }]);
  for (const { ciphertext } of passed) {
    assert.ok(ciphertext.length < 4_000_000, "the server takes no more in one message");
    assert.ok(!Buffer.from(ciphertext, "base64").includes("hunter2"));
  }
});

test("a message is taken once: the server cannot play it again, now or to a later connection", () => {
  const { computer, machine, passed, meet } = room();
  meet();
  computer.view.send({ type: "input", text: "yes" });
  const { ciphertext } = passed.at(-1)!;
  machine.events.emit("message", { ciphertext });
  // The machine is there anew and has heard nothing yet.
  machine.events.emit("peer", { type: "ready", peers: [] });
  machine.events.emit("message", { ciphertext });
  assert.equal(machine.heard.length, 1);
  machine.events.emit("peer", { type: "peer-connected", peer: { deviceId: "computer" } });
  assert.equal(machine.there.at(-1), true, "the two met again");
});

test("a side that falls silent is gone, and what it did comes too late once it is back", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const seconds = (count: number): void => { for (let i = 0; i < count; i += 1) t.mock.timers.tick(1_000); };
  const { computer, machine, meet, held, release } = room();
  meet();
  const met = [computer.there.length, machine.there.length];
  seconds(20);
  assert.deepEqual([computer.there.length, machine.there.length], met, "a page nobody touches stays");

  held.to = new Set([0, 1]);
  computer.view.send({ type: "input", text: "late" });
  seconds(5);
  assert.equal(computer.there.at(-1), true, "a moment of silence is nothing");
  // The server is still heard: only the other side is not.
  for (const { events } of [computer, machine]) events.emit("peer", { type: "peer-not-connected-elsewhere" });
  seconds(4);
  assert.deepEqual([computer.there.at(-1), machine.there.at(-1)], [false, false]);

  release();
  seconds(2);
  assert.deepEqual([computer.there.at(-1), machine.there.at(-1)], [true, true]);
  assert.deepEqual(machine.heard, []);
  computer.view.send({ type: "input", text: "now" });
  assert.deepEqual(machine.heard.map(({ body }) => body), [{ type: "input", text: "now" }]);
  assert.equal(computer.opened(), 0);

  held.to = new Set([1]);
  computer.view.send({ type: "input", text: "stuck" });
  seconds(10);
  assert.ok(machine.opened() > 0, "nothing at all is heard: the connection is made anew");
  release();
  assert.equal(machine.heard.length, 1, "what waited in the old one is not taken");
  computer.view.close();
  machine.view.close();
});

test("nothing is sent while the other side is away, and a stranger is nobody", () => {
  const { computer, machine, passed, meet } = room();
  meet();
  computer.events.emit("peer", { type: "peer-disconnected", peer: { deviceId: "machine" } });
  assert.equal(computer.there.at(-1), false);
  const before = passed.length;
  computer.view.send({ type: "input", text: "lost" });
  assert.equal(passed.length, before);
  assert.deepEqual(machine.heard, []);

  const strangers = room([KEY, Buffer.alloc(32, 8).toString("base64url")]);
  strangers.meet();
  assert.deepEqual([strangers.computer.there, strangers.machine.there], [[], []]);
});
