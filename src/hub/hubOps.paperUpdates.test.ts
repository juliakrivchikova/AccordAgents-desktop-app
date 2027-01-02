import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { ArtifactStore } from "../main/services/artifactStore";
import { paperPrint, updatedPaper } from "../main/services/paperUpdates";
import type { HubFeedResponse } from "../shared/hubOps";
import { paperStand } from "./hubOps/test/paperStand";

/** A device's copy of the paper, which follows the feed by what comes with it alone. */
async function device(t: test.TestContext, stand: Awaited<ReturnType<typeof paperStand>>) {
  const folder = await mkdtemp(path.join(tmpdir(), "paper-copy-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = new ArtifactStore(path.join(folder, "copy.sqlite3"));
  const { h: { ops }, artifactId } = stand;
  let place = 0;
  const page = async (withPapers = true): Promise<HubFeedResponse> => {
    const read = await ops.feed(place, 0, undefined, undefined, withPapers);
    assert.ok(!("gone" in read));
    place = read.head;
    return read;
  };
  /** How it took the change: "update", "held", or that it has to read the paper. */
  const follow = async (): Promise<string> => {
    const [update] = (await page()).papers ?? [];
    const updated = update && await updatedPaper(store, update);
    if (!updated || updated === "held") return updated ?? "whole";
    await store.applyServerStates("chat", [updated.state], updated.bodies);
    assert.equal(paperPrint((await store.serverState(artifactId))!), paperPrint((await ops.artifacts.state(artifactId))!), "the copy is the server's paper");
    return "update";
  };
  return { store, page, follow };
}

test("a change of a paper comes with the word of it, and is a small part of the paper", async (t) => {
  const long = Array.from({ length: 400 }, (_, index) => `Абзац ${index} говорит "${index * 7}".`).join("\n\n");
  const stand = await paperStand(t, long, { draft: undefined });
  const copy = await device(t, stand);
  assert.equal(await copy.follow(), "update", "the first time, whole");
  await stand.write("desk", (content) => content.replace("Абзац 200 говорит", "Абзац 200 скажет"));
  await stand.publish("desk");
  await stand.write("desk", (content) => `${content}\n\nConclusion.`);
  const { papers: [update] = [] } = await stand.h.ops.feed(0, 0, undefined, undefined, true) as HubFeedResponse;
  assert.ok(JSON.stringify(update).length < 6_000, `${JSON.stringify(update).length} characters`);
  // Three changes at once: the version between them, and what stood with the one before.
  assert.equal(await copy.follow(), "update");
  assert.match((await copy.store.getVersion(stand.artifactId, 3))?.content ?? "", /200 скажет[^]*Conclusion\.$/);
});

test("a copy that missed a change, or has a newer paper, is read whole; the same change twice is nothing", async (t) => {
  const stand = await paperStand(t);
  const [copy, late] = [await device(t, stand), await device(t, stand)];
  assert.deepEqual([await copy.follow(), await late.follow()], ["update", "update"]);
  await stand.write("desk", "First.");
  const change = (await copy.page()).papers![0]!;
  assert.deepEqual([change.artifactId, (await late.page(false)).papers], [stand.artifactId, undefined], "only to a device that asks");
  await stand.write("desk", "Second.");
  assert.equal(await late.follow(), "whole");
  const taken = await updatedPaper(copy.store, change);
  assert.ok(taken && taken !== "held");
  await copy.store.applyServerStates("chat", [taken.state], taken.bodies);
  assert.equal(await updatedPaper(copy.store, change), "held");
  assert.equal(await copy.follow(), "update");
  assert.equal(await updatedPaper(copy.store, change), undefined, "never back to an earlier one");
});
