import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { TunnelClient } from "./hubTunnelClient";
import { ViewRoom } from "./viewRoom";

const KEY = Buffer.alloc(32, 7).toString("base64url");

/** Two devices' places in one room, and everything the server passed between them. */
function room(keys: [string, string] = [KEY, KEY]) {
  const passed: Array<{ to: number; ciphertext: string }> = [];
  const sides = ["computer", "machine"].map((deviceId, index) => {
    const events = new EventEmitter();
    const heard: Array<{ body: unknown; bytes: string }> = [];
    const there: boolean[] = [];
    const client = {
      on: (event: string, listener: (...args: unknown[]) => void) => { events.on(event, listener); return () => undefined; },
      sendCiphertext: async ({ ciphertext }: { ciphertext: string }) => {
        passed.push({ to: 1 - index, ciphertext });
        sides[1 - index]!.events.emit("message", { ciphertext });
      },
      close: () => undefined
    } as unknown as TunnelClient;
    const view = new ViewRoom({
      client, key: keys[index]!, peerDeviceId: index ? "computer" : "machine",
      onMessage: (body, bytes) => heard.push({ body, bytes: Buffer.from(bytes).toString("latin1") }), onPeer: (is) => there.push(is)
    });
    return { deviceId, events, heard, there, view };
  });
  const [computer, machine] = sides as [typeof sides[0], typeof sides[0]];
  const meet = (): void => {
    computer.events.emit("peer", { type: "ready", peers: [] });
    machine.events.emit("peer", { type: "ready", peers: [{ deviceId: "computer" }] });
    computer.events.emit("peer", { type: "peer-connected", peer: { deviceId: "machine" } });
  };
  return { computer, machine, passed, meet };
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
