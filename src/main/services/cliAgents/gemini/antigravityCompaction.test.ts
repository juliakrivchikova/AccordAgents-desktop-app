import assert from "node:assert/strict";
import fs from "node:fs";
import { appendFile, chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { antigravityCheckpointSince, nextCompactionTokenState } from "./antigravityCompaction";

test("agy's CHECKPOINT half written when a turn ends is read whole at the next read, not lost", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "aa-agy-transcript-"));
  try {
    const file = path.join(dir, "transcript.jsonl");
    const step = JSON.stringify({ type: "CHECKPOINT", source: "SYSTEM", created_at: new Date().toISOString().slice(0, 19) + "Z" });
    await writeFile(file, `${JSON.stringify({ type: "USER_INPUT" })}\n`);
    const first = antigravityCheckpointSince(file, "s", undefined);
    // agy is still writing its CHECKPOINT line.
    await appendFile(file, step.slice(0, 20));
    const partial = antigravityCheckpointSince(file, "s", first.mark);
    assert.equal(partial.checkpointed, false);
    assert.equal(partial.mark!.size, first.mark!.size, "the mark stops before the line being written");
    await appendFile(file, `${step.slice(20)}\n`);
    const whole = antigravityCheckpointSince(file, "s", partial.mark);
    assert.equal(whole.checkpointed, true);
    assert.equal(antigravityCheckpointSince(file, "s", whole.mark).checkpointed, false, "told once");
    // One it could not read (a read error) is read from the same place next time, not skipped.
    await appendFile(file, `${step}\n`); await chmod(file, 0o000);
    const unread = antigravityCheckpointSince(file, "s", whole.mark);
    await chmod(file, 0o644);
    const reread = antigravityCheckpointSince(file, "s", unread.mark);
    assert.deepEqual([unread.mark, reread.checkpointed], [whole.mark, true]);
    // Nor one whose length it could not tell once (the file itself readable): it is not read from its start again.
    await appendFile(file, `${step}\n`);
    const stat = fs.statSync; let unsized: ReturnType<typeof antigravityCheckpointSince>;
    (fs as unknown as { statSync: unknown }).statSync = () => { throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }); };
    try { unsized = antigravityCheckpointSince(file, "s", reread.mark); } finally { (fs as unknown as { statSync: unknown }).statSync = stat; }
    assert.deepEqual([unsized.mark, antigravityCheckpointSince(file, "s", unsized.mark).steps.length], [reread.mark, 1]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("agy's steps come in its own numbering: a CHECKPOINT it wrote after the next message is still before it", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "aa-agy-transcript-order-"));
  try {
    const file = path.join(dir, "transcript.jsonl");
    await writeFile(file, "");
    const mark = antigravityCheckpointSince(file, "s", undefined).mark;
    const at = new Date().toISOString().slice(0, 19) + "Z";
    await writeFile(file, [{ step_index: 7, type: "USER_INPUT", created_at: at }, { step_index: 4, type: "CHECKPOINT", created_at: at }].map((row) => JSON.stringify(row) + "\n").join(""));
    assert.deepEqual(antigravityCheckpointSince(file, "s", mark).steps.map((step) => step.checkpoint), [true, false]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a /compact's figure after it is the latest shrink; a larger figure after a shrink leaves none", () => {
  const figures = (before: number | undefined, ...used: number[]) =>
    used.reduce((state, value) => nextCompactionTokenState(state.beforeTokens, state.compactedTokens, value), { beforeTokens: before, compactedTokens: undefined as number | undefined });
  assert.deepEqual(figures(undefined, 326000, 56000), { beforeTokens: 326000, compactedTokens: 56000 });
  assert.deepEqual(figures(undefined, 326000, 56000, 326000), { beforeTokens: 326000, compactedTokens: undefined });
  assert.deepEqual(figures(326000, 325000), { beforeTokens: 326000, compactedTokens: undefined });
});
