import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { machineCopyRoom, machineRoomNeeded, projectCopyBytes } from "./copyRoom";

test("a project the machine has a copy of already needs no room there; its size is still shown", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "copy-room-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [kept, fresh] = [path.join(root, "kept"), path.join(root, "fresh")];
  for (const [dir, bytes] of [[kept, 3_000_000], [fresh, 1_000_000]] as const) {
    await mkdir(dir);
    await writeFile(path.join(dir, "data.bin"), Buffer.alloc(bytes));
  }
  const sizes = [await projectCopyBytes(kept), await projectCopyBytes(fresh)];
  const room = await machineCopyRoom([kept, fresh], async () => 10_000_000_000, async () => ({ [kept]: "/home/vm/kept" }));
  assert.deepEqual(room, { sizes: { [kept]: sizes[0], [fresh]: sizes[1] }, neededBytes: machineRoomNeeded([sizes[1]!]), availableBytes: 10_000_000_000 });
  // Not known to be there: both count.
  assert.equal((await machineCopyRoom([kept, fresh], async () => undefined)).neededBytes, machineRoomNeeded(sizes));
});
