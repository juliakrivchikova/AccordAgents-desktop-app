import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { MachineMirrorInspection } from "../shared/machineInstall";
import type { MachineCopyAckBody, MachineCopyPieceBody, MachineProjectCopy } from "../shared/machineProjectCopy";
import type { MachineOperationContext } from "../main/services/machineOperations/runner";
import { ProjectCopySender } from "../main/services/projectCopy/sender";
import { writeProjectSnapshot, type ProjectSnapshot } from "../main/services/projectCopy/snapshot";
import { copyIdOf } from "../main/services/projectCopy/copier";
import { MachineProjectCopies, type MachineProjectCopiesOptions } from "./projectCopy";

const MACHINE = "machine-1";

interface Stand {
  dir: string;
  source: string;
  installRoot: string;
  repo: string;
  snapshot: ProjectSnapshot;
  copy: MachineProjectCopy;
  /** The pieces that reached the machine, by offset. */
  delivered: number[];
}

async function stand(t: TestContext): Promise<Stand> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pcopy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "project");
  fs.mkdirSync(path.join(source, "src"), { recursive: true });
  fs.writeFileSync(path.join(source, "README.md"), "# project\n");
  for (let index = 0; index < 8; index += 1) fs.writeFileSync(path.join(source, "src", `blob-${index}.bin`), randomBytes(256 * 1024));
  const snapshot = await writeProjectSnapshot(source, path.join(dir, "snapshots"));
  const installRoot = path.join(dir, "machine");
  const slug = "project-0123456789";
  const copy: MachineProjectCopy = { copyId: copyIdOf(slug, snapshot.sha256), slug, bytes: snapshot.bytes, sha256: snapshot.sha256, pieceBytes: 64 * 1024 };
  return { dir, source, installRoot, repo: path.join(installRoot, "workspace", "mirrors", copy.slug, "repo"), snapshot, copy, delivered: [] };
}

/** How a copy at `repo` looks, as the probe says it (no git here). */
async function inspect(repo: string): Promise<MachineMirrorInspection> {
  if (!fs.existsSync(repo)) return { path: repo, state: "absent", worktrees: [], dirtyPaths: [] };
  const dirty = fs.existsSync(path.join(repo, "UNCOMMITTED"));
  return { path: repo, state: dirty ? "dirty" : "clean", worktrees: [], dirtyPaths: dirty ? ["UNCOMMITTED"] : [] };
}

async function publish(staging: string, repo: string): Promise<void> {
  if (fs.existsSync(repo)) throw new Error("The machine already has this project; nothing was replaced.");
  fs.renameSync(staging, repo);
}

/** The room between this computer and the machine: pieces and acks both
 *  ways, a moment later, losing or damaging what `lose` names. */
function room(s: Stand, options: Partial<MachineProjectCopiesOptions> = {}, lose: (piece: MachineCopyPieceBody, count: number) => "keep" | "drop" | "damage" = () => "keep") {
  let listener: ((ack: MachineCopyAckBody) => void) | undefined;
  let count = 0;
  const machine = new MachineProjectCopies({
    installRoot: s.installRoot, inspect, publish,
    send: async (ack) => { setImmediate(() => listener?.(ack)); },
    ...options
  });
  const link = {
    sendCopyPiece: async (_machineId: string, piece: MachineCopyPieceBody) => {
      count += 1;
      const fate = lose(piece, count);
      if (fate === "drop") return;
      const delivered = fate === "damage" ? { ...piece, data: Buffer.from("not this").toString("base64") } : piece;
      setImmediate(() => { s.delivered.push(piece.offset); machine.piece(delivered); });
    },
    onCopyAck: (_machineId: string, _copyId: string, next: (ack: MachineCopyAckBody) => void) => { listener = next; return () => { listener = undefined; }; },
    copyBacklog: () => 0
  };
  return { machine, link };
}

function context(signal: AbortSignal, steps: string[] = []): MachineOperationContext {
  const askedAt = Date.now();
  return {
    requestId: "request", signal, heardAt: () => askedAt,
    progress: (update) => { steps.push(update.phase); },
    input: () => Promise.reject(new Error("no input here"))
  };
}

function files(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (relative: string): void => {
    for (const name of fs.readdirSync(path.join(root, relative)).sort()) {
      const item = relative ? `${relative}/${name}` : name;
      if (fs.statSync(path.join(root, item)).isDirectory()) walk(item);
      else out[item] = fs.readFileSync(path.join(root, item)).toString("base64");
    }
  };
  walk("");
  return out;
}

function leftovers(s: Stand): string[] {
  const mirrors = path.join(s.installRoot, "workspace", "mirrors");
  if (!fs.existsSync(mirrors)) return [];
  return fs.readdirSync(mirrors).flatMap((name) => name.startsWith(".") ? [name]
    : fs.readdirSync(path.join(mirrors, name)).filter((inner) => inner !== "repo").map((inner) => `${name}/${inner}`));
}

test("a project arrives whole through lost and damaged pieces, and is published once", async (t) => {
  const s = await stand(t);
  const { machine, link } = room(s, {}, (_piece, count) => (count === 5 ? "drop" : count === 9 ? "damage" : "keep"));
  const sender = new ProjectCopySender(link, MACHINE, s.copy, s.snapshot.file, { resendAfterMs: 300, tickMs: 5 });
  const sending = sender.run();
  const steps: string[] = [];
  const result = await machine.receive(s.copy, context(new AbortController().signal, steps));
  sender.stop();
  await sending;
  assert.equal(result.copied, true);
  assert.deepEqual(files(s.repo), files(s.source));
  assert.deepEqual(leftovers(s), [], "no snapshot or unpacked folder is left behind");
  assert.ok(steps.includes("Unpacking the project") && steps.includes("Receiving the project"));
});

test("asked again while it is unpacked, the same snapshot waits for that copy and finds it, never sharing its folder", async (t) => {
  const s = await stand(t);
  let unpacked!: () => void;
  const held = new Promise<void>((resolve) => { unpacked = resolve; });
  let publishing!: () => void;
  const reached = new Promise<void>((resolve) => { publishing = resolve; });
  const { machine, link } = room(s, { publish: async (staging, repo) => { publishing(); await held; await publish(staging, repo); } });
  const sender = new ProjectCopySender(link, MACHINE, s.copy, s.snapshot.file, { resendAfterMs: 300, tickMs: 5 });
  const sending = sender.run();
  const first = machine.receive(s.copy, context(new AbortController().signal));
  await reached;
  sender.stop();
  await sending;
  // Its own Stop ends a request that waits for that copy.
  const stopped = new AbortController();
  const waiting = machine.receive(s.copy, context(stopped.signal));
  stopped.abort(new Error("Stopped by its computer."));
  await assert.rejects(waiting, /Stopped by its computer/);
  const again = machine.receive(s.copy, context(new AbortController().signal));
  unpacked();
  assert.equal((await first).copied, true);
  assert.deepEqual([(await again).copied, (await again).inspection.state], [false, "clean"]);
  assert.deepEqual(files(s.repo), files(s.source));
});

test("cut off at 40% (its program restarted), the copy goes on from what the machine has, and nothing is published before", async (t) => {
  const s = await stand(t);
  const first = room(s, { silenceMs: 200 });
  const sender = new ProjectCopySender(first.link, MACHINE, s.copy, s.snapshot.file, {
    tickMs: 5, onAcked: (received) => { if (received >= s.copy.bytes * 0.4) sender.stop(); }
  });
  const sending = sender.run();
  await assert.rejects(first.machine.receive(s.copy, context(new AbortController().signal)), /stopped sending/);
  await sending;
  assert.equal(fs.existsSync(s.repo), false, "nothing published from a part");
  const spool = path.join(s.installRoot, "workspace", "mirrors", `.copy-${s.copy.slug}~${s.copy.copyId}.tar.part`);
  const kept = fs.statSync(spool).size;
  assert.ok(kept >= s.copy.bytes * 0.4 && kept < s.copy.bytes, `kept ${kept} of ${s.copy.bytes}`);

  s.delivered.length = 0;
  const second = room(s);
  const again = new ProjectCopySender(second.link, MACHINE, s.copy, s.snapshot.file, { tickMs: 5 });
  const resumed = again.run();
  const result = await second.machine.receive(s.copy, context(new AbortController().signal));
  again.stop();
  await resumed;
  assert.equal(result.copied, true);
  assert.ok(Math.min(...s.delivered) >= kept - s.copy.pieceBytes, "the second run starts where the machine was");
  assert.deepEqual(files(s.repo), files(s.source));
  assert.deepEqual(leftovers(s), []);
});

test("its computer restarted mid-copy: the same snapshot asked again goes on at once from what came; a newer one replaces an abandoned older one", async (t) => {
  const s = await stand(t);
  let clock = Date.now();
  const { machine, link } = room(s, { now: () => clock });
  // The app quit at 40%: its request is never ended, the machine still waits.
  const quit = new ProjectCopySender(link, MACHINE, s.copy, s.snapshot.file, {
    tickMs: 5, onAcked: (received) => { if (received >= s.copy.bytes * 0.4) quit.stop(); }
  });
  const quitting = quit.run();
  const first = machine.receive(s.copy, context(new AbortController().signal)).then(() => "published", (error: Error) => error.message);
  await quitting;
  const spool = path.join(s.installRoot, "workspace", "mirrors", `.copy-${s.copy.slug}~${s.copy.copyId}.tar.part`);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const kept = fs.statSync(spool).size;
  assert.ok(kept >= s.copy.bytes * 0.4 && kept < s.copy.bytes, `kept ${kept} of ${s.copy.bytes}`);

  // Relaunched, it asks for the same snapshot: no wait, no "being copied already".
  s.delivered.length = 0;
  const again = new ProjectCopySender(link, MACHINE, s.copy, s.snapshot.file, { tickMs: 5 });
  const resumed = again.run();
  const result = await machine.receive(s.copy, context(new AbortController().signal));
  again.stop();
  await resumed;
  assert.match(await first, /asked for this copy again/);
  assert.equal(result.copied, true);
  assert.ok(Math.min(...s.delivered) >= kept - s.copy.pieceBytes, "it goes on where the machine was");
  assert.deepEqual(files(s.repo), files(s.source));
  assert.deepEqual(leftovers(s), []);

  // An older snapshot of another project, abandoned, gives way to a newer one,
  // and what came of it goes; while its computer still sends, it does not.
  const older = { ...s.copy, slug: "other-0123456789", copyId: "0".repeat(32) };
  const stale = machine.receive(older, context(new AbortController().signal)).then(() => "published", (error: Error) => error.message);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const newer = { ...s.copy, slug: older.slug };
  await assert.rejects(machine.receive(newer, context(new AbortController().signal)), /being copied to the machine already/);
  clock += 31_000;
  const replacing = new ProjectCopySender(link, MACHINE, newer, s.snapshot.file, { tickMs: 5 });
  const sendingNewer = replacing.run();
  const replaced = await machine.receive(newer, context(new AbortController().signal));
  replacing.stop();
  await sendingNewer;
  assert.match(await stale, /newer snapshot/);
  assert.equal(replaced.copied, true);
  assert.deepEqual(leftovers(s), [], "the older snapshot's file went with it");
});

test("stopped by its computer, a copy leaves nothing: no project, no snapshot", async (t) => {
  const s = await stand(t);
  const { machine, link } = room(s);
  const stop = new AbortController();
  const sender = new ProjectCopySender(link, MACHINE, s.copy, s.snapshot.file, {
    tickMs: 5, onAcked: (received) => { if (received >= s.copy.bytes * 0.4) stop.abort(); }
  });
  const sending = sender.run();
  await assert.rejects(machine.receive(s.copy, context(stop.signal)));
  sender.stop();
  await sending;
  assert.equal(fs.existsSync(s.repo), false);
  assert.deepEqual(leftovers(s), []);
});

test("a machine without room for the project says so before anything is sent", async (t) => {
  const s = await stand(t);
  const { machine } = room(s, { freeBytes: async () => 100 * 1024 * 1024 });
  await assert.rejects(machine.receive(s.copy, context(new AbortController().signal)), /needs about .* free/);
  assert.equal(fs.existsSync(s.repo), false);
  assert.deepEqual(leftovers(s), []);
});

test("a copy the machine has, with uncommitted work, is left as it is", async (t) => {
  const s = await stand(t);
  fs.mkdirSync(s.repo, { recursive: true });
  fs.writeFileSync(path.join(s.repo, "UNCOMMITTED"), "the member's work\n");
  fs.mkdirSync(path.join(path.dirname(s.repo), "feature"));
  fs.writeFileSync(path.join(path.dirname(s.repo), "feature", "work.txt"), "a worktree beside it\n");
  const { machine } = room(s);
  const result = await machine.receive(s.copy, context(new AbortController().signal));
  assert.equal(result.copied, false);
  assert.equal(result.inspection.state, "dirty");
  assert.deepEqual(files(path.dirname(s.repo)), { "feature/work.txt": Buffer.from("a worktree beside it\n").toString("base64"), "repo/UNCOMMITTED": Buffer.from("the member's work\n").toString("base64") });
  assert.equal(fs.existsSync(path.join(s.installRoot, "workspace", "mirrors", `.copy-${s.copy.slug}~${s.copy.copyId}.tar.part`)), false);
});

test("a piece for a copy the machine is not receiving is refused, not written", async (t) => {
  const s = await stand(t);
  const acks: MachineCopyAckBody[] = [];
  const machine = new MachineProjectCopies({ installRoot: s.installRoot, inspect, publish, send: async (ack) => { acks.push(ack); } });
  machine.piece({ type: "machine.copy.piece", copyId: s.copy.copyId, offset: 0, sha256: "0".repeat(64), data: "" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(acks[0]?.refused !== undefined, true);
  assert.deepEqual(leftovers(s), []);
});
