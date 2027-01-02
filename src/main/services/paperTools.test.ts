import assert from "node:assert/strict";
import test from "node:test";
import { documentWords } from "../../shared/documentWords";
import { createArtifactToolDispatcher } from "../appToolWiring";
import { CONVERSATION_ID, expectOk, harness, SQLITE_EXECUTABLE } from "./artifacts/test/artifactFixtures";
import { ArtifactStore } from "./artifactStore";
import { unsentAnswersNote } from "./chat/turns/unsentAnswersNote";
import { runCommand } from "./command";

type Answer = { ok: boolean; error?: { code: string; message: string }; value?: Record<string, unknown> & { summary: Record<string, unknown> & { id: string }; version: { versionEventId: string; content?: string; version?: number } } };
const DAY = "```decision\nid: day\nquestion: Which day?\noption: Friday | Soon\noption: Saturday | Later\n```";
const PLAN = `# Plan\n\nSaved in one action.\n\n## Steps\n\nIt takes 5 minutes, or 5 days.\n\n${DAY}\n\n## Costs\n\nNone so far.\n\n![chart](chart.png)`;

/** What a member gets from its tools, over the rules of papers themselves. */
async function tools(t: test.TestContext, content = PLAN, more: Record<string, unknown> = {}) {
  const h = await harness();
  t.after(h.cleanup);
  const dispatch = createArtifactToolDispatcher(h.service as never);
  const call = async (tool: string, args: Record<string, unknown> = {}, member = "gera") => await dispatch(member, CONVERSATION_ID, `app_paper_${tool}`, args) as Answer;
  // As the members' client writes it: into a Draft.
  const created = expectOk(await h.service.create("gera", { conversationId: CONVERSATION_ID, name: "Plan", content, draft: true, ...more }));
  const at = { artifactId: created.summary.id };
  const lock = async (words: string) => {
    const read = (await call("read", at)).value!;
    const from = documentWords(read.version.content!).text.indexOf(words);
    expectOk(await h.service.lock("user", { conversationId: CONVERSATION_ID, ...at, versionEventId: read.version.versionEventId, from, to: from + words.length }));
  };
  return { h, call, at, lock };
}

test("a read says where the paper stands and what keeps its Draft from being published, and gives a Draft no number", async (t) => {
  const { h, call, at } = await tools(t);
  const { summary, version, canPublish, blockedBy, missingPictures } = (await call("read", at)).value! as Record<string, unknown> & Answer["value"] & {};
  assert.deepEqual([summary.status, "headVersion" in summary, "version" in version, canPublish], ["Draft", false, false, false]);
  assert.deepEqual(blockedBy, ['User has not answered the question "Which day?"', 'the text shows the picture "chart.png", and the paper does not have it']);
  assert.deepEqual((missingPictures as { names: string[] }).names, ["chart.png"]);
  expectOk(await h.service.answerDecision("user", { conversationId: CONVERSATION_ID, ...at, decisionId: "day", question: "Which day?", answer: { option: "Friday" } }));
  const picked = (await call("read", at)).value!;
  assert.deepEqual((picked.decisions as Record<string, unknown>[]).map(({ state, answer, sent }) => [state, answer, sent]), [["decided", "Friday", false]]);
  const [listed] = (await call("list")).value as unknown as Record<string, unknown>[];
  assert.deepEqual([listed.status, listed.answersNotSentYet, "paper" in listed], ["Draft", 1, false]);
  const refused = await call("publish", { ...at, note: "As agreed" });
  assert.match(refused.error!.message, /still choosing.*"Which day\?"/);
});

test("a part comes with its own locked text, questions and pictures alone, and can be changed at once by its identity", async (t) => {
  const { call, at, lock } = await tools(t);
  await lock("one action");
  await lock("5 minutes");
  const steps = (await call("read", { ...at, section: "Steps" })).value!;
  const [part] = steps.parts as { text: string; under: string; line: number }[];
  assert.deepEqual([part.under, part.line, steps.version.content, (steps.lockedText as { text: string }[]).map(({ text }) => text)], ["Plan > Steps", 5, undefined, ["5 minutes"]]);
  assert.deepEqual([(steps.decisions as { id: string }[]).map(({ id }) => id), steps.missingPictures, steps.canPublish], [["day"], undefined, false]);
  const costs = (await call("read", { ...at, words: "none so far" })).value!;
  assert.deepEqual([costs.lockedText, costs.decisions, (costs.missingPictures as { names: string[] }).names], [undefined, undefined, ["chart.png"]]);
  const outline = (await call("read", { ...at, outline: true })).value!;
  assert.deepEqual((outline.outline as { title: string }[]).map(({ title }) => title), ["Plan", "Steps", "Costs"]);
  assert.equal(outline.version.content, undefined);
  assert.match((await call("read", { ...at, section: "Steps", words: "x" })).error!.message, /one part at a time/);
  assert.match((await call("read", { ...at, section: "Risks" })).error!.message, /No heading reads/);

  const changed = await call("revise", { ...at, baseVersionEventId: costs.version.versionEventId, edits: [{ oldText: "None so far.", newText: "Ten." }] });
  assert.ok(changed.ok, changed.error?.message);
  assert.deepEqual([changed.value!.version.content, changed.value!.files], [undefined, undefined]);
  const late = await call("revise", { ...at, baseVersionEventId: costs.version.versionEventId, edits: [{ oldText: "None so far.", newText: "Two." }] });
  assert.equal(late.error?.code, "stale_version");
});

test("one call asks about several places of locked text, each a request of its own; one that cannot be asked, and none is", async (t) => {
  const { h, call, at, lock } = await tools(t);
  await lock("one action");
  await lock("It takes 5 minutes, or 5 days.");
  const requests = async () => ((await call("read", at)).value!.lockedTextRequests as { requestId: string; newText: string }[] | undefined) ?? [];
  const wrong = await call("request_change", { ...at, edits: [
    { oldText: "one action", newText: "two steps" }, { oldText: "None so far", newText: "Ten" }, { oldText: "gone", newText: "x" }, { oldText: "takes 5 minutes", newText: "takes 6 minutes" }, { oldText: "5 minutes,", newText: "7 minutes," }
  ] });
  assert.match(wrong.error!.message, /^Nothing was asked[\s\S]*- Edit 2: .*is not locked[\s\S]*- Edit 3: .*is not in the text[\s\S]*- Edits 4 and 5 change the same text/);
  assert.deepEqual(await requests(), []);
  const asked = await call("request_change", { ...at, reason: "It grew.", edits: [{ oldText: "one action", newText: "two steps" }, { oldText: "5 minutes", newText: "6 minutes" }, { oldText: "5 days", newText: "6 days", reason: "Slow." }] });
  const made = asked.value!.requests as { requestId: string; newText: string }[];
  assert.deepEqual([made.map(({ newText }) => newText), "files" in asked.value!, asked.value!.status], [["two steps", "6 minutes", "6 days"], false, "Draft"]);
  assert.deepEqual((await requests()).map(({ requestId }) => requestId).sort(), made.map(({ requestId }) => requestId).sort());
  // One is withdrawn, the others wait as they did.
  assert.ok((await call("request_change", { ...at, withdraw: true, requestId: made[1]!.requestId })).ok);
  assert.deepEqual((await requests()).map(({ newText }) => newText), ["two steps", "6 days"]);
  const again = await call("request_change", { ...at, oldText: "one action", newText: "three steps" });
  assert.equal((again.value!.requests as unknown[]).length, 1);
  assert.deepEqual((await requests()).map(({ newText }) => newText).sort(), ["6 days", "three steps"]);
  assert.match((await call("request_change", { ...at, oldText: "one action", newText: "x", edits: [] })).error!.message, /not both/);
  assert.equal(h.notes.filter((note) => note.includes("asks")).length, 0);
});

test("published, a paper is named by its number again, and the pictures of earlier texts are only counted", async (t) => {
  const { h, call, at } = await tools(t, "Look ![a](a.png)");
  const add = (filename: string) => h.service.addFile("gera", { conversationId: CONVERSATION_ID, ...at, draft: true, file: {
    id: `f-${filename}`, filename, mimeType: "image/png", sizeBytes: 9, storageKey: "attachments/11111111-1111-4111-8111-111111111111.png", createdAt: "2026-12-31T00:00:00.000Z" } });
  for (const name of ["a.png", "b.png"]) expectOk(await add(name));
  const v1 = await call("publish", { ...at, note: "As agreed" });
  assert.deepEqual([v1.value!.summary.status, v1.value!.version.version], ["Published", 1]);
  const { versionEventId } = (await call("read", at)).value!.version;
  const v2 = await call("revise", { ...at, baseVersionEventId: versionEventId, content: "Look ![b](b.png)", publish: true, note: "Another picture" });
  assert.deepEqual([v2.value!.summary.status, v2.value!.version.version], ["Published", 2]);
  const { files, picturesOnlyInEarlierTexts } = (await call("read", at)).value!;
  assert.deepEqual([(files as { name: string }[]).map(({ name }) => name), picturesOnlyInEarlierTexts], [["b.png"], 1]);
  assert.match((await call("publish", { ...at, note: "As agreed" })).error?.message ?? "published again", /published again|has no Draft/);
});

test("papers of before statuses: one with an open question is a Draft, any other is out and signed as it was", async (t) => {
  const { h } = await tools(t, "Nothing.");
  const service = h.service;
  const old = async (name: string, content: string, requiredSigners: string[] = []) => expectOk(await service.create("gera", { conversationId: CONVERSATION_ID, name, content, requiredSigners })).summary.id;
  const [asks, signed, plain, unasked, alone, members] = [await old("Asks", `Meet.\n\n${DAY}`, ["user"]), await old("Signed", "Meet.", ["user"]), await old("Plain", "Meet."), await old("Unasked", "Meet."),
    await old("Her alone", "Meet.", ["gera", "user"]), await old("The member alone", "Meet.", ["gera", "user"])];
  expectOk(await service.sign("gera", { conversationId: CONVERSATION_ID, artifactId: members }));
  for (const artifactId of [signed, unasked, alone]) expectOk(await service.sign("user", { conversationId: CONVERSATION_ID, artifactId }));
  await runCommand(SQLITE_EXECUTABLE, ["-bail", h.dbPath], { input: `update artifacts set paper_json = null; update artifacts set required_signers_json = '[]' where id = '${unasked}';`, primeLoginShellEnv: false });
  // The server's own store; a device's copy takes the server's word instead.
  const store = new ArtifactStore(`${h.dbPath}`, SQLITE_EXECUTABLE, undefined, true);
  await store.init();
  const stands = async (id: string) => { const { paper } = (await store.getById(id))!; return [paper?.head, paper?.signable]; };
  assert.deepEqual([await stands(asks), await stands(signed), await stands(plain)], [["draft", true], ["published", true], ["published", false]]);
  const shown = async (artifactId: string) => { const { paper, approval } = expectOk(await service.read("user", { conversationId: CONVERSATION_ID, artifactId })).summary; return [paper?.status, approval.signedCurrent.length, approval.requiredSigners.length]; };
  for (const artifactId of [signed, unasked, alone]) assert.deepEqual(await shown(artifactId), ["signed", 1, 1]);
  assert.deepEqual(await shown(members), ["published", 1, 2]);
});

test("a member that signed is told to ask the User for her signature, unless she signed, is asked already or signs nothing", async (t) => {
  const { call } = await tools(t, "Nothing.");
  const signed = async (more: Record<string, unknown>, member = "gera") => {
    const { summary } = (await call("create", { name: `Meeting ${JSON.stringify(more)}${member}`, content: "Friday.", publish: true, note: "Friday", ...more })).value!;
    return { at: { artifactId: summary.id }, next: ((await call("sign", { artifactId: summary.id }, member)).value as { next?: string }).next };
  };
  const both = await signed({ signable: true });
  assert.match(both.next ?? "", /app_paper_request_signature/);
  assert.ok((await call("request_signature", both.at)).ok);
  assert.equal(((await call("sign", both.at)).value as { next?: string }).next, undefined, "she has the card");
  const members = await signed({ requiredSigners: ["gera", "codex"] });
  assert.equal(members.next, undefined, "signed by members alone");
  const added = await call("set_access", { ...members.at, requiredSigners: ["gera", "codex", "user"] });
  assert.match((added.value as { next?: string }).next ?? "", /app_paper_request_signature/, "she is a signer now");
});

test("a message User writes while her answers are not sent says which paper holds them", async (t) => {
  const { h, at } = await tools(t);
  const note = (message: object = {}) => unsentAnswersNote(h.service as never, { id: CONVERSATION_ID }, { id: "gera" } as never, { role: "user", content: "Can all come that day?", ...message } as never);
  assert.equal(await note(), undefined, "she has picked nothing");
  expectOk(await h.service.answerDecision("user", { conversationId: CONVERSATION_ID, ...at, decisionId: "day", question: "Which day?", answer: { option: "Friday" } }));
  const named = await note();
  assert.ok([at.artifactId, '"Which day?" → "Friday"'].every((words) => named?.includes(words)), named);
  assert.deepEqual([await note({ role: "participant" }), await note({ metadata: { comments: [{ place: { kind: "artifact", ...at } }] } })], [undefined, undefined], "another member's words, and what she sends from the paper itself");
  assert.ok(await note({ metadata: { comments: [{ place: { kind: "file", path: "a.ts" } }] } }), "a comment on a file says nothing of the paper");
});
