import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import type { ScriptMoveOutResult } from "../../shared/machineLink";
import type { ScriptHub } from "./scriptHub";
import { ScriptMoves, type MovingMember, type ScriptMovesOptions } from "./scriptMoves";
import { packScript, unpackScript } from "./scripts/moves/movePackage";
import { approvedScript, finishedRuns, waitFor } from "./scripts/test/scriptHarness";
import { twoComputers } from "./scripts/test/twoComputers";

type Line = Parameters<ScriptMovesOptions["tell"]>[1];

/** The two computers and what the desktop leads a move with. `restart` opens
 *  the app again: only what was written down is known. */
async function movingStand(t: test.TestContext, platform?: NodeJS.Platform) {
  const computers = await twoComputers(t, platform);
  const world = { member: { home: "box", createsWithoutCard: false } as MovingMember | undefined, machines: ["box"], lines: [] as Line[], stored: undefined as string | undefined };
  const open: ScriptMoves[] = [];
  const restart = (hub: Pick<ScriptHub, "canMove" | "move" | "read"> = computers.hub): ScriptMoves => {
    for (const earlier of open) earlier.stop();
    const moves = new ScriptMoves({
      hub,
      read: async () => world.stored ? JSON.parse(world.stored) : undefined,
      write: async (stored) => { world.stored = JSON.stringify(stored); },
      member: async () => world.member,
      hostExists: async (hostId) => hostId === "desktop" || world.machines.includes(hostId),
      hostPhrase: (hostId) => computers.hub.hostPhrase(hostId),
      platform,
      tell: async (_conversationId, line) => { if (!world.lines.some((item) => item.id === line.id)) world.lines.push(line); },
      onChanged: () => undefined,
      log: () => undefined
    });
    open.push(moves);
    return moves;
  };
  t.after(() => { for (const moves of open) moves.stop(); });
  const ids = async () => ({
    desktop: (await computers.desktop.service.list()).map((item) => item.id),
    machine: (await computers.machine.service.list()).map((item) => item.id)
  });
  return { ...computers, world, restart, ids };
}

const nothingLeft = (stored: string | undefined) => {
  const { members, scripts } = JSON.parse(stored!) as { members: unknown[]; scripts: unknown[] };
  assert.deepEqual({ members, scripts }, { members: [], scripts: [] });
};

test("a member's task goes with it whole: code, key, saved files, history and limit, and only the new computer runs it", async (t) => {
  const { desktop, machine, hub, ids, restart, world } = await movingStand(t);
  const { scriptId } = await approvedScript(desktop, { maxWakeupsPerHour: 2 });
  const other = await approvedScript(desktop, { name: "Another member's" });
  await desktop.store.writeRecord({ ...(await desktop.store.readRecord(other.scriptId))!, createdByParticipantId: "p-drew" });
  await desktop.service.runNow(scriptId);
  await finishedRuns(desktop, scriptId);
  await mkdir(path.join(desktop.store.stateDir(scriptId), "seen"), { recursive: true });
  await writeFile(path.join(desktop.store.stateDir(scriptId), "seen", "last.bin"), Buffer.from([0, 255, 7]));

  const moves = restart();
  hub.setMoves(moves);
  await moves.memberMoved("chat-1", "p-taylor", "desktop");
  assert.deepEqual(await ids(), { desktop: [other.scriptId], machine: [scriptId] }, "another member's task stays");
  nothingLeft(world.stored);
  assert.equal((await desktop.secrets.savedNames(scriptId)).length, 0, "its key is not left behind");
  assert.equal(existsSync(desktop.store.stateDir(scriptId)), false);

  const there = await machine.service.summary(scriptId);
  assert.deepEqual([there.enabled, there.moving, there.hostId, there.permissions.maxWakeupsPerHour, there.savedSecretNames], [true, undefined, "machine:box-origin", 2, ["ALERT_KEY"]]);
  assert.deepEqual([...await readFile(path.join(machine.store.stateDir(scriptId), "seen", "last.bin"))], [0, 255, 7]);
  assert.equal((await machine.service.runs(scriptId)).length, 1, "its history is there");
  await machine.service.runNow(scriptId);
  const runs = await finishedRuns(machine, scriptId, 2);
  assert.match(runs[0]!.outputTail ?? "", /key length 16/);
  assert.equal(machine.posted.length, 1);
  assert.equal(desktop.posted.length, 1, "nothing more from the computer it left");
  assert.equal(world.lines.length, 1);
  assert.equal(world.lines[0]!.text, 'Moved the scheduled task "Alert watcher" to the machine Box.');
  assert.deepEqual([world.lines[0]!.scriptId, world.lines[0]!.participantIds], [scriptId, ["p-taylor"]]);
});

test("a step that fails, or whose answer is lost, and a restart after it: the task ends on one computer, running, told once", async (t) => {
  for (const op of ["moveIn", "moveStart"] as const) {
    for (const when of ["before", "after"] as const) {
      const { desktop, machine, ids, link, restart, world } = await movingStand(t);
      const { scriptId } = await approvedScript(desktop);
      let broken = 0;
      link.breaks = (operation) => operation.op === op && broken++ === 0 ? when : undefined;
      await restart().memberMoved("chat-1", "p-taylor", "desktop");
      assert.equal(broken > 0, true);
      await restart().check();
      await restart().check();
      assert.deepEqual(await ids(), { desktop: [], machine: [scriptId] }, `${op} broken ${when}`);
      assert.equal((await machine.service.summary(scriptId)).moving, undefined);
      assert.equal(world.lines.length, 1, `${op} broken ${when}: one line`);
      nothingLeft(world.stored);
    }
  }
});

test("from a machine back to the computer: a lost answer to any step leaves the task on one of them only", async (t) => {
  for (const op of ["moveOut", "moveDone"] as const) {
    for (const when of ["before", "after"] as const) {
      const { desktop, machine, ids, link, restart, world } = await movingStand(t);
      world.member = { home: "desktop", createsWithoutCard: true };
      const { scriptId } = await approvedScript(machine);
      let broken = 0;
      link.breaks = (operation) => operation.op === op && broken++ === 0 ? when : undefined;
      await restart().memberMoved("chat-1", "p-taylor", "box");
      await restart().check();
      await restart().check();
      assert.deepEqual(await ids(), { desktop: [scriptId], machine: [] }, `${op} broken ${when}`);
      assert.equal((await desktop.service.summary(scriptId)).enabled, true);
      nothingLeft(world.stored);
    }
  }
});

test("while the new machine is away the task goes on where it was, says where it moves, and leaves when the machine is back", async (t) => {
  const { desktop, hub, ids, link, restart, world } = await movingStand(t);
  const { scriptId } = await approvedScript(desktop);
  link.connected = false;
  const moves = restart();
  hub.setMoves(moves);
  await moves.memberMoved("chat-1", "p-taylor", "desktop");
  await desktop.service.runNow(scriptId);
  await finishedRuns(desktop, scriptId);
  assert.equal((await hub.list()).find((item) => item.id === scriptId)?.movesTo, "the machine Box");
  assert.equal(world.lines.length, 0);
  link.connected = true;
  await moves.check();
  assert.deepEqual(await ids(), { desktop: [], machine: [scriptId] });

  // And back before it left: nothing moves.
  const second = await approvedScript(desktop, { name: "Second" });
  link.connected = false;
  await moves.memberMoved("chat-1", "p-taylor", "desktop");
  world.member = { home: "desktop", createsWithoutCard: false };
  link.connected = true;
  await moves.check();
  assert.deepEqual((await ids()).desktop, [second.scriptId]);
  nothingLeft(world.stored);
});

test("a bash task arrives on Windows switched off, and the chat is told why", async (t) => {
  const { desktop, ids, machine, restart, world } = await movingStand(t, "win32");
  const bash = await approvedScript(machine, { name: "Shell", runtime: "bash", files: [{ path: "a.sh", content: "echo hi" }] });
  const node = await approvedScript(machine);
  world.member = { home: "desktop", createsWithoutCard: true };
  const moves = restart();
  await moves.memberMoved("chat-1", "p-taylor", "box");
  assert.deepEqual((await ids()).desktop.sort(), [bash.scriptId, node.scriptId].sort());
  assert.deepEqual((await ids()).machine, []);
  assert.equal((await desktop.service.summary(bash.scriptId)).enabled, false);
  assert.equal((await desktop.service.summary(node.scriptId)).enabled, true);
  assert.deepEqual(world.lines.filter((line) => /switched off there: it is a bash script/.test(line.text)).map((line) => line.scriptId), [bash.scriptId]);
  // Neither switched on in Settings nor asked for on a card that could only fail.
  await assert.rejects(desktop.service.setEnabled(bash.scriptId, true), /Windows, which has no bash/);
  await assert.rejects(desktop.service.proposeChange({ conversationId: "chat-1", requesterParticipantId: "p-taylor", requesterLabel: "@taylor",
    request: { op: "enable", scriptId: bash.scriptId } }), /Windows, which has no bash/);
  await assert.rejects(desktop.service.assertApprovable({ ...bash, op: "enable" }), /Windows, which has no bash/, "nor on a card already there");
  // Nor is a new version with bash approved, from a card an earlier version of the app showed.
  const update = await desktop.service.proposeChange({ conversationId: "chat-1", requesterParticipantId: "p-taylor", requesterLabel: "@taylor",
    request: { op: "update", scriptId: node.scriptId, description: "Changed." } });
  if (update.kind !== "approval") throw new Error("unreachable");
  await desktop.store.writeRevision({ ...(await desktop.store.readRevision(node.scriptId, update.request.revisionId!))!, runtime: "bash" });
  await assert.rejects(desktop.service.assertApprovable(update.request), /Windows, which has no bash/);
  nothingLeft(world.stored);
});

test("a task moves after the run it is in, and one with a change waiting for the User's answer after that answer", async (t) => {
  const { desktop, ids, restart, world } = await movingStand(t);
  const slow = "await new Promise((resolve) => setTimeout(resolve, 1500)); console.log('ran to its end');";
  const running = await approvedScript(desktop, { files: [{ path: "watch.mjs", content: slow }] }, {});
  const changing = await approvedScript(desktop, { name: "Changing" }, {});
  const update = await desktop.service.proposeChange({ conversationId: "chat-1", requesterParticipantId: "p-taylor", requesterLabel: "@taylor",
    request: { op: "update", scriptId: changing.scriptId, files: [{ path: "watch.mjs", content: "console.log(2);" }] } });
  if (update.kind !== "approval") throw new Error("unreachable");
  await desktop.service.attachApproval(changing.scriptId, "approval-1", update.request.revisionId);
  await desktop.service.runNow(running.scriptId);
  await waitFor(async () => (await desktop.service.summary(running.scriptId)).running || undefined);
  const moves = restart();
  await moves.memberMoved("chat-1", "p-taylor", "desktop");
  assert.deepEqual((await ids()).machine, []);
  await assert.rejects(desktop.service.runNow(running.scriptId), /mov/i, "it starts no more here");
  const runs = await finishedRuns(desktop, running.scriptId);
  assert.match(runs[0]!.outputTail ?? "", /ran to its end/, "its run is not cut");
  await moves.check();
  assert.deepEqual(await ids(), { desktop: [changing.scriptId], machine: [running.scriptId] });
  await desktop.service.applyApproved(update.request);
  await moves.check();
  assert.deepEqual((await ids()).desktop, []);
  nothingLeft(world.stored);
});

test("saved files this computer cannot keep under their names are left out, and the chat is told", async (t) => {
  const { desktop, hub, ids, machine, restart, world } = await movingStand(t, "win32");
  world.member = { home: "desktop", createsWithoutCard: true };
  const cases = [["seen:1.json", "cursor.json"], ["reports/Main.json", "reports/main.json", "cursor.json"], ["log.", "cursor.json"], ["seen.json", "reports/main.json"]];
  const tasks: Array<{ scriptId: string }> = [];
  for (const [index] of cases.entries()) tasks.push(await approvedScript(machine, { name: `Task ${index}` }, {}));
  // Such names cannot be made on every computer this test runs on: they are put into what the machine hands over.
  const withState = async (...[host, operation]: Parameters<typeof hub.move>) => {
    const answer = await hub.move(host, operation) as ScriptMoveOutResult | undefined;
    if (operation.op !== "moveOut" || answer?.state !== "part") return answer;
    const names = cases[tasks.findIndex((task) => task.scriptId === operation.scriptId)]!;
    const script = unpackScript(Buffer.from(answer.dataBase64, "base64"), operation.scriptId);
    const state = names.map((name) => ({ path: name, mode: 0o600, dataBase64: Buffer.from(name).toString("base64") }));
    return { ...answer, dataBase64: packScript({ ...script, state }).toString("base64") };
  };
  await restart({ canMove: (host) => hub.canMove(host), read: (host) => hub.read(host), move: withState }).memberMoved("chat-1", "p-taylor", "box");
  assert.equal((await ids()).desktop.length, cases.length);
  const kept = await Promise.all(tasks.map(async ({ scriptId }) => (await readdir(desktop.store.stateDir(scriptId), { recursive: true })).filter((name) => name.endsWith(".json")).sort()));
  assert.deepEqual(kept, [["cursor.json"], ["cursor.json"], ["cursor.json"], [path.join("reports", "main.json"), "seen.json"]]);
  assert.deepEqual(tasks.map(({ scriptId }) => /starts there without them/.test(world.lines.find((line) => line.scriptId === scriptId)!.text)), [true, true, true, false]);
  nothingLeft(world.stored);
});

test("a machine's task goes on running elsewhere only as the User approved it there, or when its member needs no card; otherwise it arrives switched off", async (t) => {
  const { desktop, machine, restart, world } = await movingStand(t);
  world.member = { home: "desktop", createsWithoutCard: false };
  const approved = await approvedScript(machine);
  const changed = await approvedScript(machine, { name: "Changed since" });
  const moves = restart();
  await moves.noteApproved(approved);
  await moves.noteApproved({ ...changed, permissions: { ...changed.permissions, participantIds: [] } });
  await moves.memberMoved("chat-1", "p-taylor", "box");
  assert.equal((await desktop.service.summary(approved.scriptId)).enabled, true);
  assert.equal((await desktop.service.summary(changed.scriptId)).enabled, false);
  const lines = new Map(world.lines.map((line) => [line.scriptId, line]));
  assert.match(lines.get(changed.scriptId)!.text, /switched off there.*Settings → Scheduled Tasks/);
  assert.deepEqual(lines.get(changed.scriptId)!.participantIds, [], "nor does the line let it wake anyone");
  assert.doesNotMatch(lines.get(approved.scriptId)!.text, /switched off/);

  world.member = { home: "desktop", createsWithoutCard: true };
  const free = await approvedScript(machine, { name: "No card needed" });
  await moves.memberMoved("chat-1", "p-taylor", "box");
  assert.equal((await desktop.service.summary(free.scriptId)).enabled, true);
});

test("a task that arrived on another machine switched off wakes its members again once the User switches it on there", async (t) => {
  const { machine, link, hub, restart, world } = await movingStand(t);
  const { scriptId } = await approvedScript(machine);
  // The machine's own task, on its way to a second machine (the desktop's service stands in for it).
  world.machines = ["box", "other"];
  world.member = { home: "other", createsWithoutCard: false };
  const asDesktop = (host: string) => host === "other" ? "desktop" : host;
  const moves = restart({ canMove: () => true, move: (host, operation) => hub.move(asDesktop(host), operation), read: (host) => hub.read(asDesktop(host)) });
  await moves.memberMoved("chat-1", "p-taylor", "box");
  assert.deepEqual(world.lines.map((line) => line.participantIds), [[]]);
  await moves.switchedOn("another-task");
  assert.equal(world.lines.length, 1);
  await moves.switchedOn(scriptId);
  await moves.switchedOn(scriptId);
  assert.deepEqual(world.lines.slice(1).map((line) => [line.scriptId, line.participantIds]), [[scriptId, ["p-taylor"]]]);
  assert.equal(link.breaks, undefined);
});

test("a member that came back before its task left keeps it there; one whose chat is gone leaves it where it runs", async (t) => {
  const { desktop, machine, ids, link, restart, world } = await movingStand(t);
  const slow = "await new Promise((resolve) => setTimeout(resolve, 1200));";
  const { scriptId } = await approvedScript(desktop, { files: [{ path: "watch.mjs", content: slow }] }, {});
  await desktop.service.runNow(scriptId);
  await waitFor(async () => (await desktop.service.summary(scriptId)).running || undefined);
  const moves = restart();
  await moves.memberMoved("chat-1", "p-taylor", "desktop");
  world.member = { home: "desktop", createsWithoutCard: false };
  await moves.memberMoved("chat-1", "p-taylor", "box");
  await finishedRuns(desktop, scriptId);
  await moves.check();
  const kept = await desktop.service.summary(scriptId);
  assert.deepEqual([await ids(), kept.moving, kept.enabled], [{ desktop: [scriptId], machine: [] }, undefined, true]);
  nothingLeft(world.stored);

  world.member = { home: "box", createsWithoutCard: false };
  link.breaks = (operation) => operation.op === "moveStart" ? "before" : undefined;
  await moves.memberMoved("chat-1", "p-taylor", "desktop");
  assert.equal((await machine.service.list())[0]?.moving, "in");
  link.breaks = undefined;
  world.member = undefined;
  await moves.check();
  assert.deepEqual([await ids(), (await desktop.service.summary(scriptId)).moving], [{ desktop: [scriptId], machine: [] }, undefined]);
  nothingLeft(world.stored);
});

test("a machine removed in the middle: the task stays with the computer that still has it", async (t) => {
  const { desktop, ids, link, restart, world } = await movingStand(t);
  const { scriptId } = await approvedScript(desktop);
  link.breaks = (operation) => operation.op === "moveStart" ? "before" : undefined;
  const moves = restart();
  await moves.memberMoved("chat-1", "p-taylor", "desktop");
  assert.equal((await desktop.service.summary(scriptId)).moving, "out");
  world.machines = [];
  world.member = { home: "desktop", createsWithoutCard: false };
  await restart().check();
  const kept = await desktop.service.summary(scriptId);
  assert.deepEqual([(await ids()).desktop, kept.moving, kept.enabled], [[scriptId], undefined, true]);
  await desktop.service.runNow(scriptId);
  await finishedRuns(desktop, scriptId);
  nothingLeft(world.stored);
});
