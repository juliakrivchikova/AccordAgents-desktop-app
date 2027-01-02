import assert from "node:assert/strict";
import test from "node:test";
import type { HubFeedResponse, HubOp } from "../shared/hubOps";
import type { ArtifactDecision, LocksBefore } from "../shared/types";
import { phoneConfirmed } from "../main/services/artifacts/test/phoneConfirmed";
import { PaperNotices } from "./paperNotices";
import { answerOf, artifactOp, createChat, hub, id, type Identity, userMessage } from "./hubOps/test/hubOpsFixtures";

test("documents: a stale revision is refused with the current version, and a signature stays bound to the version it was made on", async (t) => {
  const h = await hub(t);
  const chat = id("chat");
  await h.write(h.owner, createChat(chat));
  const created = answerOf(await h.write(h.owner, artifactOp("artifact.create", chat, "user", { name: "Spec", content: "One", requiredSigners: ["box"], contributors: ["box"] })));
  assert.equal(created.ok, true, JSON.stringify(created));
  const artifactId = created.value!.summary!.id;
  const v1 = created.value!.version!;
  // The machine's member signs v1, bound to its identity and body.
  const signed = await h.write(h.machine, artifactOp("artifact.sign", chat, "box", { artifactId, version: 1, versionEventId: v1.versionEventId, contentHash: v1.contentHash }));
  assert.equal(signed.body.results[0].status, "accepted");
  assert.equal(answerOf(signed).value!.summary === undefined, true, "a signature answers with the summary itself");
  assert.equal((answerOf(signed).value as unknown as { approval: { state: string } }).approval.state, "approved");
  const v2 = answerOf(await h.write(h.owner, artifactOp("artifact.revise", chat, "user", { artifactId, baseVersion: 1, content: "Two" }))).value!;
  assert.equal(v2.summary!.headVersion, 2);
  assert.equal(v2.summary!.approval.state, "unsigned", "a new version starts unsigned");
  // A revision on a base that moved is refused, carrying the current version.
  const stale = await h.write(h.machine, artifactOp("artifact.revise", chat, "box", { artifactId, baseVersion: 1, content: "Late" }));
  assert.equal(stale.body.results[0].status, "rejected");
  assert.equal(answerOf(stale).error?.code, "stale_version");
  assert.equal(answerOf(stale).error?.currentVersion, 2);
  assert.equal(answerOf(stale).error?.current?.content, "Two");
  // A signature naming v1's identity for "the current version" is refused.
  const mismatched = await h.write(h.machine, artifactOp("artifact.sign", chat, "box", { artifactId, versionEventId: v1.versionEventId, contentHash: v1.contentHash }));
  assert.equal(answerOf(mismatched).error?.code, "stale_version");
  // What the server holds: v1 keeps its signature, v2 has none.
  const state = await h.call<{ artifact: { signatures: Array<{ versionEventId: string; signer: string }>; projection: Array<{ version: number; versionEventId: string }> } }>(
    h.machine, "GET", `/v3/artifact?artifactId=${artifactId}`);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body.artifact.signatures.map((row) => [row.signer, row.versionEventId]), [["box", v1.versionEventId]]);
  assert.deepEqual(state.body.artifact.projection.map((row) => row.version), [1, 2]);
  const body = await h.call<{ revision: { content: string; contentHash: string } }>(h.machine, "GET", `/v3/artifact?artifactId=${artifactId}&revision=${v1.versionEventId}`);
  assert.equal(body.body.revision.content, "One");
  assert.equal(body.body.revision.contentHash, v1.contentHash);
  // A document the server does not have is said so in an answer (a device
  // never takes a failed request to mean a document is gone).
  const missing = await h.call<{ artifact?: unknown; head: number }>(h.machine, "GET", `/v3/artifact?artifactId=missing-document`);
  assert.equal(missing.status, 200);
  assert.equal(missing.body.artifact, undefined);
  const listed = await h.call<{ artifacts: Array<{ record: { id: string } }> }>(h.phone, "GET", `/v3/artifacts?conversationId=${chat}`);
  assert.deepEqual(listed.body.artifacts.map((item) => item.record.id), [artifactId]);
});

test("documents: who may act is the server's to decide — the User from her devices, a member only from the device it runs on", async (t) => {
  const h = await hub(t);
  const chat = id("chat");
  await h.write(h.owner, createChat(chat));
  const cases: Array<[string, Identity, string, string]> = [
    ["the machine as the User", h.machine, "user", "rejected"],
    ["the machine for a member of the computer", h.machine, "desk", "rejected"],
    ["the computer for a member of the machine", h.owner, "box", "rejected"],
    ["the machine for its own member", h.machine, "box", "accepted"],
    ["the computer for its own member", h.owner, "desk", "accepted"],
    ["the phone as the User", h.phone, "user", "accepted"]
  ];
  for (const [label, device, actor, expected] of cases) {
    const result = await h.write(device, artifactOp("artifact.create", chat, actor, { name: `Doc ${label}`, content: "x" }));
    assert.equal(result.body.results[0].status, expected, label);
    if (expected === "rejected") assert.equal(answerOf(result).error?.code, "access_denied", label);
  }
  // A request naming another chat, or holding a NUL, is not read at all.
  const crossed = await h.write(h.owner, { opId: id("op"), kind: "artifact.create", conversationId: chat, actor: "user",
    request: { conversationId: "another-chat", name: "x", content: "x" } } as unknown as HubOp);
  assert.match((crossed.body.results[0] as { reason: string }).reason, /another chat/);
  const nul = await h.write(h.owner, artifactOp("artifact.create", chat, "user", { name: "x", content: "a\u0000b" }));
  assert.match((nul.body.results[0] as { reason: string }).reason, /NUL/);
});

test("documents: the computer's one-time move keeps every row as it was; a body that does not match its hash is refused, and a second move changes nothing", async (t) => {
  const h = await hub(t);
  const chat = id("chat");
  await h.write(h.owner, createChat(chat));
  const at = new Date().toISOString();
  const record = { id: "moved-plan", conversationId: chat, name: "Moved", owner: "user", contributors: [], requiredSigners: ["desk"], labels: [],
    lifecycle: "published", allowedDraftAuthors: [], requiredDraftAuthors: [], audiencePolicyByAuthor: {}, draftRosterRevision: 0, headVersion: 1,
    createdAt: at, updatedAt: at };
  const { createHash } = await import("node:crypto");
  const hash = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
  const rows = {
    artifacts: [record],
    revisions: [
      { artifactId: "moved-plan", versionEventId: "rev-1", originalVersion: 1, contentHash: hash("Body"), content: "Body", author: "user", createdAt: at },
      { artifactId: "moved-plan", versionEventId: "rev-bad", originalVersion: 2, baseVersionEventId: "rev-1", contentHash: hash("Promised"), content: "Different", author: "user", createdAt: at }
    ],
    projection: [{ artifactId: "moved-plan", version: 1, versionEventId: "rev-1" }],
    signatures: [{ artifactId: "moved-plan", versionEventId: "rev-1", contentHash: hash("Body"), signer: "desk", signedAt: at }]
  };
  const byMachine = await h.write(h.machine, { opId: id("op"), kind: "artifact.import", conversationId: chat, rows } as unknown as HubOp);
  assert.equal(byMachine.body.results[0].status, "rejected", "only the computer that held the documents moves them");
  const moved = await h.write(h.owner, { opId: id("op"), kind: "artifact.import", conversationId: chat, rows } as unknown as HubOp);
  assert.equal(moved.body.results[0].status, "accepted");
  assert.deepEqual((answerOf(moved).value as { refused: string[] }).refused.length, 1, "the revision whose body does not match is refused");
  const state = (await h.call<{ artifact: { record: { name: string }; revisions: Array<{ versionEventId: string }>; signatures: Array<{ signer: string }> } }>(
    h.owner, "GET", "/v3/artifact?artifactId=moved-plan")).body.artifact;
  assert.equal(state.record.name, "Moved");
  assert.deepEqual(state.revisions.map((revision) => revision.versionEventId), ["rev-1"]);
  assert.deepEqual(state.signatures.map((signature) => signature.signer), ["desk"]);
  const head = (await h.call<HubFeedResponse>(h.owner, "GET", "/v3/feed?after=0")).body.head;
  const feed = (await h.call<HubFeedResponse>(h.owner, "GET", "/v3/feed?after=0")).body.entries.filter((entry) => entry.effect.kind === "artifact.import");
  assert.deepEqual(feed.map((entry) => (entry.effect as { artifactIds: string[] }).artifactIds), [["moved-plan"]]);
  // A second move of the same rows keeps what the server holds.
  const again = await h.write(h.owner, { opId: id("op"), kind: "artifact.import", conversationId: chat, rows: { ...rows, artifacts: [{ ...record, name: "Renamed meanwhile" }] } } as unknown as HubOp);
  assert.equal(again.body.results[0].status, "accepted");
  assert.equal((await h.call<{ artifact: { record: { name: string } } }>(h.owner, "GET", "/v3/artifact?artifactId=moved-plan")).body.artifact.record.name, "Moved");
  assert.ok((await h.call<HubFeedResponse>(h.owner, "GET", "/v3/feed?after=0")).body.head >= head);
});

test("documents: a chat deleted on the server takes its documents with it, and no late write brings them back", async (t) => {
  const h = await hub(t);
  const chat = id("chat");
  await h.write(h.owner, createChat(chat));
  const created = answerOf(await h.write(h.owner, artifactOp("artifact.create", chat, "user", { name: "Doomed", content: "x" })));
  const artifactId = created.value!.summary!.id;
  assert.equal((await h.write(h.owner, { opId: id("op"), kind: "conversation.delete", conversationId: chat })).body.results[0].status, "accepted");
  assert.equal((await h.call<{ artifact?: unknown }>(h.owner, "GET", `/v3/artifact?artifactId=${artifactId}`)).body.artifact, undefined);
  const late = await h.write(h.machine, artifactOp("artifact.create", chat, "box", { name: "Late", content: "x" }));
  assert.equal(late.body.results[0].status, "rejected");
  assert.deepEqual((await h.call<{ artifacts: unknown[] }>(h.owner, "GET", `/v3/artifacts?conversationId=${chat}`)).body.artifacts, []);
});

test("documents: a message of the User answers a paper's questions in its own commit, and taking it back leaves them picked and not sent", async (t) => {
  const h = await hub(t);
  const chat = id("chat");
  await h.write(h.owner, createChat(chat));
  const card = "```decision\nid: format\nquestion: Which format?\noption: Markdown\noption: HTML\n```";
  const paper = answerOf(await h.write(h.machine, artifactOp("artifact.create", chat, "box", { name: "Plan", content: `Saved.\n\n${card}` }))).value!.summary!;
  assert.equal(paper.openDecisions, 1);
  // What a phone is told with the chat's page (hubPhone.ts).
  const waiting = () => h.ops.artifacts.store.openDecisions(chat);
  assert.deepEqual(await waiting(), [{ artifactId: paper.id, version: 1, open: 1 }]);
  const decisions = async () => (await h.call<{ artifact: { record: { decisions?: ArtifactDecision[] } } }>(h.machine, "GET", `/v3/artifact?artifactId=${paper.id}`)).body.artifact.record.decisions;
  const answer = (device: Identity, option: string, question = "Which format?") => {
    const message = userMessage(id("answer"), option);
    const place = { kind: "decision" as const, artifactId: paper.id, name: "Plan", version: 1, decisionId: "format", question, option: { label: option } };
    message.metadata = { ...message.metadata, comments: [{ id: id("comment"), to: "box-id", text: option, createdAt: "2026-12-30T09:14:00.000Z", place }] };
    return h.write(device, { opId: id("op"), kind: "message.create", conversationId: chat, message } as HubOp).then((written) => ({ written, messageId: message.id }));
  };
  const made = (option: string, messageId: string) => [{ id: "format", question: "Which format?", answer: { option, at: "2026-12-30T09:14:00.000Z", messageId } }];
  const first = await answer(h.phone, "Markdown");
  assert.equal(first.written.body.results[0].status, "accepted");
  assert.deepEqual(await decisions(), made("Markdown", first.messageId));
  assert.deepEqual(await waiting(), []);
  // Every device is told to read the paper again, right after the message.
  const fed = await h.call<HubFeedResponse>(h.machine, "GET", "/v3/feed?after=0&wait=0");
  assert.deepEqual(fed.body.entries.slice(-2).map(({ effect }) => effect.kind), ["message.create", "artifact.import"]);
  // The User changes her mind; the member cannot, nor with a text of its own.
  const revise = async (content: string) => {
    const { versionEventId } = (await h.ops.artifacts.store.getVersion(paper.id, 1))!;
    return answerOf(await h.write(h.machine, artifactOp("artifact.revise", chat, "box", { artifactId: paper.id, baseVersion: 1, baseVersionEventId: versionEventId, draft: true, content })));
  };
  const second = await answer(h.owner, "HTML");
  assert.deepEqual(await decisions(), made("HTML", second.messageId));
  await answer(h.machine, "Markdown");
  const revised = await revise(`Kept.\n\n${card.replace("HTML", "PDF")}`);
  assert.equal(revised.error?.code, "decision_made");
  assert.match(revised.error?.message ?? "", /"Which format\?"/);
  // An answer to a question asked otherwise by now reaches its member and leaves the paper as it is.
  assert.equal((await answer(h.owner, "Markdown", "Which one?")).written.body.results[0].status, "accepted");
  assert.deepEqual(await decisions(), made("HTML", second.messageId));
  const remove = (messageId: string) => h.write(h.owner, { opId: id("op"), kind: "message.remove", conversationId: chat, messageId } as HubOp);
  await remove(second.messageId);
  const unsent = { option: "HTML", at: "2026-12-30T09:14:00.000Z", messageId: "", unsent: true };
  assert.deepEqual(await decisions(), [{ id: "format", question: "Which format?", answer: unsent, sent: made("Markdown", first.messageId)[0]!.answer }], "her member knows the answer before it");
  await remove(first.messageId);
  assert.deepEqual(await decisions(), [{ id: "format", question: "Which format?", answer: unsent }]);
  // A question is the member's to take out, and another one to ask.
  const replaced = await revise(`Kept.\n\n${card.replace("format", "file").replace("HTML", "PDF")}`);
  assert.deepEqual([replaced.value!.summary!.openDecisions, replaced.value!.summary!.paper?.removed?.map(({ id: gone, answer: said }) => [gone, said])], [1, [["format", "HTML"]]]);
});

test("documents: from a phone, locked text is let change only with the phone's word that it was the User", async (t) => {
  const h = await hub(t);
  const chat = id("chat");
  await h.write(h.owner, createChat(chat));
  const head = async () => (await h.ops.artifacts.store.heldHeads([artifactId]))[0];
  const created = answerOf(await h.write(h.machine, artifactOp("artifact.create", chat, "box", { name: "Plan", content: "One action." }))).value!;
  const artifactId = created.summary!.id;
  await h.write(h.owner, artifactOp("artifact.lock", chat, "user", { artifactId, versionEventId: created.version!.versionEventId, from: 0, to: 11 }));
  await h.write(h.machine, artifactOp("artifact.ask", chat, "box", { artifactId, lockId: (await head()).record.locks![0].id, to: "Two steps." }));
  assert.deepEqual(await h.ops.artifacts.store.openDecisions(chat), [{ artifactId, version: 2, open: 1 }], "a phone counts it, in the Draft");
  const now = async () => { const { record: { decisions, locks } } = await head(); return { asked: locks![0].asked!, decisionId: decisions![0].id, question: decisions![0].question }; };
  let { asked, decisionId, question } = await now();
  const answer = async (device: Identity, label: string, confirmation?: unknown) => {
    const message = userMessage(id("answer"), label);
    const place = { kind: "decision", artifactId, name: "Plan", version: 1, decisionId, question, option: { label }, wording: asked.to };
    message.metadata = { ...message.metadata, comments: [{ id: id("comment"), to: "box-id", text: label, createdAt: "2026-12-31T01:00:00.000Z", place, confirmation }] } as never;
    const [{ status }] = (await h.write(device, { opId: id("op"), kind: "message.create", conversationId: chat, message } as HubOp)).body.results;
    return [status, (await head()).record.decisions?.[0]?.answer?.option];
  };
  const allow = "Allow this change";
  const wrong = [
    undefined, phoneConfirmed(h.phone, artifactId, { ...asked, to: "Three." }), phoneConfirmed(h.phone, artifactId, asked, { flags: 1 }),
    phoneConfirmed(h.phone, artifactId, asked, { challenge: "another" }), { ...phoneConfirmed(h.machine, artifactId, asked), deviceId: h.phone.originId }
  ];
  for (const confirmation of wrong) assert.deepEqual(await answer(h.phone, allow, confirmation), ["rejected", undefined]);
  assert.deepEqual(await answer(h.phone, "Keep as it is"), ["accepted", undefined]);
  assert.deepEqual([(await head()).record.headVersion, (await head()).record.locks![0].asked], [1, undefined], "the request is over, and the Draft it stood in is gone");
  await h.write(h.machine, artifactOp("artifact.ask", chat, "box", { artifactId, lockId: (await head()).record.locks![0].id, to: "Two more steps." }));
  ({ asked, decisionId, question } = await now());
  assert.deepEqual(await answer(h.phone, allow, phoneConfirmed(h.phone, artifactId, asked)), ["accepted", allow]);
});

test("documents: a member whose request goes with the lock is told at once, once, unless the User had answered it with a no", async (t) => {
  const h = await hub(t);
  const chat = id("chat");
  await h.write(h.owner, createChat(chat));
  const notices = new PaperNotices(h.ops, h.storage.hubOps(), () => undefined);
  const told: Promise<void>[] = [];
  let stopped = false;
  h.ops.onApplied(({ entry }) => void (stopped || told.push(notices.applied(entry))));
  const created = answerOf(await h.write(h.machine, artifactOp("artifact.create", chat, "box", { name: "Plan", content: "One action. Two steps." }))).value!;
  const artifactId = created.summary!.id;
  const at = { artifactId, versionEventId: created.version!.versionEventId };
  const head = async () => (await h.ops.artifacts.store.heldHeads([artifactId]))[0].record;
  const written = async () => {
    await Promise.all(told);
    return (await h.ops.chat(chat))!.messages.filter(({ metadata }) => metadata?.paperNotice);
  };
  const ask = async () => h.write(h.machine, artifactOp("artifact.ask", chat, "box", { artifactId, lockId: (await head()).locks!.at(-1)!.id, to: "Three steps, at most." }));
  await h.write(h.owner, artifactOp("artifact.lock", chat, "user", { ...at, from: 0, to: 22 }));
  await ask();
  const unlock = artifactOp("artifact.unlock", chat, "user", { ...at, from: 0, to: 11 });
  await h.write(h.owner, unlock, unlock);
  const [notice, ...more] = await written();
  assert.equal(more.length, 0);
  assert.match(notice.content, /^User unlocked text in the paper "Plan"[\s\S]*Three steps, at most\.[\s\S]*app_paper_revise[\s\S]*app_paper_request_change/);
  const turns = await h.storage.hubOps().turnsFor(chat, [notice.id]);
  assert.deepEqual(turns.map(({ participantId, state }) => [participantId, state]), [["p-box", "requested"]]);
  // She answered: nothing waits that the lock takes with it.
  await ask();
  const { decisions, locks } = await head();
  await h.write(h.owner, { opId: id("op"), kind: "message.create", conversationId: chat, message: { ...userMessage(id("answer"), "No"), metadata: { comments: [{ id: id("comment"), to: "box-id", text: "", createdAt: "2027-01-01T01:00:00.000Z",
    place: { kind: "decision", artifactId, name: "Plan", version: 1, decisionId: decisions![0].id, question: decisions![0].question, option: { label: "Keep as it is" }, wording: "Three steps, at most." } }] } } } as unknown as HubOp);
  assert.deepEqual((await head()).decisions ?? [], []);
  await h.write(h.owner, artifactOp("artifact.unlock", chat, "user", { artifactId, lockId: locks![0].id }));
  assert.equal((await head()).locks?.length ?? 0, 0);
  assert.equal((await written()).length, 1);
  // Of pieces she is asked about, the member is told of the one that is unlocked.
  await h.write(h.owner, artifactOp("artifact.lock", chat, "user", { ...at, from: 0, to: 22 }));
  for (const [oldText, newText] of [["One action", "An action"], ["Two", "Three"]]) await h.write(h.machine, artifactOp("artifact.ask", chat, "box", { artifactId, piece: { oldText, newText } }));
  await h.write(h.owner, artifactOp("artifact.unlock", chat, "user", { ...at, from: 0, to: 11 }));
  const last = (await written()).at(-1)!.content;
  assert.match(last, /It asked for this change:\n\n"""\nOne action\n"""\nto become\n"""\nAn action\n"""/);
  assert.doesNotMatch(last, /Three/);
  assert.deepEqual((await head()).locks!.map(({ asks }) => asks?.map(({ from }) => from)), [["Two"]]);
  // The server stopped right after an unlocking: it tells of it as it starts, once.
  await h.write(h.owner, artifactOp("artifact.lock", chat, "user", { ...at, from: 0, to: 22 }));
  await ask();
  stopped = true;
  const off = async () => answerOf(await h.write(h.owner, artifactOp("artifact.unlock", chat, "user", { artifactId, lockId: (await head()).locks![0].id }))).value!;
  const { replaced: back } = await off() as { replaced?: LocksBefore };
  assert.equal((await written()).length, 2);
  await notices.reconcile();
  await notices.reconcile();
  assert.equal((await written()).length, 3);
  // Locked again with ⌘Z, the same request goes once more: that is told too, once.
  await h.write(h.owner, artifactOp("artifact.lock", chat, "user", { ...at, from: 0, to: 0, back }));
  await off();
  await notices.reconcile();
  await notices.reconcile();
  assert.equal((await written()).length, 4);
});
