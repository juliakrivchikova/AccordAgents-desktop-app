import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { documentText, passageOf } from "../../shared/documentText";
import type { ArtifactResult, PublishedArtifactReadResult, ReviseArtifactRequest, WordsRun } from "../../shared/types";
import { APP_ARTIFACT_REQUEST_CHANGE_TOOL, APP_ARTIFACT_REVISE_TOOL } from "./appMcp";
import { LOCKED_CHAT as chat, lockedDocument, sql } from "./chat/test/lockedTextFixtures";
import { published, until } from "./chat/test/serverArtifactsFixtures";
import type { LockedTextGuard } from "./lockedTextGuard";
import { UserVersions } from "./userVersions";

const LOCKED = "Saved in one action: messages and pictures. It takes 5 minutes.";
const CONTENT = `# Export\n\n${LOCKED}\n\nIt stands in the menu.`;

/** A paper with two sentences locked, and the User at her computer. */
async function paper(t: test.TestContext, serverWaitMs?: number) {
  const stand = await lockedDocument(t, serverWaitMs, { content: CONTENT, words: LOCKED });
  const { h, at, read, onServer } = stand;
  const finger = { asked: 0, gives: true };
  const versions = new UserVersions({ artifacts: () => h.desktopArtifacts, confirm: async () => { finger.asked += 1; return { confirmed: finger.gives }; } });
  const wordsOf = ({ version }: PublishedArtifactReadResult, words: string, runs: WordsRun[]) => {
    const { text } = documentText(version.content);
    return { ...at, words: { passage: passageOf(text, text.indexOf(words), text.indexOf(words) + words.length)!, runs } };
  };
  const reword = async (words: string, typed: string) => versions.reword(wordsOf(await read(), words, typed ? [{ text: typed, at: 0, typed: true }] : []));
  /** What the server holds, and the computer's copy once it checked both. */
  const now = async () => {
    await h.desktopArtifacts.checkLockedText();
    const [{ record, revision }, copy] = [await onServer(), await read()];
    return { version: record.headVersion, author: revision.author, text: revision.content, locked: (record.locks ?? []).map(({ passage }) => passage.quote), asks: record.locks?.[0]?.asks?.map(({ from }) => from),
      restored: copy.summary.restored, isSame: copy.version.content === revision.content };
  };
  const sent = async (device: { originId: string; publicKeyDerBase64: string }, role: string, actor: string, given: ReviseArtifactRequest) => {
    const { results } = await h.ops.apply({ deviceId: device.originId, publicKeyDerBase64: device.publicKeyDerBase64, role, name: role, addedAt: "" } as never,
      { ops: [{ opId: randomUUID(), kind: "artifact.revise", conversationId: chat, actor, request: given as never }] });
    return results[0]!.status;
  };
  return { ...stand, finger, versions, wordsOf, reword, now, sent };
}

test("the User changes text she locked with her finger, and the lock stays on what she wrote; without it nothing is saved", async (t) => {
  const { finger, reword, versions, now, at, read, restart } = await paper(t);
  finger.gives = false;
  const refused = await reword("one action", "two steps");
  assert.deepEqual([refused.ok, !refused.ok && refused.error.code, (await now()).version], [false, "not_confirmed", 1]);
  finger.gives = true;
  published(await reword("one action", "two steps"));
  const locked = LOCKED.replace("one action", "two steps");
  assert.deepEqual(await now(), { version: 2, author: "user", text: CONTENT.replace(LOCKED, locked), locked: [locked], asks: undefined, restored: undefined, isSame: true });
  // Text beside it asks for nothing; the whole text, edited in its editor, does as the words do.
  published(await reword("in the menu", "on the toolbar"));
  assert.equal(finger.asked, 2);
  const whole = (await now()).text.replace("5 minutes", "a minute").replace("# Export", "# Saving");
  const { version: draft } = await read();
  published(await versions.revise({ ...at, baseVersion: draft.version, baseVersionEventId: draft.versionEventId, content: whole }));
  assert.deepEqual([finger.asked, (await now()).locked], [3, [locked.replace("5 minutes", "a minute")]]);
  const again = restart();
  await again.check();
  assert.equal((await again.read()).summary.restored, undefined);
  // All of it taken out: the lock goes with it.
  published(await reword(locked.replace("5 minutes", "a minute"), ""));
  const left = await now();
  assert.deepEqual([left.locked, left.text, left.restored], [[], whole.replace(`${locked.replace("5 minutes", "a minute")}\n\n`, ""), undefined]);
});

test("nobody else gets a change of locked text through that way: not a member, its machine, a phone or a program at the database", async (t) => {
  const { h, at, phone, now, read, finger, versions, sent } = await paper(t);
  const request = { ...at, baseVersion: 1, content: CONTENT.replace("one action", "two steps"), changesLocked: true as const };
  for (const refused of [
    await h.machineTool("drew", chat, APP_ARTIFACT_REVISE_TOOL, request), await h.desktopTool("taylor", chat, APP_ARTIFACT_REVISE_TOOL, request), await h.desktopArtifacts.revise("taylor", request)
  ] as ArtifactResult<unknown>[]) assert.ok(!refused.ok && ["access_denied", "text_locked"].includes(refused.error.code), JSON.stringify(refused));
  assert.deepEqual([await sent(phone, "phone", "user", request), await sent(h.machineIdentity, "machine", "user", request), await sent(h.machineIdentity, "machine", "drew", request), await sent(h.desktopIdentity, "owner", "taylor", request)],
    Array(4).fill("rejected"));
  assert.deepEqual([(await now()).version, finger.asked], [1, 0]);
  // The window cannot say by itself that it was she.
  finger.gives = false;
  assert.ok(!(await versions.revise(request)).ok);
  // Sent as her computer's around the app, it reaches the server, and is put back as any change there that she did not make.
  assert.equal(await sent(h.desktopIdentity, "owner", "user", request), "accepted");
  await h.desktopArtifacts.refresh(chat, at.artifactId);
  await h.desktopArtifacts.checkLockedText();
  await until(read, ({ summary }) => Boolean(summary.restored));
  assert.equal((await now()).text, CONTENT);
});

test("a member whose words she changed herself hears of it, and its other request stays", async (t) => {
  const { h, at, read, reword, now } = await paper(t);
  const ask = async (oldText: string, newText: string) => assert.ok((await h.machineTool("drew", chat, APP_ARTIFACT_REQUEST_CHANGE_TOOL, { ...at, oldText, newText }) as ArtifactResult<unknown>).ok);
  await ask("one action", "three steps");
  await ask("5 minutes", "10 minutes");
  await until(read, ({ locks }) => locks?.[0]?.asks?.length === 2);
  published(await reword("one action", "two steps"));
  assert.deepEqual((await now()).asks, ["5 minutes"]);
  const gone = (await h.hubStorage.hubOps().endedRequests()).flatMap(({ effect }) => ("unasked" in effect ? effect.unasked ?? [] : []));
  assert.deepEqual(gone.map(({ from, to, by }) => [from, to, by]), [["one action", "three steps", "drew"]]);
});

test("locked text she took out while the server did not answer stays guarded until it is out", async (t) => {
  const { h, read, reword, file, now } = await paper(t, 300);
  await h.stopHub();
  const lost = await reword(LOCKED, "");
  assert.deepEqual([!lost.ok && lost.error.code, file.text!.includes('"unsure":true')], ["server_unavailable", true]);
  // A program takes the lock off this computer's copy.
  await sql(h.desktopDb, "update artifacts set locks_json = null;");
  await h.desktopArtifacts.checkLockedText();
  assert.ok((await read()).summary.restored);
  await h.startHub();
  await until(async () => {
    await h.desktopArtifacts.checkLockedText();
    return file.text!;
  }, (text) => text.includes('"own":[]'));
  const { text, locked } = await now();
  assert.deepEqual([text, locked], [CONTENT, [LOCKED]]);
});

test("another version that came first takes the words where they still stand, with one finger; else she is told", async (t) => {
  const { h, at, read, versions, wordsOf, finger, now } = await paper(t);
  const before = await read();
  const beside = CONTENT.replace("It stands in the menu.", "It stands on the toolbar.");
  const newer = new UserVersions({
    artifacts: () => h.desktopArtifacts,
    confirm: async () => {
      finger.asked += 1;
      // While the system asks.
      published(await h.machineTool("drew", chat, APP_ARTIFACT_REVISE_TOOL, { ...at, baseVersion: 1, content: beside }) as never);
      return { confirmed: true };
    }
  });
  published(await newer.reword(wordsOf(before, "one action", [{ text: "two steps", at: 0, typed: true }])));
  const made = await now();
  assert.deepEqual([made.version, made.text, finger.asked, made.restored], [2, beside.replace("one action", "two steps"), 1, undefined]);
  const late = await versions.reword(wordsOf(before, "one action", [{ text: "no time", at: 0, typed: true }]));
  assert.deepEqual([!late.ok && late.error.code, (await now()).version], ["stale_version", 2]);
});

test("locked text she took out is not put back when her computer hears of it after two more versions came out", async (t) => {
  const { h, at, read, now, sent, onServer } = await paper(t);
  const { version } = await read();
  const { guard } = h.desktopArtifacts as unknown as { guard: LockedTextGuard };
  const content = CONTENT.replace(`${LOCKED}\n\n`, "");
  const request = { ...at, baseVersion: 1, baseVersionEventId: version.versionEventId, baseContentHash: version.contentHash, content };
  const own = await guard.rewording(request);
  // Her computer got no answer, and the paper went on.
  assert.equal(await sent(h.desktopIdentity, "owner", "user", { ...request, draft: true, changesLocked: true }), "accepted");
  for (const words of ["in the bar", "on the toolbar"]) {
    const { record, revision } = await onServer();
    published(await h.machineTool("drew", chat, APP_ARTIFACT_REVISE_TOOL, {
      ...at, baseVersion: record.headVersion, baseVersionEventId: revision.versionEventId, content: content.replace("in the menu", words), publish: true, note: words
    }) as never);
  }
  await guard.notReworded(own!, true);
  await h.desktopArtifacts.refresh(chat, at.artifactId);
  const { version: number, text, locked, restored } = await now();
  assert.deepEqual([number, text, locked, restored], [3, content.replace("in the menu", "on the toolbar"), [], undefined]);
});

test("her change is known to be hers also while the computer cannot read what she agreed to", async (t) => {
  const { h, file, reword, now } = await paper(t);
  const { guard } = h.desktopArtifacts as unknown as { guard: { loaded: boolean; agreed: Map<string, unknown> } };
  // The app started while the system's store of secrets did not answer.
  [guard.loaded, file.unread] = [false, true];
  guard.agreed.clear();
  published(await reword("one action", "two steps"));
  file.unread = false;
  const { text, restored } = await now();
  assert.deepEqual([text, restored], [CONTENT.replace("one action", "two steps"), undefined]);
});

test("words she wrote once do not let a program take the lock off while her change is on its way", async (t) => {
  const { h, at, read, versions, now, reword } = await paper(t, 300);
  const without = CONTENT.replace(`${LOCKED}\n\n`, "");
  const write = async (content: string) => {
    const { version } = await read();
    published(await versions.revise({ ...at, baseVersion: version.version, baseVersionEventId: version.versionEventId, content }));
  };
  await write(without);
  await write(CONTENT);
  const { version } = await read();
  const from = documentText(CONTENT).text.indexOf(LOCKED);
  published(await h.desktopArtifacts.lock("user", { ...at, versionEventId: version.versionEventId, from, to: from + LOCKED.length }));
  await h.stopHub();
  assert.ok(!(await reword(LOCKED, "")).ok);
  await sql(h.desktopDb, "update artifacts set locks_json = null;");
  await h.desktopArtifacts.checkLockedText();
  assert.ok((await read()).summary.restored);
  await h.startHub();
  await until(now, ({ locked }) => locked.length === 1);
});
