import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { documentWords } from "../../shared/documentWords";
import { askedCards } from "../../shared/lockedChange";
import { ALLOW_LOCKED_CHANGE, KEEP_LOCKED_TEXT } from "../../shared/lockedChangeWords";
import { paperQuestionPlace } from "../../shared/taskPapers";
import type { ArtifactResult, ChatMessage, DecisionPlace, LockedChangeOutcome } from "../../shared/types";
import { APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_REQUEST_CHANGE_TOOL, APP_ARTIFACT_REVISE_TOOL } from "./appMcp";
import type { ArtifactServerLink } from "./artifactClient";
import { phoneConfirmed } from "./artifacts/test/phoneConfirmed";
import { takeLockedChangeOutcomes } from "./chat/server/lockedChangeOutcomes";
import { LOCKED_CHAT as chat, lockedDocument, rewrite } from "./chat/test/lockedTextFixtures";
import { until } from "./chat/test/serverArtifactsFixtures";
import { askedChangeFromTool } from "./lockedChangeTool";
import { isConfirmedOnPhone } from "./phoneConfirmation";

const LOCKED = "Saved in one action: messages and pictures. It takes 5 minutes.";
const CONTENT = `# Export\n\n${LOCKED}\n\nIt stands in the menu.`;

/** A paper with two sentences locked; @drew asks about pieces of them from a machine. */
async function asking(t: test.TestContext, content = CONTENT, words = LOCKED) {
  const stand = await lockedDocument(t, undefined, { content, words });
  const { h, at, read, onServer, answer, phone } = stand;
  const tool = (name: string, args: object) => h.machineTool("drew", chat, name, { ...at, ...args }) as Promise<ArtifactResult<{ lockedTextRequests?: { requestId: string; oldText: string }[]; version?: { content?: string } }>>;
  const ask = async (oldText: string, newText: string): Promise<DecisionPlace> => {
    const asked = await tool(APP_ARTIFACT_REQUEST_CHANGE_TOOL, { oldText, newText });
    assert.ok(asked.ok, JSON.stringify(asked));
    assert.equal(asked.value.version?.content, undefined, "the text is not sent back");
    const id = asked.value.lockedTextRequests!.find((request) => request.oldText === oldText)!.requestId;
    const now = await until(read, ({ locks }) => Boolean(locks?.[0].asks?.some((one) => one.id === id)));
    const card = askedCards(now.version.content, now.locks).find(({ lock }) => lock?.asked.id === id)!;
    return { ...paperQuestionPlace(card, { artifactId: at.artifactId, name: "Plan", version: now.version.version }), option: { label: ALLOW_LOCKED_CHANGE } };
  };
  /** Her answers from this computer, which asked for her finger. */
  const allowHere = async (places: DecisionPlace[]) => {
    assert.ok(await h.desktopArtifacts.answerLockedChanges(places, async () => true));
    return answer(h.desktopIdentity, "owner", places.map((place) => ({ place })));
  };
  const allowOnPhone = async (place: DecisionPlace) => answer(phone, "phone", [{ place, confirmation: phoneConfirmed(phone, at.artifactId, { id: place.decisionId.slice("lock ".length), from: place.replaces, to: place.wording! }) }]);
  /** What the server holds and what it said of it in the chat. */
  const server = async () => {
    const { record, revision } = await onServer();
    const { messages } = (await h.ops.chat(chat))!;
    return { version: record.headVersion, text: revision.content.split("\n\n")[1], author: revision.author, lock: record.locks![0], messages,
      lines: messages.filter(({ metadata }) => metadata?.artifactEventId).map(({ content }) => content) };
  };
  const outcomesOf = async ({ message, comments }: Awaited<ReturnType<typeof answer>>): Promise<(LockedChangeOutcome | undefined)[]> => {
    const stored = (await server()).messages.find(({ id }) => id === message.id);
    return comments.map(({ id }) => stored?.metadata?.lockedChanges?.[id]);
  };
  /** The computer's copy once it checked both: what it reads, and whether it undid anything. */
  const settled = async (version: number) => {
    await h.desktopArtifacts.checkLockedText();
    const now = await until(read, (current) => current.version.version === version);
    return [now.version.content.split("\n\n")[1], now.summary.restored];
  };
  return { ...stand, tool, ask, allowHere, allowOnPhone, server, outcomesOf, settled };
}

test("two places are two requests: the server makes the one she allows, word for word, and the other stays as it is", async (t) => {
  const { h, ask, allowHere, server, outcomesOf, settled, answer, tool } = await asking(t);
  const [first, second] = [await ask("one action", "two steps"), await ask("5 minutes", "10 minutes")];
  const refused = await tool(APP_ARTIFACT_REVISE_TOOL, { baseVersion: 1, edits: [{ oldText: "one action", newText: "two steps" }] });
  assert.ok(!refused.ok, "asked is not allowed");
  const given = await allowHere([first]);
  const now = await server();
  assert.deepEqual([now.version, now.text, now.author], [2, LOCKED.replace("one action", "two steps"), "drew"]);
  assert.equal(now.lock.passage.quote, now.text, "the lock stays, on the new text");
  assert.deepEqual(now.lock.asks?.map(({ from }) => from), ["5 minutes"]);
  assert.match(now.lines.at(-1)!, /^@drew revised \[Plan\]\(#artifact:[^)]+\) · v2 — Allowed change of locked text$/);
  assert.deepEqual(await outcomesOf(given), [{ version: 2 }]);
  assert.deepEqual(await settled(2), [now.text, undefined]);

  await answer(h.desktopIdentity, "owner", [{ place: { ...second, option: { label: KEEP_LOCKED_TEXT } } }]);
  assert.equal((await server()).version, 2);
  // Her answer given a second time, from another device, makes nothing twice.
  const again = await answer(h.desktopIdentity, "owner", [{ place: first }]);
  assert.deepEqual([(await server()).version, await outcomesOf(again)], [2, [{ version: 2 }]]);
});

test("several changes allowed at once are one version; the paper may have moved on, and the app may have been started again", async (t) => {
  const { ask, allowHere, server, outcomesOf, settled, tool, restart } = await asking(t);
  const places = [await ask("one action", "two steps"), await ask("5 minutes", "10 whole minutes")];
  const moved = await tool(APP_ARTIFACT_REVISE_TOOL, { baseVersion: 1, edits: [{ oldText: "# Export", newText: "# Export\n\nNew first line." }, { oldText: "the menu", newText: "the top menu" }] });
  assert.ok(moved.ok, JSON.stringify(moved));
  const given = await allowHere(places);
  const { version, messages } = await server();
  assert.equal(version, 3);
  assert.deepEqual(await outcomesOf(given), [{ version: 3 }, { version: 3 }]);
  assert.equal(messages.filter(({ content }) => / · v3/.test(content)).length, 1);
  const app = restart();
  await app.check();
  const now = await until(app.read, (current) => current.version.version === 3);
  assert.equal(now.version.content, `# Export\n\nNew first line.\n\n${LOCKED.replace("one action", "two steps").replace("5 minutes", "10 whole minutes")}\n\nIt stands in the top menu.`);
  assert.equal(now.summary.restored, undefined);
  assert.deepEqual(await settled(3), ["New first line.", undefined]);
});

test("allowed on her phone, a change is made at once and her computer takes the phone's word for these words alone", async (t) => {
  const { h, phone, at, ask, answer, allowOnPhone, server, settled } = await asking(t);
  const first = await ask("one action", "two steps");
  const refused = async (...confirmed: ({ from?: string } | undefined)[]) => Promise.all(confirmed.map(async (words) => (await answer(phone, "phone", [{
    place: first, ...(words ? { confirmation: phoneConfirmed(phone, at.artifactId, { id: first.decisionId.slice("lock ".length), ...words, to: first.wording! }) } : {})
  }], "rejected")).reason!));
  // Not confirmed, and confirmed for other words in the same place.
  for (const reason of await refused(undefined, { from: "5 minutes" })) assert.match(reason, /needs Face ID/);
  assert.match((await refused({}))[0]!, /older version of the app/, "a phone app that knows no requests about a piece");
  assert.equal((await server()).version, 1);
  await allowOnPhone(first);
  assert.deepEqual(await settled(2), [LOCKED.replace("one action", "two steps"), undefined]);
  await rewrite(h.hubDb, "two steps", "six steps");
  const [text, restored] = await settled(2);
  assert.equal(text, LOCKED.replace("one action", "two steps"), "written around the app: put back");
  assert.ok(restored);
});

test("her computer, off meanwhile, follows a change of words that were written another way by then", async (t) => {
  const { h, at, ask, allowOnPhone, tool, file, restart, phone } = await asking(t, "# Steps\n\n1. Start\n2. Foo bar\n\nThe end.", "Foo bar");
  const agreed = file.text;
  assert.ok((await tool(APP_ARTIFACT_REVISE_TOOL, { baseVersion: 1, edits: [{ oldText: "1. Start\n2.", newText: "1. Start\n2. New one\n3." }] })).ok);
  await until(() => h.desktopArtifacts.read("user", at), (read) => read.ok && read.value.summary.headVersion === 2);
  const place = await ask("3. Foo bar", "3. Foo baz");
  await allowOnPhone(place);
  file.text = agreed;
  const app = restart();
  await app.check();
  const now = await until(app.read, (current) => current.version.version === 3);
  assert.match(now.version.content, /3\. Foo baz/);
  assert.equal(now.summary.restored, undefined);
  // What the phone signed for a piece lets no other text through as all of the locked one.
  const [asked, whole] = [{ id: "a", from: "old", to: "new" }, { id: "a", to: JSON.stringify(["old", "new"]) }];
  const signed = phoneConfirmed(phone, at.artifactId, asked);
  assert.deepEqual([asked, whole].map((change) => isConfirmedOnPhone(signed, phone.publicKeyDerBase64, at.artifactId, change)), [true, false]);
});

test("a part of the locked text is unlocked while requests stand: what was asked about it goes, the rest stays asked and is made, whatever this computer heard", async (t) => {
  const { h, at, tool, read, ask, answer, allowOnPhone, server, outcomesOf, settled, onServer } = await asking(t);
  const [gone, stays] = [await ask("one action", "two steps"), await ask("5 minutes", "10 minutes")];
  const { version: { versionEventId, content } } = await read();
  const from = documentWords(content).text.indexOf("Saved in");
  const { link } = h.desktopArtifacts as unknown as { link: ArtifactServerLink };
  const write = link.write.bind(link);
  link.write = async (op, waitMs) => { await write(op, waitMs); return { status: "unconfirmed", reason: "The answer was lost." }; };
  assert.ok(!(await h.desktopArtifacts.unlock("user", { ...at, versionEventId, from, to: from + "Saved in one action".length })).ok);
  link.write = write;
  const [left, ...more] = (await onServer()).record.locks!;
  assert.deepEqual([left.passage.quote, left.asks?.map((one) => one.from), more], [LOCKED.slice("Saved in one action".length), ["5 minutes"], []]);
  await until(() => tool(APP_ARTIFACT_READ_TOOL, {}), (seen) => seen.ok && seen.value.lockedTextRequests?.map(({ oldText }) => oldText).join() === "5 minutes");
  // The part that stays has another id here than on the server, which changes it meanwhile.
  await allowOnPhone(stays);
  const text = LOCKED.replace("5 minutes", "10 minutes");
  assert.deepEqual(await settled(2), [text, undefined]);
  assert.match(JSON.stringify(await outcomesOf(await answer(h.desktopIdentity, "owner", [{ place: gone }]))), /nobody asks for it any more/);
  assert.deepEqual([(await server()).version, (await server()).text], [2, text]);
});

test("she unlocks a part of a text that begins as another one did before its change: that change is not taken for one of this text", async (t) => {
  const { h, at, tool, read, ask, allowOnPhone, settled } = await asking(t, "# Waiting\n\nWait 5 minutes at the door.\n\nThen call.", "Wait 5 minutes at the door.");
  await allowOnPhone(await ask("5 minutes", "10 minutes"));
  await settled(2);
  assert.ok((await tool(APP_ARTIFACT_REVISE_TOOL, { baseVersion: 2, edits: [{ oldText: "Then call.", newText: "Wait 5 minutes at the desk." }] })).ok);
  await settled(3);
  const { version: { versionEventId, content } } = await read();
  const { text } = documentWords(content);
  const on = (words: string) => ({ ...at, versionEventId, from: text.indexOf(words), to: text.indexOf(words) + words.length });
  assert.ok((await h.desktopArtifacts.lock("user", on("Wait 5 minutes at the desk."))).ok);
  await settled(3);
  assert.ok((await h.desktopArtifacts.unlock("user", on("at the desk."))).ok);
  assert.deepEqual(await settled(3), ["Wait 10 minutes at the door.", undefined]);
  assert.deepEqual((await read()).locks?.map(({ passage }) => passage.quote), ["Wait 10 minutes at the door.", "Wait 5 minutes"]);
});

test("a member hears of a change also from an answer that came after the one that let it through", async () => {
  const kept = { metadata: { comments: [{ id: "c", to: "drew-id", text: KEEP_LOCKED_TEXT, createdAt: "", place: { kind: "decision", artifactId: "p", name: "Plan", version: 1, decisionId: "lock a", question: "", wording: "new", replaces: "old", option: { label: KEEP_LOCKED_TEXT } } }] } };
  const message = { id: "m", ...kept } as unknown as ChatMessage;
  const stored = { ...message, metadata: { ...message.metadata, lockedChanges: { c: { version: 4 } } } } as ChatMessage;
  await takeLockedChangeOutcomes(chat, message, 7, {}, { conversationMessageById: async () => stored });
  assert.deepEqual(message.metadata?.lockedChanges, { c: { version: 4 } });
});

test("a change that cannot be made is said to her in the chat and to the member, and leaves the paper as it is", async (t) => {
  const { h, at, ask, allowHere, allowOnPhone, server, outcomesOf, tool } = await asking(t);
  const gone = await ask("one action", "two steps");
  const requestId = gone.decisionId.slice("lock ".length);
  assert.ok((await tool(APP_ARTIFACT_REQUEST_CHANGE_TOOL, { withdraw: true, requestId })).ok);
  const late = await allowOnPhone(gone);
  assert.deepEqual(await outcomesOf(late), [{ problem: "nobody asks for it any more" }]);
  const now = await server();
  assert.deepEqual([now.version, now.text], [1, LOCKED]);
  assert.match(now.lines.at(-1)!, /^The change of locked text allowed in \[Plan\]\(#artifact:[^)]+\) was not made: nobody asks for it any more\.$/);

  const archived = await ask("5 minutes", "6 minutes");
  assert.ok((await h.desktopArtifacts.setArchived("user", { ...at, archived: true })).ok);
  const shut = await allowHere([archived]);
  assert.deepEqual(await outcomesOf(shut), [{ problem: "the paper takes no changes now" }]);
});

test("a server from before requests about pieces is asked about all of the locked text", async () => {
  const asked: object[] = [];
  const older = {
    read: async () => { throw new Error("not read"); },
    // As the released one answers: it looks for the locked text by its id first.
    askLockedChange: async (_member: string, request: { lockId: string; to?: string }) => {
      asked.push(request);
      if (request.to) return { ok: true, value: {} };
      return { ok: false, error: { code: "invalid_request", message: request.lockId
        ? "Pass newText: the whole locked text as it would read after the change. To ask no more, pass withdraw: true."
        : '"Plan" has no locked text with the id "". Read it again: lockedText names each with its id.' } };
    }
  } as never;
  const paper = { conversationId: chat, artifactId: randomUUID() };
  for (const named of [{}, { lockedTextId: "L" }]) {
    const piece = await askedChangeFromTool(older, "drew", paper, { ...named, oldText: "one", newText: "two" });
    assert.match(piece.ok ? "" : piece.error.message, /server is older[\s\S]*pass lockedTextId[\s\S]*make the change yourself/);
  }
  assert.ok((await askedChangeFromTool(older, "drew", paper, { lockedTextId: "L", newText: "All of it, with two." })).ok);
  assert.deepEqual(asked.at(-1), { ...paper, lockId: "L", to: "All of it, with two.", why: undefined });
});
