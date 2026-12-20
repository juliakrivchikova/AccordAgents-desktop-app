import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readlink, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { DeviceEventBlobReference } from "../shared/deviceEventBlobs";
import { agentSetupBodies, isMachineAgentSetupPack, type MachineAgentSetupPack } from "../shared/machineAgentSetup";
import { blobReferenceOf } from "../main/services/hubClient";
import { MachineAgentSetupPublisher } from "../main/services/machineAgentSetup/publisher";
import { MachineOperationRunner } from "../main/services/machineOperations/runner";
import type { MachineMaintenanceProgressBody, MachineMaintenanceResultBody } from "../shared/machineMaintenance";
import { MachineAgentSetupApplier } from "./agentSetup";
import { machineMaintenanceHandler } from "./maintenance";
import { SHARE_EVERYTHING, agentSetupVariant } from "../shared/machineSharing";

/** The computer with an agent setup, a server that keeps bodies, and a
 *  machine that takes the setup from the server. */
async function stand(t: test.TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "agent-setup-via-server-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "computer");
  await mkdir(path.join(home, ".claude", "skills", "big"), { recursive: true });
  await mkdir(path.join(home, ".claude", "skills", "small"), { recursive: true });
  await writeFile(path.join(home, ".claude", "CLAUDE.md"), "Be brief.\n");
  await writeFile(path.join(home, ".claude", "skills", "big", "SKILL.md"), "# Big\n");
  await writeFile(path.join(home, ".claude", "skills", "big", "data.bin"), Buffer.alloc(20 * 1024 * 1024, 7));
  await writeFile(path.join(home, ".claude", "skills", "small", "SKILL.md"), "# Small\n");
  const server = new Map<string, Buffer>();
  const uploads: string[] = [];
  const downloads: string[] = [];
  /** While set, the machine's downloads wait for it. */
  const control: { hold?: Promise<void> } = {};
  const publisher = new MachineAgentSetupPublisher({
    cachePath: path.join(root, "computer-data", "machine-agent-setup.json"),
    tempDir: path.join(root, "tmp"),
    homeDir: home,
    sourceEnvironment: async () => ({}),
    upload: async (bytes) => {
      const reference = blobReferenceOf(bytes);
      server.set(reference.blobHash, bytes);
      uploads.push(reference.blobHash);
      return reference;
    }
  });
  const profileHome = path.join(root, "machine", "profile");
  const applier = new MachineAgentSetupApplier({
    setupRoot: path.join(root, "machine", "program", "agent-setup"),
    profileHome,
    download: async (reference: DeviceEventBlobReference) => {
      if (control.hold) await control.hold;
      downloads.push(reference.blobHash);
      const bytes = server.get(reference.blobHash);
      if (!bytes) throw new Error("The hub could not give a fragment (404).");
      return bytes;
    },
    log: () => undefined
  });
  /** The settings arrive and the computer asks for the bundle they name. */
  const deliver = async (pack: MachineAgentSetupPack) => {
    // What the server keeps for the machine is what the document names.
    assert.ok(isMachineAgentSetupPack(JSON.parse(JSON.stringify(pack))));
    applier.want(pack);
    const messages: string[] = [];
    await applier.waitFor(pack.fingerprint, new AbortController().signal, (message) => messages.push(message));
    return messages;
  };
  return { root, home, server, uploads, downloads, publisher, applier, profileHome, deliver, control };
}

test("the agent setup reaches a machine through the server, and a change sends only what changed", async (t) => {
  const s = await stand(t);
  const said: string[] = [];
  const first = await s.publisher.refresh({ progress: (message) => said.push(message) });
  assert.equal(first.changed, true);
  // Each step once, counted by what is up: not one for every few kilobytes packed.
  assert.ok(said.length > 1 && said.length <= 102, `${said.length} steps`);
  assert.equal(new Set(said).size, said.length);
  // A unit per skill and per file a CLI reads, one more for the rest; the big
  // skill in two pieces.
  assert.equal(first.pack.units.find((unit) => unit.roots.includes("claude/skills/big"))?.pieces.length, 2);
  assert.equal(new Set(s.uploads).size, agentSetupBodies(first.pack).length);
  // What the server keeps cannot be read without the document's keys.
  for (const bytes of s.server.values()) assert.equal(bytes.includes(Buffer.from("Be brief.")), false);

  await s.deliver(first.pack);
  const skill = path.join(s.profileHome, ".claude", "skills", "big");
  assert.match(await readlink(skill), /agent-setup\/bundles\/[0-9a-f]{64}\/claude\/skills\/big$/);
  assert.equal((await stat(path.join(skill, "data.bin"))).size, 20 * 1024 * 1024);
  assert.equal(await readFile(path.join(s.profileHome, ".claude", "CLAUDE.md"), "utf8"), "Be brief.\n");

  // The same bundle cut anew (a newer computer cuts differently): the machine
  // fetches nothing and records the new units, so a later change does not
  // fetch the big skill again.
  const unitsFile = path.join(s.root, "machine", "program", "agent-setup", "bundles", first.pack.fingerprint, "units.json");
  const recut = { ...first.pack, units: first.pack.units.map((unit, index) => index === 0 ? { ...unit, hash: "f".repeat(64) } : unit) };
  s.downloads.length = 0;
  await s.deliver(recut);
  for (let tries = 0; tries < 50 && !(await readFile(unitsFile, "utf8")).includes("f".repeat(64)); tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok((await readFile(unitsFile, "utf8")).includes("f".repeat(64)));
  assert.deepEqual(s.downloads, []);
  s.applier.want(first.pack);
  for (let tries = 0; tries < 50 && (await readFile(unitsFile, "utf8")).includes("f".repeat(64)); tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));

  // Nothing changed: nothing goes up.
  s.uploads.length = 0;
  assert.equal((await s.publisher.refresh()).changed, false);
  assert.deepEqual(s.uploads, []);

  // Rewritten as it was (Claude Code does so to the skills it syncs, every few
  // minutes): nothing is built again or goes up.
  const touched = path.join(s.home, ".claude", "skills", "small", "SKILL.md");
  await writeFile(touched, "# Small\n");
  await utimes(touched, new Date(), new Date(Date.now() + 60_000));
  assert.equal((await s.publisher.refresh()).changed, false);
  assert.deepEqual(s.uploads, []);

  // CLAUDE.md changes: its unit and the rest go up; the big skill neither
  // goes up again nor is fetched again by the machine.
  await writeFile(path.join(s.home, ".claude", "CLAUDE.md"), "Be very brief.\n");
  const second = await s.publisher.refresh();
  assert.equal(second.changed, true);
  const bigPieces = new Set(second.pack.units.find((unit) => unit.roots.includes("claude/skills/big"))!.pieces.map((piece) => piece.blobHash));
  assert.equal(s.uploads.some((hash) => bigPieces.has(hash)), false);
  assert.equal(s.uploads.length, 2);
  s.downloads.length = 0;
  await s.deliver(second.pack);
  assert.equal(s.downloads.some((hash) => bigPieces.has(hash)), false);
  assert.equal(await readFile(path.join(s.profileHome, ".claude", "CLAUDE.md"), "utf8"), "Be very brief.\n");
  assert.equal((await stat(path.join(s.profileHome, ".claude", "skills", "big", "data.bin"))).size, 20 * 1024 * 1024);

  // The server lost the big skill (swept): it goes up again on the next refresh.
  for (const hash of bigPieces) s.server.delete(hash);
  await s.publisher.forget([...bigPieces]);
  // Until it went up again, settings name the pack as it was, whole: never
  // one without the skill under the same fingerprint.
  assert.deepEqual(await s.publisher.current(), second.pack);
  s.uploads.length = 0;
  const third = await s.publisher.refresh();
  assert.equal(third.pack.fingerprint, second.pack.fingerprint);
  const again = third.pack.units.find((unit) => unit.roots.includes("claude/skills/big"))!;
  assert.equal(again.pieces.length, 2);
  assert.ok(again.pieces.every((piece) => s.server.has(piece.blobHash)));
});

test("a piece that does not open with its unit's key fails the setup with a reason, and the next settings try again", async (t) => {
  const s = await stand(t);
  const { pack } = await s.publisher.refresh();
  const swapped: MachineAgentSetupPack = { ...pack, units: pack.units.map((unit, index) => index === 0 ? { ...unit, key: pack.units[1]!.key } : unit) };
  await assert.rejects(s.deliver(swapped), /does not open with its key/);
  // Nothing was switched on.
  await assert.rejects(stat(path.join(s.profileHome, ".claude", "CLAUDE.md")));
  await s.deliver(pack);
  assert.equal(await readFile(path.join(s.profileHome, ".claude", "CLAUDE.md"), "utf8"), "Be brief.\n");
});

test("the operation waits for the settings that name its bundle", async (t) => {
  const s = await stand(t);
  const { pack } = await s.publisher.refresh();
  const waiting = s.applier.waitFor(pack.fingerprint, new AbortController().signal, () => undefined);
  setTimeout(() => s.applier.want(pack), 50);
  assert.deepEqual(await waiting, { fingerprint: pack.fingerprint });
  const cancel = new AbortController();
  const other = s.applier.waitFor("0".repeat(64), cancel.signal, () => undefined);
  cancel.abort(new Error("Cancelled."));
  await assert.rejects(other, /Cancelled/);
});

test("a second request for the agent setup, made while the first still waits for it, sees how far it got", async (t) => {
  // The computer that asked first went away (restarted) while the machine was
  // getting a large setup; the next one asked again and saw no progress, as
  // the request queued behind the first (QA on AWS, 2026-12-18).
  const s = await stand(t);
  const { pack } = await s.publisher.refresh();
  let release!: () => void;
  s.control.hold = new Promise<void>((resolve) => { release = resolve; });
  const sent: Array<MachineMaintenanceProgressBody | MachineMaintenanceResultBody> = [];
  const runner = new MachineOperationRunner({
    journalPath: path.join(s.root, "machine", "journal.json"),
    instanceId: () => "run-1",
    handle: machineMaintenanceHandler({ installRoot: path.join(s.root, "machine", "program"), userDataDir: path.join(s.root, "machine", "data") }, () => ({}), s.applier),
    send: async (body) => { sent.push(body); }
  });
  const ask = (requestId: string) => runner.request({ type: "machine.maintenance.request", requestId, instanceId: "run-1",
    expiresAt: new Date(Date.now() + 60_000).toISOString(), operation: { op: "agents.setup", fingerprint: pack.fingerprint } });
  ask("first");
  s.applier.want(pack);
  ask("second");
  await new Promise((resolve) => setTimeout(resolve, 50));
  release();
  while (sent.filter((body) => body.type === "machine.maintenance.result").length < 2) await new Promise((resolve) => setTimeout(resolve, 20));
  const messages = (requestId: string) => sent.flatMap((body) => body.type === "machine.maintenance.progress" && body.requestId === requestId && body.message ? [body.message] : []);
  assert.ok(messages("second").some((message) => /from your server… \d+%/.test(message)), JSON.stringify(messages("second")));
  assert.deepEqual(sent.filter((body): body is MachineMaintenanceResultBody => body.type === "machine.maintenance.result").map((body) => body.ok), [true, true]);
});

test("a refresh cut short does not send again what it had sent, and a failed piece is sent again", async (t) => {
  const s = await stand(t);
  let calls = 0;
  const original = s.server.set.bind(s.server);
  // The connection drops once in the middle, then the computer closes.
  s.server.set = (hash, bytes) => {
    calls += 1;
    if (calls === 2) throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
    if (calls === 4) throw Object.assign(new Error("The hub refused (403)."), { status: 403 });
    return original(hash, bytes);
  };
  await assert.rejects(s.publisher.refresh(), /refused/);
  // The piece the dropped connection cut was sent again.
  const first = new Set(s.uploads);
  assert.equal(first.size, 2);
  s.server.set = original;
  s.uploads.length = 0;
  const { pack } = await s.publisher.refresh();
  const kept = agentSetupBodies(pack).filter((hash) => first.has(hash));
  // A whole unit sent before the failure is not sent again; the unit cut
  // in the middle is.
  assert.ok(kept.length >= 1, "a unit sent before the failure is reused");
  assert.equal(s.uploads.some((hash) => first.has(hash)), false);
  assert.equal(s.uploads.length + kept.length, agentSetupBodies(pack).length);
  await s.deliver(pack);
  assert.equal(await readFile(path.join(s.profileHome, ".claude", "CLAUDE.md"), "utf8"), "Be brief.\n");
});

test("what a refresh the computer closed during left in its temp folder goes with the next refresh", async (t) => {
  const s = await stand(t);
  const left = path.join(s.root, "tmp", "accordagents-agent-setup-unit-left", "unit.tar");
  await mkdir(path.dirname(left), { recursive: true });
  await writeFile(left, "half an archive");
  await s.publisher.refresh();
  await assert.rejects(stat(left), /ENOENT/);
});

test("a change inside a large skill sends only the folder it is in", async (t) => {
  const s = await stand(t);
  const huge = path.join(s.home, ".claude", "skills", "huge");
  await mkdir(path.join(huge, "node_modules", "dep"), { recursive: true });
  await mkdir(path.join(huge, "docs"), { recursive: true });
  await writeFile(path.join(huge, "SKILL.md"), "# Huge\n");
  await writeFile(path.join(huge, "docs", "guide.md"), "guide\n");
  await writeFile(path.join(huge, "node_modules", "dep", "index.bin"), Buffer.alloc(66 * 1024 * 1024, 3));
  const first = await s.publisher.refresh();
  await s.deliver(first.pack);
  const depPieces = new Set(first.pack.units.filter((unit) => unit.roots.some((root) => root.startsWith("claude/skills/huge/node_modules")))
    .flatMap((unit) => unit.pieces.map((piece) => piece.blobHash)));
  assert.ok(depPieces.size >= 5, "the dependency went as its own unit");
  await writeFile(path.join(huge, "SKILL.md"), "# Huge, changed\n");
  s.uploads.length = 0;
  s.downloads.length = 0;
  const second = await s.publisher.refresh();
  assert.equal(s.uploads.some((hash) => depPieces.has(hash)), false);
  assert.ok(s.uploads.length <= 3);
  await s.deliver(second.pack);
  assert.equal(s.downloads.some((hash) => depPieces.has(hash)), false);
  assert.equal(await readFile(path.join(s.profileHome, ".claude", "skills", "huge", "SKILL.md"), "utf8"), "# Huge, changed\n");
  assert.equal((await stat(path.join(s.profileHome, ".claude", "skills", "huge", "node_modules", "dep", "index.bin"))).size, 66 * 1024 * 1024);
  assert.equal(await readFile(path.join(s.profileHome, ".claude", "skills", "huge", "docs", "guide.md"), "utf8"), "guide\n");
});

test("a machine whose owner left items out gets a bundle without them, and turning one off removes it there", async (t) => {
  const s = await stand(t);
  const variant = agentSetupVariant({ ...SHARE_EVERYTHING, claudeMd: false, skills: false });
  const first = await s.publisher.refresh({ variants: [variant] });
  const without = first.packs[variant]!;
  assert.notEqual(without.fingerprint, first.pack.fingerprint);
  // Built from the same bundle: nothing of the full one goes up twice, and
  // the variant names none of the skills.
  assert.equal(new Set(s.uploads).size, s.uploads.length);
  assert.equal(without.units.some((unit) => unit.roots.some((root) => root.startsWith("claude/skills/") || root === "claude/CLAUDE.md")), false);
  for (const unit of without.units) {
    const shared = first.pack.units.find((other) => other.hash === unit.hash);
    if (shared) assert.deepEqual(unit.pieces, shared.pieces, "a unit both have is put up once");
  }

  // The machine had everything; its owner turns skills and CLAUDE.md off.
  await s.deliver(first.pack);
  assert.equal(await readFile(path.join(s.profileHome, ".claude", "CLAUDE.md"), "utf8"), "Be brief.\n");
  await s.deliver(without);
  await assert.rejects(readlink(path.join(s.profileHome, ".claude", "skills", "big")), { code: "ENOENT" });
  await assert.rejects(readFile(path.join(s.profileHome, ".claude", "CLAUDE.md"), "utf8"), { code: "ENOENT" });

  // Asked again with nothing changed: nothing is built or goes up.
  s.uploads.length = 0;
  const again = await s.publisher.refresh({ variants: [variant] });
  assert.equal(again.packs[variant]?.fingerprint, without.fingerprint);
  assert.deepEqual(s.uploads, []);
  assert.equal((await s.publisher.current(variant))?.fingerprint, without.fingerprint);
});

test("one caller's Stop does not end a refresh another caller waits for", async (t) => {
  const s = await stand(t);
  const stopped = new AbortController();
  const first = s.publisher.refresh({ signal: stopped.signal });
  const second = s.publisher.refresh();
  stopped.abort();
  await assert.rejects(first, { name: "AbortError" });
  const { pack } = await second;
  assert.ok(pack.units.every((unit) => unit.pieces.every((piece) => s.server.has(piece.blobHash))));
  assert.equal((await s.publisher.current())?.fingerprint, pack.fingerprint);
});
