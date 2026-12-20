import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { MachineMirrorInspection } from "../../../shared/machineInstall";
import type { MachineCopyAckBody, MachineCopyPieceBody } from "../../../shared/machineProjectCopy";
import type { MachineMaintenanceOperation } from "../../../shared/machineMaintenance";
import { MachineProjectCopies } from "../../../machine/projectCopy";
import { copyProjectThroughServer, type ProjectCopyLink } from "./copier";

function setUp(t: TestContext, options: { failFirstCopy?: string; beforeCopy?: (snapshots: string) => void } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pcopier-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "project");
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, "README.md"), "# project\n");
  const snapshots = path.join(dir, "snapshots");
  let listener: ((ack: MachineCopyAckBody) => void) | undefined;
  const machine = new MachineProjectCopies({
    installRoot: path.join(dir, "machine"),
    inspect: async (repo): Promise<MachineMirrorInspection> => ({ path: repo, state: fs.existsSync(repo) ? "clean" : "absent", worktrees: [], dirtyPaths: [] }),
    publish: async (staging, repo) => { fs.renameSync(staging, repo); },
    send: async (ack) => { setImmediate(() => listener?.(ack)); }
  });
  const asked: string[] = [];
  let copies = 0;
  const link: ProjectCopyLink = {
    supports: () => true,
    operate: async (_machineId, operation: MachineMaintenanceOperation, call) => {
      asked.push(operation.op);
      const signal = call?.signal ?? new AbortController().signal;
      const context = { requestId: "r", signal, heardAt: () => Date.now(), progress: () => undefined, input: () => Promise.reject(new Error("none")) };
      if (operation.op === "project.inspect") return machine.inspect(operation.slug, signal);
      if (operation.op !== "project.copy") throw new Error("not this");
      copies += 1;
      if (copies === 1 && options.failFirstCopy) throw new Error(options.failFirstCopy);
      options.beforeCopy?.(snapshots);
      return machine.receive(operation.copy, context);
    },
    sendCopyPiece: async (_machineId, piece: MachineCopyPieceBody) => { setImmediate(() => machine.piece(piece)); },
    onCopyAck: (_machineId, _copyId, next) => { listener = next; return () => { listener = undefined; }; },
    copyBacklog: () => 0
  };
  return { dir, source, snapshots, link, asked, machine, mirrors: path.join(dir, "machine", "workspace", "mirrors") };
}

test("a project the machine has is not read: no snapshot is made", async (t) => {
  const s = setUp(t);
  const first = await copyProjectThroughServer({ link: s.link, snapshots: s.snapshots }, "m", s.source);
  assert.equal(first.action, "created");
  assert.ok(fs.existsSync(path.join(first.inspection.path, "README.md")));
  assert.deepEqual(fs.readdirSync(s.snapshots), [], "the snapshot goes once it was sent");
  s.asked.length = 0;
  const second = await copyProjectThroughServer({ link: s.link, snapshots: s.snapshots }, "m", s.source);
  assert.equal(second.action, "reused");
  assert.deepEqual(s.asked, ["project.inspect"]);
});

test("a copy cut off by the machine's restart is asked again and finishes; one refused is not", async (t) => {
  const s = setUp(t, { failFirstCopy: "The machine's program restarted while this ran; it was not finished." });
  const result = await copyProjectThroughServer({ link: s.link, snapshots: s.snapshots, retryDelayMs: 1 }, "m", s.source);
  assert.equal(result.action, "created");
  assert.deepEqual(s.asked, ["project.inspect", "project.copy", "project.copy"]);

  const refused = setUp(t, { failFirstCopy: "The machine needs about 9.0 GB free for this project and has 1.0 GB." });
  await assert.rejects(copyProjectThroughServer({ link: refused.link, snapshots: refused.snapshots, retryDelayMs: 1 }, "m", refused.source), /needs about/);
  assert.deepEqual(refused.asked, ["project.inspect", "project.copy"]);
  assert.deepEqual(fs.readdirSync(refused.snapshots), []);
});

test("a copy whose snapshot here changed while it was sent ends with why, not after the machine's silence", { timeout: 10_000 }, async (t) => {
  const s = setUp(t, { beforeCopy: (snapshots) => {
    for (const name of fs.readdirSync(snapshots)) fs.truncateSync(path.join(snapshots, name), 0);
  } });
  await assert.rejects(copyProjectThroughServer({ link: s.link, snapshots: s.snapshots, retryDelayMs: 1 }, "m", s.source), /changed while it was sent/);
  assert.deepEqual(s.asked, ["project.inspect", "project.copy"]);
});
