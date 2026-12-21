import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { machineRuntimeArchive } from "../main/services/machineRuntimeArchive";
import { readMachineBundle, releaseName } from "../main/services/machineInstaller/machineBundle";
import { bundleFixture } from "../main/services/machineInstaller/test/installerFixtures";
import type { MachineRuntimeOffer } from "../shared/machineJoin";
import { MACHINE_PROGRAM_CONFIRM_AFTER_MS } from "../shared/machineProgram";
import { MachineProgramUpdater } from "./programUpdate";

// The program's side of its updates (agreement «единый механизм…», 2.6): what
// it downloads and stages, what it never installs, and what waits for its
// confirmation. The switch and the swap back are the watchdog's
// (machineWatchdog.test.ts).

const T0 = Date.UTC(2026, 11, 19, 3, 0, 0);

interface Stand {
  install: string;
  program: string;
  releases: string;
  running: string;
  clock: { now: number };
  downloads: number;
  gate?: (blobHash: string) => Promise<void>;
  logged: Array<{ event: string; payload: Record<string, unknown> }>;
  updater(options?: { server?: string; free?: number; bytes?: (bytes: Buffer) => Buffer }): MachineProgramUpdater;
}

async function release(version: string): Promise<{ dir: string; offer: MachineRuntimeOffer; bytes: Buffer }> {
  const dir = bundleFixture(version);
  const { offer, bytes } = await machineRuntimeArchive({ dir, source: "checkout" });
  return { dir, offer, bytes };
}

async function stand(t: { after(fn: () => void): void }, offers: Array<{ offer: MachineRuntimeOffer; bytes: Buffer }>): Promise<Stand> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "program-update-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const install = path.join(root, "app");
  const releases = path.join(install, "releases");
  fs.mkdirSync(releases, { recursive: true });
  const runningSource = bundleFixture("1.0.0");
  const running = releaseName(readMachineBundle(runningSource));
  fs.cpSync(runningSource, path.join(releases, running), { recursive: true });
  fs.mkdirSync(path.join(releases, running, "node_modules"));
  fs.rmSync(runningSource, { recursive: true, force: true });
  fs.symlinkSync(path.join(releases, running), path.join(install, "current"));
  const s: Stand = {
    install, program: path.join(install, "program"), releases, running, clock: { now: T0 }, downloads: 0, logged: [],
    updater(options = {}) {
      return new MachineProgramUpdater({
        installRoot: install,
        appDir: path.join(install, "current"),
        download: async (reference) => {
          s.downloads += 1;
          await s.gate?.(reference.blobHash);
          const found = offers.find((entry) => entry.offer.archive.blobHash === reference.blobHash);
          if (!found) throw new Error("not on the server");
          return options.bytes ? options.bytes(found.bytes) : found.bytes;
        },
        serverVersion: async () => options.server,
        log: (event, payload) => s.logged.push({ event, payload }),
        onChanged: () => undefined,
        installPackages: async (dir) => { fs.mkdirSync(path.join(dir, "node_modules"), { recursive: true }); },
        freeBytes: async () => options.free ?? 50 * 1024 ** 3,
        watchdogInstalled: () => true,
        now: () => s.clock.now
      });
    }
  };
  return s;
}

async function reaches(updater: MachineProgramUpdater, state: string): Promise<void> {
  for (let i = 0; i < 500 && updater.report().pending?.state !== state; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(updater.report().pending?.state, state);
}

async function settled(updater: MachineProgramUpdater): Promise<void> {
  for (let i = 0; i < 500; i++) {
    const state = updater.report().pending?.state;
    if (state === "ready" || state === "waiting" || (!state && i > 5)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("the staging did not settle");
}

test("the release its owner names is downloaded, checked, staged beside the one that runs, and asked for", async (t) => {
  const c = await release("1.1.0");
  const s = await stand(t, [c]);
  const updater = s.updater({ server: "1.1.0" });
  await updater.start();
  updater.want(c.offer);
  await settled(updater);
  const name = releaseName(c.offer);
  assert.deepEqual(updater.report().pending, { version: "1.1.0", digest: c.offer.digest, state: "ready" });
  assert.equal(readMachineBundle(path.join(s.releases, name)).digest, c.offer.digest);
  assert.ok(fs.existsSync(path.join(s.releases, name, "node_modules")));
  assert.ok(fs.existsSync(path.join(s.program, "archives", `${c.offer.archive.blobHash.slice(7)}.tar.gz`)), "kept to install it again without the server");
  assert.match(fs.readFileSync(path.join(s.program, "sums", `${name}.sha256`), "utf8"), /^[0-9a-f]{64} {2}accordagents-machine\.cjs$/m);
  assert.equal(updater.readyToSwitch()?.release, name);

  await updater.requestSwitch();
  const request = JSON.parse(fs.readFileSync(path.join(s.program, "update.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(
    { release: request.release, version: request.version, digest: request.digest, blobHash: request.blobHash },
    { release: name, version: "1.1.0", digest: c.offer.digest, blobHash: c.offer.archive.blobHash }
  );

  const again = s.updater({ server: "1.1.0" });
  await again.start();
  again.want(c.offer);
  await settled(again);
  assert.equal(s.downloads, 1, "a release already staged is not downloaded again");
  updater.stop();
  again.stop();
});

test("a download that is not what its owner named is not installed", async (t) => {
  const c = await release("1.1.0");
  const s = await stand(t, [c]);
  const updater = s.updater({ server: "1.1.0", bytes: (bytes) => Buffer.concat([bytes, Buffer.from("x")]) });
  await updater.start();
  updater.want(c.offer);
  await settled(updater);
  assert.equal(updater.report().pending?.state, "waiting");
  assert.match(String(updater.report().pending?.reason), /does not match what its owner named/);
  assert.ok(!fs.existsSync(path.join(s.releases, releaseName(c.offer))));
  assert.equal(updater.readyToSwitch(), undefined);
  updater.stop();
});

test("never newer than its server, never older than itself, never without room", async (t) => {
  const c = await release("1.1.0");
  const old = await release("0.9.0");
  const s = await stand(t, [c, old]);
  for (const [options, reason, waitsFor] of [
    [{ server: "1.0.5" }, "Its server runs 1.0.5; it is updated first.", "server"],
    [{ server: undefined }, "Its server cannot be asked which program it runs.", "server"],
    [{ server: "1.1.0", free: 512 * 1024 ** 2 }, "There is not enough free disk space to install it.", "space"]
  ] as const) {
    const updater = s.updater(options);
    await updater.start();
    updater.want(c.offer);
    await settled(updater);
    assert.deepEqual(updater.report().pending, { version: "1.1.0", digest: c.offer.digest, state: "waiting", reason, waitsFor });
    updater.stop();
  }
  const updater = s.updater({ server: "1.1.0" });
  await updater.start();
  updater.want(old.offer);
  await settled(updater);
  assert.equal(updater.report().pending, undefined, "an older program is never installed");
  assert.equal(s.downloads, 0);
  updater.stop();
});

test("a release swapped back is not installed again by itself; Try again installs it", async (t) => {
  const c = await release("1.1.0");
  const s = await stand(t, [c]);
  fs.mkdirSync(s.program, { recursive: true });
  fs.writeFileSync(path.join(s.program, "rolled-back.json"), JSON.stringify({
    release: releaseName(c.offer), version: "1.1.0", digest: c.offer.digest, startedAt: 1, at: T0 / 1000, reason: "It did not start: it failed 3 times.", log: "boom"
  }));
  const updater = s.updater({ server: "1.1.0" });
  await updater.start();
  updater.want(c.offer);
  await settled(updater);
  assert.equal(updater.report().pending?.state, "waiting");
  assert.equal(updater.report().rolledBack?.reason, "It did not start: it failed 3 times.");
  assert.equal(updater.report().rolledBack?.log, "boom");
  assert.equal(s.downloads, 0);

  await updater.retry();
  await reaches(updater, "ready");
  assert.equal(updater.report().rolledBack, undefined);
  assert.ok(!fs.existsSync(path.join(s.program, "rolled-back.json")));
  updater.stop();
});

test("a release on trial runs nothing that waits for it until it is in on its server, two minutes, with the code it was meant to run", async (t) => {
  const c = await release("1.1.0");
  const s = await stand(t, [c]);
  const archiveOf = await machineRuntimeArchive({ dir: path.join(s.releases, s.running), source: "checkout" });
  fs.mkdirSync(path.join(s.program, "archives"), { recursive: true });
  fs.writeFileSync(path.join(s.program, "archives", `${archiveOf.offer.archive.blobHash.slice(7)}.tar.gz`), archiveOf.bytes);
  fs.writeFileSync(path.join(s.program, "trial.json"), JSON.stringify({
    release: s.running, version: "1.0.0", digest: archiveOf.offer.digest, blobHash: archiveOf.offer.archive.blobHash,
    previousRelease: "0.9.0-previous000", startedAt: Math.floor(T0 / 1000) - 30, starts: 1
  }));
  for (const name of ["0.9.0-previous000", "0.8.0-older0000000"]) fs.mkdirSync(path.join(s.releases, name));

  const updater = s.updater({ server: "1.1.0" });
  await updater.start();
  assert.equal(updater.inTrial(), true);
  let confirmed = 0;
  updater.whenConfirmed(() => { confirmed += 1; });
  // Its documents' plugins, git identity and agent setup: only the newest, once confirmed.
  const applied: string[] = [];
  updater.whenConfirmedLatest("document", () => applied.push("older"));
  updater.whenConfirmedLatest("document", () => applied.push("newest"));
  updater.want(c.offer);
  await settled(updater);
  assert.deepEqual(updater.report().pending, { version: "1.1.0", digest: c.offer.digest, state: "waiting", reason: "The release that runs is still on trial." });

  let identify!: () => void;
  const confirming = updater.confirmWhenReady(new Promise<void>((resolve) => { identify = resolve; }));
  s.clock.now = T0 + MACHINE_PROGRAM_CONFIRM_AFTER_MS;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(confirmed, 0, "not before its server recognised it");
  assert.ok(fs.existsSync(path.join(s.program, "trial.json")));
  assert.equal(applied.length, 0, "nothing of it before it is confirmed");
  identify();
  // A document that arrives as the trial ends, while the rest of the
  // confirmation is still being written, is applied after the one held.
  while (updater.inTrial()) await new Promise((resolve) => setImmediate(resolve));
  updater.whenConfirmedLatest("document", () => applied.push("after"));
  await confirming;
  assert.equal(confirmed, 1);
  assert.deepEqual(applied, ["newest", "after"]);
  assert.equal(updater.inTrial(), false);
  assert.ok(!fs.existsSync(path.join(s.program, "trial.json")));
  const state = JSON.parse(fs.readFileSync(path.join(s.install, "install-state.json"), "utf8")) as Record<string, unknown>;
  assert.equal(state.release, s.running);
  assert.equal(state.digest, archiveOf.offer.digest);
  assert.equal(state.confirmedAt, new Date(T0 + MACHINE_PROGRAM_CONFIRM_AFTER_MS).toISOString());
  assert.deepEqual(state.archive, archiveOf.offer.archive, "the watchdog can reinstall it from its archive");
  const kept = fs.readdirSync(s.releases).filter((name) => !name.startsWith(".") && name !== releaseName(c.offer));
  assert.deepEqual(kept.sort(), ["0.9.0-previous000", s.running].sort(), "the one before stays for a swap back; older ones go");
  await reaches(updater, "ready");
  updater.stop();
});

test("a release on trial that runs other code than its trial names is never confirmed", async (t) => {
  const s = await stand(t, []);
  fs.mkdirSync(s.program, { recursive: true });
  fs.writeFileSync(path.join(s.program, "trial.json"), JSON.stringify({
    release: s.running, version: "1.0.0", digest: "sha256-of-something-else", previousRelease: "0.9.0-previous000", startedAt: Math.floor(T0 / 1000), starts: 1
  }));
  const updater = s.updater({ server: "1.0.0" });
  await updater.start();
  let confirmed = 0;
  updater.whenConfirmed(() => { confirmed += 1; });
  assert.equal(updater.trialHoldsMachine(), true, "it keeps the machine on while it has time to confirm");
  s.clock.now = T0 + MACHINE_PROGRAM_CONFIRM_AFTER_MS;
  await updater.confirmWhenReady(Promise.resolve());
  s.clock.now = T0 + 10 * 60_000;
  assert.equal(updater.trialHoldsMachine(), false, "and no longer once that time is over");
  assert.equal(confirmed, 0);
  assert.ok(fs.existsSync(path.join(s.program, "trial.json")), "the watchdog swaps it back");
  assert.ok(s.logged.some((entry) => entry.event === "machine.program.trial-mismatch"));
  updater.stop();
});

test("a newer release named while another is being downloaded is staged right after it", async (t) => {
  const b = await release("1.1.0");
  const c = await release("1.2.0");
  const s = await stand(t, [b, c]);
  let letGo!: () => void;
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  s.gate = (hash) => (hash === b.offer.archive.blobHash ? held : Promise.resolve());
  const updater = s.updater({ server: "1.2.0" });
  await updater.start();
  updater.want(b.offer);
  await reaches(updater, "downloading");
  updater.want(c.offer);
  letGo();
  for (let i = 0; i < 500 && updater.readyToSwitch()?.digest !== c.offer.digest; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(updater.readyToSwitch()?.release, releaseName(c.offer));
  assert.deepEqual(updater.report().pending, { version: "1.2.0", digest: c.offer.digest, state: "ready" });
  updater.stop();
});

test("a release that runs without an archive of its own (installed over SSH by the one-time move) gets it once its owner names that release", async (t) => {
  const same = await release("1.0.0");
  const s = await stand(t, [same]);
  assert.equal(releaseName(same.offer), s.running, "the fixture builds the release that runs");
  const installedOverSsh = { version: "1.0.0", digest: same.offer.digest, release: s.running, installedAt: "2026-12-19T03:00:00.000Z" };
  fs.writeFileSync(path.join(s.install, "install-state.json"), JSON.stringify(installedOverSsh));
  const updater = s.updater({ server: "1.0.0" });
  await updater.start();
  updater.want(same.offer);
  for (let i = 0; i < 200 && !s.logged.some((entry) => entry.event === "machine.program.archive-kept"); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  const state = JSON.parse(fs.readFileSync(path.join(s.install, "install-state.json"), "utf8")) as Record<string, unknown> & { archive?: { blobHash?: string } };
  assert.equal(state.archive?.blobHash, same.offer.archive.blobHash, "the watchdog finds the archive by the confirmed release's state");
  assert.equal(state.release, s.running);
  assert.ok(fs.existsSync(path.join(s.program, "archives", `${same.offer.archive.blobHash.slice(7)}.tar.gz`)));
  assert.equal(updater.report().pending, undefined, "nothing to install");
  updater.want(same.offer);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(s.downloads, 1, "kept once");
  updater.stop();

  // A state that names another release is not the one that runs: nothing is fetched for it.
  fs.writeFileSync(path.join(s.install, "install-state.json"), JSON.stringify({ ...installedOverSsh, digest: "other" }));
  const other = s.updater({ server: "1.0.0" });
  await other.start();
  other.want(same.offer);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(s.downloads, 1);
  other.stop();
});
