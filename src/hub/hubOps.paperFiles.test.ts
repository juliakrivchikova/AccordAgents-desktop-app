import assert from "node:assert/strict";
import test from "node:test";
import type { ArtifactFile, PaperSummary } from "../shared/types";
import { answerOf, artifactOp, createChat, hub, id } from "./hubOps/test/hubOpsFixtures";

type Paper = { version: { version: number }; files?: ArtifactFile[]; summary: { id: string; headVersion: number; paper: PaperSummary } };

/** A chat with one paper of @desk, on the User's server. */
async function paperOf(t: test.TestContext, content = "Plan") {
  const h = await hub(t);
  await h.write(h.owner, createChat("chat"));
  const made = answerOf(await h.write(h.owner, artifactOp("artifact.create", "chat", "desk", { name: "Plan", content, requiredSigners: ["desk"] })));
  const artifactId = made.value!.summary!.id;
  const ask = async (kind: string, actor: string, request: Record<string, unknown>) => {
    const answer = answerOf(await h.write(h.owner, artifactOp(kind, "chat", actor, { artifactId, ...request })));
    return { file: (answer?.value as { file?: ArtifactFile } | undefined)?.file, value: answer?.value as unknown as Paper, error: answer?.error };
  };
  const add = (actor: string, filename: string, extra: Partial<ArtifactFile> = {}) => ask("artifact.file.add", actor, { draft: true, file: {
    id: id("file"), filename, mimeType: "image/png", sizeBytes: 10, storageKey: "attachments/11111111-1111-4111-8111-111111111111.png", createdAt: "2026-12-31T00:00:00.000Z", addedBy: "nobody", ...extra
  } });
  const files = async () => (await h.ops.artifacts.store.files("chat")).map(({ filename, inText, addedBy }) => [filename, Boolean(inText), addedBy]);
  const head = async () => h.ops.artifacts.store.getVersion(artifactId, (await h.ops.artifacts.store.getById(artifactId))!.headVersion);
  return { h, artifactId, ask, add, files, head };
}

test("files come into a paper with its next Draft: the version in force keeps its signature and its own files, and nobody but its people adds one", async (t) => {
  const { h, artifactId, ask, add, files } = await paperOf(t);
  await ask("artifact.sign", "desk", { version: 1 });
  assert.equal((await add("desk", "a.png")).file?.filename, "a.png");
  assert.equal((await add("user", "A.png", { sizeBytes: 11 })).file?.filename, "A 2.png", "a text finds a file by its name");
  assert.equal((await add("box", "b.png")).error?.code, "access_denied");
  assert.deepEqual(await files(), [["a.png", false, "desk"], ["A 2.png", false, "user"]], "who added it is who asked, not what the request says");
  // The same file once more: an answer was lost, the tool was called again.
  assert.equal((await add("desk", "a.png")).file?.filename, "a.png");
  assert.equal((await files()).length, 2);
  const { summary: { headVersion, paper } } = (await ask("artifact.file.remove", "user", { draft: true, fileId: "none" })).value;
  assert.deepEqual([headVersion, paper.status, paper.inForce?.version, paper.inForce?.approval.signedCurrent], [2, "draft", 1, ["desk"]]);
  const inForce = (await h.ops.artifacts.store.getVersion(artifactId, 1))!;
  assert.deepEqual((await h.ops.artifacts.store.marksOf(inForce.versionEventId))?.files, []);
  assert.match((await add("desk", "big.png", { sizeBytes: 26 * 1024 * 1024 })).error!.message, /up to 25 MB/);
});

test("a picture a version shows belongs to the text for good; only the User takes away the others", async (t) => {
  const { ask, add, files, head } = await paperOf(t, "Look: ![a](a.png)");
  const [shown, extra, later] = [await add("desk", "a.png"), await add("desk", "extra.pdf", { mimeType: "application/pdf" }), await add("desk", "later.png", { sizeBytes: 12 })];
  const { version, versionEventId } = (await head())!;
  await ask("artifact.revise", "desk", { baseVersion: version, baseVersionEventId: versionEventId, draft: true, content: "Now ![b](later.png)" });
  assert.deepEqual(await files(), [["a.png", true, "desk"], ["extra.pdf", false, "desk"], ["later.png", true, "desk"]]);
  assert.equal((await ask("artifact.file.remove", "desk", { fileId: extra.file!.id })).error?.code, "access_denied");
  for (const { file } of [shown, later]) assert.match((await ask("artifact.file.remove", "user", { fileId: file!.id })).error!.message, /stands in the text/);
  assert.equal((await ask("artifact.file.remove", "user", { fileId: extra.file!.id })).value.summary.paper.status, "published", "a program of before Drafts removes it from the version at once");
  assert.deepEqual((await files()).map(([name]) => name), ["a.png", "later.png"]);
});

test("an archived paper and one that still collects drafts take no files", async (t) => {
  const { h, ask, add } = await paperOf(t);
  await ask("artifact.archive", "user", { archived: true });
  assert.match((await add("desk", "a.png")).error!.message, /^Restore "Plan" before/);
  const collecting = answerOf(await h.write(h.owner, artifactOp("artifact.create", "chat", "desk", {
    name: "Drafts", initialState: "collecting_drafts", operationId: "collect-1", allowedDraftAuthors: ["desk"], requiredDraftAuthors: ["desk"],
    audiencePolicyByAuthor: { desk: { allowedReaders: [], requiredReaders: [] } }
  })));
  const refused = await ask("artifact.file.add", "desk", { artifactId: collecting.value!.summary!.id, file: {} });
  assert.match(refused.error!.message, /Write the first text of "Drafts" first/);
});
