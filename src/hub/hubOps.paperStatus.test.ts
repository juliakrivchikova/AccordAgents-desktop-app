import assert from "node:assert/strict";
import test from "node:test";
import { HubOps } from "./hubOps";
import { id, userMessage } from "./hubOps/test/hubOpsFixtures";
import { DAY, paperStand, PLACE, question } from "./hubOps/test/paperStand";

test("a Draft has no number that grows; the version in force and its signatures hold beside the next one until that is published", async (t) => {
  const { write, publish, sign, stands, read, answers, pick, sendAll } = await paperStand(t);
  assert.equal(await stands(), "Draft");
  assert.match((await publish("desk"))!, /has not answered the question "Which day\?"/);
  await pick("day", "Friday");
  assert.match((await publish("desk"))!, /still choosing/, "she may still change it");
  await sendAll();
  await write("box", (text) => `${text}\n\nMore.`);
  assert.equal((await read()).summary.headVersion, 1);
  assert.match((await sign("desk", 1))!, /Draft/);
  assert.equal(await publish("box"), undefined);
  assert.equal(await sign("user", 1), undefined);
  assert.equal(await stands(), "v1 published");

  await write("box", "Meet at noon.");
  assert.equal(await stands(), "Draft beside v1");
  assert.equal(await sign("desk", 1), undefined, "who read v1 may sign it while the next is written");
  assert.equal((await read()).summary.paper!.inForce!.approval.state, "approved");
  await publish("desk");
  assert.deepEqual([await stands(), (await read()).version.signatures, await answers()], ["v2 published", [], {}]);
  const old = await read(1);
  assert.deepEqual([old.decisions?.[0]?.answer?.option, old.version.signatures.map(({ signer }) => signer).sort(), old.version.content.includes("More.")], ["Friday", ["desk", "user"], true]);
  assert.match((await sign("user", 1))!, /v2|version/i, "once the next is out, the earlier one is over");
});

test("two members write on the same Draft at once: one of them is saved, and the other is told to read it again", async (t) => {
  const { act, read, h } = await paperStand(t, "Meet.");
  const { version } = await read();
  const write = (actor: string, device = h.owner) => act("revise", actor, { baseVersion: 1, baseVersionEventId: version.versionEventId, draft: true, content: `Meet, says ${actor}.` }, device);
  const refusals = (await Promise.all([write("desk"), write("box", h.machine)])).filter(Boolean);
  assert.equal(refusals.length, 1);
  assert.match(refusals[0]!, /Draft has another text now/);
  assert.match((await read()).version.content, /^Meet, says (desk|box)\.$/);
});

test("a program of before Drafts publishes with each change, unless the paper asks her something", async (t) => {
  const { act, stands, read } = await paperStand(t, "Meet.", { draft: undefined });
  assert.equal(await stands(), "v1 published");
  const old = async (content: string) => act("revise", "desk", { baseVersion: (await read()).summary.headVersion, content });
  await old("Meet at noon.");
  assert.equal(await stands(), "v2 published");
  await old(`Meet at noon.\n\n${DAY}`);
  assert.equal(await stands(), "Draft beside v2");
});

test("what she picks is in the paper at once; the former answer is hers again, and a Draft it began is gone with it", async (t) => {
  const { pick, sendAll, answers, stands, publish, sign, read } = await paperStand(t, `Meet.\n\n${DAY}\n\n${PLACE}`);
  await pick("day", "Friday");
  await pick("day", "Saturday");
  await pick("place", "Office");
  assert.deepEqual(await answers(), { day: "Saturday?", place: "Office?" });
  await pick("place", null);
  assert.deepEqual(await answers(), { day: "Saturday?", place: "-" });
  await pick("place", "Cafe");
  const { message } = await sendAll();
  assert.deepEqual([await answers(), message.metadata!.comments!.map(({ text }) => text)], [{ day: "Saturday", place: "Cafe" }, ["Saturday", "Cafe"]]);
  await publish("desk");
  await sign("user", 1);

  await pick("day", "Friday");
  assert.deepEqual([await stands(), await answers()], ["Draft beside v1", { day: "Friday?/Saturday", place: "Cafe" }]);
  assert.match((await publish("desk"))!, /still choosing/);
  await pick("day", "Saturday");
  assert.deepEqual([await stands(), (await read()).summary.paper!.signedByUser?.version], ["v1 published", 1]);
  // Other changes of the Draft keep it.
  await pick("day", "Friday");
  const changed = await sendAll();
  assert.equal(changed.message.metadata!.comments![0]!.place.kind === "decision" && changed.message.metadata!.comments![0]!.place.before, "Saturday");
  assert.equal(await stands(), "Draft beside v1");
});

test("her changed answer makes the Draft another one: a text written for the former answer is refused with what she says now", async (t) => {
  const { pick, sendAll, act, read, write } = await paperStand(t);
  await pick("day", "Friday");
  await sendAll();
  const before = (await read()).version.versionEventId;
  await pick("day", "Saturday");
  assert.equal((await read()).version.versionEventId, before, "what she has not sent makes nobody write again");
  await sendAll();
  const late = await act("revise", "desk", { baseVersion: 1, baseVersionEventId: before, draft: true, content: `Meet on Friday.\n\n${DAY}` });
  assert.match(late!, /changed her answers[\s\S]*"Which day\?": "Saturday"/);
  assert.equal(await write("desk", `Meet on Saturday.\n\n${DAY}`), undefined);
});

test("taken out of the queue, a message leaves her answers picked and not sent, with what she has changed since", async (t) => {
  const { pick, sendAll, takeBack, answers, stands, publish } = await paperStand(t, `Meet.\n\n${DAY}\n\n${PLACE}`);
  await pick("day", "Friday");
  await pick("place", "Office");
  const first = await sendAll();
  assert.equal(await takeBack(first.message), undefined);
  assert.deepEqual(await answers(), { day: "Friday?", place: "Office?" });
  await sendAll();
  await pick("day", "Saturday");
  const second = await sendAll();
  await pick("day", "Friday");
  await takeBack(second.message);
  assert.deepEqual(await answers(), { day: "Friday", place: "Office" }, "Friday is what its member knows");
  await pick("day", "Saturday");
  const third = await sendAll();
  assert.deepEqual([await takeBack(third.message), await takeBack(third.message)], [undefined, undefined]);
  assert.deepEqual([await answers(), await stands()], [{ day: "Saturday?/Friday", place: "Office" }, "Draft"]);
  await sendAll();
  await publish("desk");
  assert.equal(await stands(), "v1 published");
});

test("an answer taken back with its message is not sent in a question that is put back either", async (t) => {
  const { pick, sendAll, takeBack, write, publish, answers } = await paperStand(t);
  await pick("day", "Friday");
  const { message } = await sendAll();
  await write("box", "Meet.");
  assert.equal(await takeBack(message), undefined);
  await write("desk", `Meet.\n\n${DAY}`);
  assert.deepEqual(await answers(), { day: "Friday?" });
  assert.match((await publish("desk"))!, /still choosing/);
});

test("Send and sign: her answers, the version and her signature are one act, or none of it", async (t) => {
  const { pick, sendAll, takeBack, read, answers, stands, publish, sign, write, messages, told, h } = await paperStand(t);
  await pick("day", "Friday");
  await sendAll();
  await publish("desk");
  await sign("desk", 1);
  await sign("user", 1);
  await pick("day", "Saturday");
  const { artifactId, versionEventId } = { artifactId: (await read()).summary.id, versionEventId: (await read()).version.versionEventId };
  await write("desk", (text) => `${text}\n\nBring cups.`);
  const before = (await messages()).length;
  const late = await sendAll({ papers: [{ artifactId, versionEventId, sign: true }] });
  assert.match(late.refused!, /was changed since you opened it, so nothing was sent/);
  assert.deepEqual([(await messages()).length, await answers(), await stands()], [before, { day: "Saturday?/Friday" }, "Draft beside v1"]);

  const now = (await read()).version.versionEventId;
  const { message, refused } = await sendAll({ papers: [{ artifactId, versionEventId: now, sign: true }], device: h.phone });
  assert.equal(refused, undefined);
  const { summary, version } = await read();
  assert.deepEqual([await stands(), await answers(), version.signatures.map(({ signer }) => signer), summary.paper!.signedByUser?.version], ["v2 published", { day: "Saturday" }, ["user"], 2]);
  assert.equal(version.note, "Which day? Friday → Saturday");
  const kept = (await messages()).find(({ id }) => id === message.id)!;
  assert.deepEqual(kept.metadata!.paperOutcomes, { [artifactId]: { version: 2, signed: true } });
  const lines = (await messages()).flatMap(({ content, metadata }) => (metadata?.artifactEventId ? [content.replace(/\(#[^)]*\)/, "")] : []));
  assert.match(lines.at(-2)!, /^User published \[Plan\] · v2/);
  assert.match(lines.at(-1)!, /^User signed \[Plan\] v2 \(1\/2/);
  assert.match((await takeBack(message))!, /cannot be taken back/);
  assert.equal(await stands(), "v2 published");
  assert.equal((await told()).filter((line) => line === "signed p-desk").length, 1, "of v1 only: this message itself tells its member");
});

test("what she sent before in a message of its own, as of a batch with many pictures, leaves the Draft as she saw it for the message that signs it; taken back later, it changes nothing", async (t) => {
  const { pick, sendAll, post, comment, takeBack, read, answers, stands, publish, sign } = await paperStand(t);
  await pick("day", "Friday");
  await sendAll();
  await publish("desk");
  await sign("user", 1);
  await pick("day", "Saturday");
  const { summary, version: { versionEventId } } = await read();
  const first = userMessage(id("message"), "Comments", ["p-desk"]);
  first.metadata = { ...first.metadata, comments: [comment()], sentAll: "goes-on" };
  assert.equal((await post(first)).refused, undefined);
  assert.deepEqual([await stands(), await answers()], ["Draft beside v1", { day: "Saturday?/Friday" }]);
  assert.equal((await sendAll({ papers: [{ artifactId: summary.id, versionEventId, sign: true }], comments: [comment("And this")] })).refused, undefined);
  const signed = [await stands(), await answers(), (await read()).summary.paper!.signedByUser?.version];
  assert.deepEqual(signed, ["v2 published", { day: "Saturday" }, 2]);
  assert.equal(await takeBack(first), undefined);
  assert.deepEqual([await stands(), await answers(), (await read()).summary.paper!.signedByUser?.version], signed);
});

test("an answer she picked on another device meanwhile does not get into the version she signs unseen", async (t) => {
  const { h, artifactId, pick, sendAll, read, answers, stands } = await paperStand(t, `Meet.\n\n${DAY}\n\n${PLACE}`);
  await pick("day", "Friday");
  await pick("place", "Office");
  const papers = [{ artifactId, versionEventId: (await read()).version.versionEventId, sign: true as const }];
  const changed = await sendAll({ papers, meanwhile: () => pick("place", "Cafe", h.phone) });
  assert.match(changed.refused!, /"Which place\?" in "Plan" was changed on another device/);
  await pick("place", "Office");
  assert.equal((await sendAll({ papers })).refused, undefined);
  await pick("day", "Saturday");
  const now = [{ artifactId, versionEventId: (await read()).version.versionEventId, sign: true as const }];
  const late = await sendAll({ papers: now, meanwhile: () => pick("place", "Cafe", h.phone) });
  assert.match(late.refused!, /"Which place\?" in "Plan" was changed on another device, so nothing was sent/);
  assert.deepEqual([await stands(), await answers()], ["Draft beside v1", { day: "Saturday?/Friday", place: "Cafe?/Office" }]);
  // Back at the answer she had sent, it is not among the unsent ones: this message still has the one she gave up.
  const back = await sendAll({ papers: now, meanwhile: () => pick("day", "Friday", h.phone) });
  assert.match(back.refused!, /"Which day\?" in "Plan" was changed on another device/);
  assert.deepEqual([await stands(), await answers()], ["Draft beside v1", { day: "Friday", place: "Cafe?/Office" }]);
  // One that waited with the chat since a program of before Drafts was never in the paper: it is hers, and goes.
  const place = { kind: "decision" as const, artifactId, name: "Plan", version: 1, decisionId: "day", question: "Which day?", option: { label: "Saturday" } };
  assert.equal((await sendAll({ papers: now, comments: [{ id: "kept", to: "p-desk", text: "Saturday", createdAt: new Date().toISOString(), place }] })).refused, undefined);
  assert.deepEqual([await stands(), await answers()], ["v2 published", { day: "Saturday", place: "Cafe" }]);
});

test("a version is what was said as it was published, alone; else what the edits of its Draft said", async (t) => {
  const { h, artifactId, act, write, publish, read } = await paperStand(t, "Meet.");
  const note = async () => (await read()).version.note;
  await write("desk", "Meet at noon.", { note: "Three options to choose from" });
  await publish("desk", { note: "The plan of the meeting" });
  assert.equal(await note(), "The plan of the meeting");
  await write("desk", "Meet at one.", { note: "Waits for a word" });
  await write("desk", "Meet at two.", { note: "Two o'clock", publish: true });
  assert.equal(await note(), "Two o'clock");
  await write("desk", "Meet at three.", { note: "Three o'clock" });
  await write("box", "Meet at three sharp.", { note: "Sharp!" });
  await publish("user");
  assert.equal(await note(), "Three o'clock. Sharp!");
  await write("desk", "Meet at four.");
  await publish("user");
  assert.equal(await note(), undefined);
  // Said of a change that waits for her: of the version it comes out as.
  await write("desk", "Meet at five.");
  h.ops.paperViews.tell("desktop", artifactId, "reading");
  await write("desk", "Meet at six.", { note: "An hour later" });
  await publish("desk", { note: "Six it is" });
  const { change } = (await read()).summary.paper!;
  assert.deepEqual([change!.note, change!.publish], ["An hour later", true]);
  await act("decide", "user", { changeId: change!.id, accept: true });
  assert.deepEqual([(await read()).summary.headVersion, await note()], [5, "Six it is"]);
});

test("an older phone app sends its answers in the message alone; they are sent answers, and a published paper gets a Draft", async (t) => {
  const { read, post, publish, answers, stands, pick, sendAll, h, artifactId } = await paperStand(t);
  await pick("day", "Friday");
  await sendAll();
  await publish("desk");
  await post({
    id: "old-phone", role: "user", content: "Saturday", status: "done", createdAt: new Date().toISOString(),
    metadata: { deliveryTargets: ["p-desk"], comments: [{ id: "c", to: "p-desk", text: "Saturday", createdAt: new Date().toISOString(),
      place: { kind: "decision", artifactId, name: "Plan", version: 1, decisionId: "day", question: "Which day?", option: { label: "Saturday", description: "Saturday it is" } } }] }
  } as Parameters<typeof post>[0], h.phone);
  assert.deepEqual([await stands(), await answers(), (await read(1)).decisions?.[0]?.answer?.option], ["Draft beside v1", { day: "Saturday" }, "Friday"]);
});

test("while she reads the Draft a member's change waits beside it, others are held, and her word settles it once, also after a restart", async (t) => {
  const { h, artifactId, write, read, act, stands, told, answers, pick, sendAll, notices } = await paperStand(t, `Meet.\n\n${DAY}`);
  await pick("day", "Friday");
  await sendAll();
  h.ops.paperViews.tell("desktop", artifactId, "reading");
  const { version } = await read();
  assert.equal(await write("desk", "Meet on Friday.", { note: "The day is set", publish: true }), undefined);
  const waits = (await read()).summary.paper!.change!;
  assert.deepEqual([(await read()).version.versionEventId, waits.by, waits.publish, await answers()], [version.versionEventId, "desk", true, { day: "Friday" }]);
  assert.match((await write("box", "Meet at noon."))!, /deciding about a change by @desk[\s\S]*writes to you/);
  assert.match((await write("desk", "Meet at noon."))!, /the change you made/);
  assert.match((await act("publishDraft", "box", { versionEventId: version.versionEventId }))!, /deciding about/);

  // The server starts again: the change, and whom to tell, are the paper's own.
  const again = new HubOps(h.storage, () => undefined);
  assert.equal((await again.artifacts.store.getById(artifactId))!.paper!.change!.id, waits.id);

  const [one, other] = await Promise.all([act("decide", "user", { changeId: waits.id, accept: true }), act("decide", "user", { changeId: waits.id, accept: false }, h.phone)]);
  assert.deepEqual([one, other], [undefined, undefined], "decided on two devices: the first counts");
  assert.ok(["v1 published", "Draft"].includes(await stands()));
  const news = await told();
  assert.equal(news.filter((line) => /^(accepted|declined) p-desk$/.test(line)).length, 1);
  assert.ok(news.includes("free p-box"));
  await notices.reconcile();
  assert.deepEqual(await told(), news, "nobody is told twice");
});

test("declined, a change leaves the Draft as it was; her own edit meanwhile takes its place", async (t) => {
  const { h, artifactId, write, read, act, messages, told, stands } = await paperStand(t, `Meet.\n\n${DAY}`);
  h.ops.paperViews.tell("phone", artifactId, "reading");
  await write("desk", "Meet.");
  const { change } = (await read()).summary.paper!;
  assert.equal(await act("decide", "user", { changeId: change!.id, accept: false, words: "I still have to pick the day." }), undefined);
  assert.deepEqual([(await read()).version.content.includes("Which day?"), (await read()).summary.paper!.change], [true, undefined]);
  await told();
  assert.match((await messages()).at(-1)!.content, /declined your change[\s\S]*I still have to pick the day\.[\s\S]*wants the text to stay as it is, leave it/);

  await write("desk", "Meet.");
  h.ops.paperViews.tell("phone", artifactId, "editing");
  assert.match((await write("box", "Meet!"))!, /deciding about/);
  await write("user", (text) => `${text}\n\nHers.`);
  assert.deepEqual([(await read()).version.content.includes("Hers."), (await read()).summary.paper!.change, await stands()], [true, undefined, "Draft"]);
  assert.ok((await told()).includes("overtaken p-desk"));
});

test("while she edits the text members are refused, and told when her last device is done", async (t) => {
  const { h, artifactId, write, told, notices, stands, publish } = await paperStand(t, "Meet.");
  await publish("desk");
  h.ops.onPaperEdited((id) => void notices.edited(id));
  h.ops.paperViews.tell("desktop", artifactId, "editing");
  h.ops.paperViews.tell("phone", artifactId, "editing");
  assert.match((await write("box", "Meet at noon."))!, /editing the text[\s\S]*writes to you/);
  assert.equal(await stands(), "v1 published");
  h.ops.paperViews.tell("desktop", artifactId, "closed");
  assert.deepEqual(await told(), []);
  h.ops.paperViews.tell("phone", artifactId, "closed");
  for (let tries = 0; tries < 100 && !(await told()).length; tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(await told(), ["free p-box"]);
  assert.equal(await write("box", "Meet at noon."), undefined);
});

test("a signature is asked for only on a version that is out, signed by who asks, with nothing of hers open; anything new takes the card away", async (t) => {
  const { act, artifactId, publish, sign, write, post, comment, messages, read, told, stands } = await paperStand(t, "Meet.");
  const ask = () => act("askSign", "desk");
  const asked = async () => (await read()).summary.paper!.signRequest?.version;
  assert.match((await ask())!, /is a Draft/);
  await publish("desk");
  assert.match((await ask())!, /no signature of yours/);
  await sign("desk", 1);
  assert.equal(await ask(), undefined);
  assert.equal(await asked(), 1);

  const open = comment();
  const message = { id: "asks", role: "user", content: "Why?", status: "done", createdAt: new Date().toISOString(), metadata: { deliveryTargets: ["p-desk"], comments: [open] } } as Parameters<typeof post>[0];
  await post(message);
  assert.equal(await asked(), undefined, "her comment comes first");
  const again = { ...message, id: "asks-again", metadata: { ...message.metadata, comments: [comment()], signCardsGone: { [artifactId]: 7 } } };
  await post(again);
  assert.deepEqual((await messages()).filter(({ id }) => id.startsWith("asks")).map(({ metadata }) => metadata?.signCardsGone), [{ [artifactId]: 1 }, undefined], "the server alone says whose comment took the card down");
  assert.match((await ask())!, /2 comments she sent about it are still open/);
  await post({ id: "done", role: "participant", participantId: "p-desk", content: "Because.", status: "done", createdAt: new Date().toISOString(), metadata: { commentsDone: [open.id, again.metadata.comments[0]!.id] } } as Parameters<typeof post>[0]);
  assert.equal(await ask(), undefined);
  await write("box", "Meet at noon.");
  assert.equal(await asked(), undefined);
  assert.match((await ask())!, /a Draft beside v1/);
  await publish("desk");
  await sign("desk", 2);
  await ask();
  const { id } = (await read()).summary.paper!.signRequest!;
  assert.deepEqual([await act("declineSign", "user", { requestId: id }), await act("declineSign", "user", { requestId: id })], [undefined, undefined]);
  assert.deepEqual([await asked(), (await told()).filter((line) => line.startsWith("not-now"))], [undefined, ["not-now p-desk"]]);
  await ask();
  await sign("user", 2);
  assert.deepEqual([await asked(), await stands(), (await told()).filter((line) => line.startsWith("signed"))], [undefined, "v2 signed", ["signed p-desk"]]);
});

test("while she looks at another answer the card that asks to sign is gone, and it is back once she leaves the answer as it was", async (t) => {
  const { act, publish, sign, pick, sendAll, post, comment, read } = await paperStand(t);
  const asked = async () => (await read()).summary.paper!.signRequest?.version;
  await pick("day", "Friday");
  await sendAll();
  await publish("desk");
  await sign("desk", 1);
  await act("askSign", "desk");
  await pick("day", "Saturday");
  assert.equal(await asked(), undefined);
  await pick("day", "Friday");
  assert.equal(await asked(), 1);
  await pick("day", "Saturday");
  await post({ id: "asks", role: "user", content: "Why?", status: "done", createdAt: new Date().toISOString(), metadata: { deliveryTargets: ["p-desk"], comments: [comment()] } } as Parameters<typeof post>[0]);
  await pick("day", "Friday");
  assert.equal(await asked(), undefined, "her comment is answered first");
});

test("once she signed, and when she changes it after, her member hears what she answered about later changes: by the option's number, in any language", async (t) => {
  const { artifactId, act, publish, sign, pick, sendAll, messages, told, read } = await paperStand(t, `Meet.\n\n${question("later-changes", "Какие правки ждут меня?", "Только запертое", "Каждая", "Никакие")}`);
  const last = async () => { await told(); return (await messages()).filter(({ metadata }) => metadata?.paperNotice?.kind === "signed").at(-1)!.content; };
  await pick("later-changes", "Каждая");
  const { message: first } = await sendAll();
  const laterOf = async (id: string) => (await messages()).find((message) => message.id === id)!.metadata!.laterChanges;
  assert.equal(await laterOf(first.id), undefined, "nothing is signed yet");
  await pick("later-changes", "Никакие");
  assert.equal(await laterOf((await sendAll()).message.id), undefined, "another answer before she signs starts nothing either");
  await pick("later-changes", "Каждая");
  await sendAll();
  await publish("desk");
  await sign("user", 1);
  assert.match(await last(), /she has answered: "Каждая"\.[^]+Do that step only after she has signed/);

  await pick("later-changes", "Никакие");
  const { version: { versionEventId } } = await read();
  const { message: signs } = await sendAll({ papers: [{ artifactId, versionEventId, sign: true }] });
  assert.deepEqual(await laterOf(signs.id), { [artifactId]: { option: 3, words: "Никакие" } });
  await act("answer", "user", { decisionId: "later-changes", question: "Какие правки ждут меня?", answer: { words: "Только цены" } });
  const { message: own } = await sendAll();
  assert.deepEqual(await laterOf(own.id), { [artifactId]: { words: "Только цены" } });

  const reordered = await paperStand(t, `Meet.\n\n${question("later-changes", "Which ones?", "Every change", "Only locked text and new decisions", "None")}`);
  await reordered.pick("later-changes", "Every change");
  await reordered.sendAll();
  await reordered.publish("desk");
  await reordered.sign("user", 1);
  await reordered.told();
  assert.match((await reordered.messages()).at(-1)!.content, /"Every change"\.[^]+Do that step only after she has signed/, "its own words say it, in any order");

  const renamed = await paperStand(t, `Meet.\n\n${question("later-changes-ru", "Какие правки ждут меня?", "Только запертое", "Каждая", "Никакие")}`);
  await renamed.pick("later-changes-ru", "Каждая");
  await renamed.sendAll();
  await renamed.publish("desk");
  await renamed.sign("user", 1);
  await renamed.told();
  assert.match((await renamed.messages()).at(-1)!.content, /she has answered: "Каждая"/, "a member added the language to the id");

  const silent = await paperStand(t, "Meet.");
  await silent.publish("desk");
  await silent.sign("user", 1);
  await silent.told();
  assert.match((await silent.messages()).at(-1)!.content, /its question `later-changes` or your instructions, skills and notes may say; where nothing does, this holds[^]+Then do the step that way/);
});

test("her comment or answer taken out of the queue gives back the card it took down, while it still makes sense", async (t) => {
  const { act, publish, sign, pick, sendAll, post, takeBack, comment, read, stands, write } = await paperStand(t);
  const asked = async () => (await read()).summary.paper!.signRequest;
  const sends = async (...comments: ReturnType<typeof comment>[]) =>
    (await post({ id: comments[0]!.id, role: "user", content: "Why?", status: "done", createdAt: new Date().toISOString(), metadata: { deliveryTargets: ["p-desk"], comments } } as Parameters<typeof post>[0])).message;
  await pick("day", "Friday");
  await sendAll();
  await publish("desk");
  await sign("desk", 1);
  await act("askSign", "desk");
  const card = await asked();

  const [one, other] = [await sends(comment()), await sends(comment("And this?"))];
  assert.equal(await takeBack(one), undefined);
  assert.equal(await asked(), undefined, "the other comment still waits for its member");
  await takeBack(other);
  assert.deepEqual(await asked(), card, "the very card");

  // Her changed answer: the card is back once she leaves the answer as it was.
  await pick("day", "Saturday");
  const { message } = await sendAll({ comments: [comment()] });
  await takeBack(message);
  assert.deepEqual([await asked(), await stands()], [undefined, "Draft beside v1"]);
  await pick("day", "Friday");
  assert.deepEqual([await asked(), await stands()], [card, "v1 published"]);

  // Back at the answer of the version, which its member has not read: it still works by the one before.
  await pick("day", "Saturday");
  await sendAll();
  await pick("day", "Friday");
  const { message: again } = await sendAll();
  await takeBack(again);
  assert.equal(await asked(), undefined);
  await act("askSign", "desk");

  // A comment that was dealt with left the card down: the next one, taken back, finds it so.
  const dealt = await sends(comment());
  await post({ id: "done", role: "participant", participantId: "p-desk", content: "Because.", status: "done", createdAt: new Date().toISOString(), metadata: { commentsDone: [dealt.id] } } as Parameters<typeof post>[0]);
  await takeBack(await sends(comment()));
  assert.equal(await asked(), undefined);
  await act("askSign", "desk");

  // A member's Draft came meanwhile, and she signed the version: nothing is asked any more.
  const late = await sends(comment());
  await write("desk", (text) => `${text}\n\nNoon.`);
  await takeBack(late);
  assert.deepEqual([await asked(), await stands()], [undefined, "Draft beside v1"]);
  await publish("desk");
  await sign("desk", 2);
  await act("askSign", "desk");
  const last = await sends(comment());
  await sign("user", 2);
  await takeBack(last);
  assert.deepEqual([await asked(), await stands()], [undefined, "v2 signed"]);
});

test("Signable off keeps the signatures for the day it is on again; what she set no member changes unasked", async (t) => {
  const { act, publish, sign, read, stands, told } = await paperStand(t, "Meet.");
  await publish("desk");
  await sign("desk", 1);
  await sign("user", 1);
  assert.equal(await stands(), "v1 signed");
  await act("signable", "user", { signable: false });
  const off = await read();
  assert.deepEqual([await stands(), off.version.signatures, off.summary.approval.state], ["v1 published", [], "none-required"]);
  assert.match((await sign("desk", 1))!, /sign/i);
  assert.match((await act("signable", "desk", { signable: true }))!, /she set that herself/);
  assert.match((await act("signable", "box", { signable: true, askedByUser: true }))!, /Only User or the owner/);
  assert.equal(await act("signable", "desk", { signable: true, askedByUser: true }), undefined);
  assert.equal(await stands(), "v1 signed");
  assert.deepEqual((await told()).filter((line) => line.startsWith("signable")), ["signable p-desk"]);
});

test("a question is never reworded; an answered one may go, and the paper says which and what she had answered", async (t) => {
  const { pick, sendAll, write, read, answers } = await paperStand(t);
  const again = question("day", "Which day of the week?", "Friday", "Saturday");
  assert.match((await write("desk", `Meet.\n\n${again}`))!, /Which day\?/);
  await pick("day", "Friday");
  await sendAll();
  assert.match((await write("desk", `Meet.\n\n${again}`))!, /Which day\?/);
  assert.equal(await write("desk", `Meet on Friday.\n\n${PLACE}`), undefined);
  const { removed } = (await read()).summary.paper!;
  assert.deepEqual([removed?.map(({ question: asked, answer, by }) => [asked, answer, by]), await answers()], [[["Which day?", "Friday", "desk"]], { place: "-" }]);
  // Put back word for word, by a member or by her, it is the question she answered; reworded it is another one.
  assert.match((await write("box", `Meet.\n\n${again}`))!, /Which day\?/);
  for (const [who, next] of [["box", "desk"], ["user", "box"]] as const) {
    assert.equal(await write(who, `Meet.\n\n${DAY}`), undefined);
    assert.deepEqual([(await read()).summary.paper!.removed, await answers()], [undefined, { day: "Friday" }]);
    assert.equal(await write(next, (text) => `${text}\n\nMore.`), undefined);
    await write("desk", "Meet.");
  }
});

test("a proposal is for the next version, one a member; it stays with that version, and only signers propose", async (t) => {
  const { h, artifactId, act, publish, write } = await paperStand(t, "Meet.", { requiredSigners: ["user", "desk"] });
  const save = (actor: string, content: string, more: Record<string, unknown> = {}) => act("draft.save", actor, { expectedEditRevision: 0, content, readers: [], operationId: `${actor}-${content}`, ...more });
  const all = async () => (await h.ops.artifacts.store.listDrafts(artifactId)).map(({ author, state, forVersion, content }) => [author, state, forVersion, content]);
  const submit = async (actor: string) => {
    const [own] = (await h.ops.artifacts.store.listDrafts(artifactId)).filter((one) => one.author === actor && one.state === "editing");
    return act("draft.submit", actor, { draftId: own!.id, expectedEditRevision: own!.editRevision, operationId: `submit-${own!.id}` });
  };
  assert.match((await save("box", "Mine."))!, /Only the signers/);
  await save("desk", "First.");
  await submit("desk");
  assert.match((await save("desk", "Second."))!, /already/);
  await publish("desk");
  assert.equal(await save("desk", "For v2."), undefined);
  // Written for a version that came out meanwhile, it is for the next one.
  await write("desk", "Meet at noon.");
  await publish("desk");
  assert.equal(await submit("desk"), undefined);
  assert.deepEqual(await all(), [["desk", "submitted", 1, "First."], ["desk", "submitted", 3, "For v2."]]);
  const [first] = await h.ops.artifacts.store.listDrafts(artifactId);
  assert.match((await act("draft.withdraw", "desk", { draftId: first!.id, operationId: "w" }))!, /v1 is out/);
});

test("a file added to a published paper comes with its next version", async (t) => {
  const { act, publish, read, stands } = await paperStand(t, "Meet.");
  await publish("desk");
  const file = { id: "file-1", filename: "a.png", mimeType: "image/png", sizeBytes: 10, storageKey: "attachments/11111111-1111-4111-8111-111111111111.png", createdAt: "2026-12-31T00:00:00.000Z", addedBy: "desk" };
  assert.equal(await act("file.add", "desk", { file, draft: true }), undefined);
  assert.deepEqual([await stands(), (await read()).files?.length, (await read(1)).files?.length ?? 0], ["Draft beside v1", 1, 0]);
  assert.equal(await publish("desk"), undefined);
  assert.deepEqual([(await read(2)).files?.length, (await read(1)).files?.length ?? 0], [1, 0]);
});
