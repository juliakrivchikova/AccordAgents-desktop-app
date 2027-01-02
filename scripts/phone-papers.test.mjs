/** A paper on the phone against the real server: from a Draft that asks her something to a version she signed. */
import assert from "node:assert/strict";
import test from "node:test";
import { eventually, FIRST_SCREEN, member, minutesAgo, withPhone } from "./phone-suite.mjs";

const TAYLOR = member("taylor");
const question = (id, asks, ...options) => `\`\`\`decision\nid: ${id}\nquestion: ${asks}\n${options.map((option) => `option: ${option}`).join("\n")}\n\`\`\``;
const PLACE = question("place", "Where do we meet?", "Office", "Cafe");
const DAY = question("day", "Which day?", "Tuesday", "Thursday");
const TEXT = `We meet once.\n\n## Where\n\n${PLACE}\n\n## When\n\n${DAY}`;

const steps = (lunch) => [...Array.from({ length: 40 }, (_, index) => `Step ${index + 1} of the day.`), lunch].join("\n\n");

/** The paper is open on the phone; `act` is what a member or the computer does to it on the server. */
const withPaper = (scenario, begun = { content: TEXT, draft: true }) => {
  let paper;
  const acts = (hub) => async (kind, actor, request) => {
    const { results } = await hub.ops([{ opId: hub.nextOpId(), kind, conversationId: "papers", actor, request: { conversationId: "papers", ...request } }]);
    const { result } = results[0].artifact;
    assert.ok(result.ok, result.error?.message);
    return result.value;
  };
  return withPhone({ async seed(hub) {
    await hub.createChat("papers", { title: "Papers", participants: [TAYLOR] });
    const { summary } = await acts(hub)("artifact.create", "taylor", { name: "Team day", signable: true, ...begun });
    paper = summary.id;
    await hub.addMessages("papers", [{ id: "m-1", role: "participant", participantId: TAYLOR.id, participantLabel: "@taylor", content: `See [Team day](#artifact:${paper})`, status: "done", createdAt: minutesAgo(5), metadata: {} }]);
  } }, async (on) => {
    const { phone, hub, page } = on;
    const stored = async () => (await hub.call("GET", `/v3/artifact?artifactId=${paper}`)).artifact;
    const open = async () => {
      await phone.openChat("Papers");
      await phone.documents.open("See Team day");
    };
    await open();
    await scenario({
      ...on, stored, open, act: (kind, actor, request) => acts(hub)(kind, actor, { artifactId: paper, ...request }),
      press: (label) => page.tap((see, name) => see.control(name, see.layer() ?? see.front()), label),
      pick: (option) => page.tap((see, name) => see.all("[role=radio]", see.front()).find((node) => see.words(node).startsWith(name)), option),
      stands: (state) => eventually(async () => assert.equal((await phone.documents.read()).state, state)),
      answers: async () => (await stored()).record.decisions.map(({ answer }) => answer && `${answer.option}${answer.unsent ? ", not sent" : ""}`),
      isOn: (label) => page.run((see, name) => { const button = see.control(name, see.front()); return button ? !button.disabled : undefined; }, label)
    });
  });
};

test("PAP-1: a pick is on the phone alone, Add to batch puts it into the paper and nobody is told; one button sends the answers, then publishes the Draft, then signs the version", () => withPaper(async ({ phone, hub, pick, press, stands, answers, isOn, open, stored, act }) => {
  await stands("Draft");
  assert.equal(await isOn("Publish"), false, "two questions are open");
  await pick("Office");
  await eventually(async () => assert.equal(await isOn("Add to batch"), true));
  assert.deepEqual([await answers(), await isOn("Send all")], [[undefined, undefined], undefined]);
  await press("Add to batch");
  await eventually(async () => assert.deepEqual(await answers(), ["Office, not sent", undefined]));
  assert.equal((await hub.storage.getConversation("papers")).messages.filter(({ role }) => role === "user").length, 0);
  // Picked on the computer meanwhile; the app is closed and opened again.
  await act("artifact.answer", "user", { decisionId: "day", question: "Which day?", answer: { option: "Thursday" } });
  await phone.reopen();
  await phone.shows(FIRST_SCREEN);
  await open();
  await eventually(async () => assert.equal(await isOn("Send all"), true));
  await press("Send all");
  await eventually(async () => assert.deepEqual(await answers(), ["Office", "Thursday"]));
  await press("Publish");
  await stands("v1 · Published");
  const { record, signatures } = await stored();
  assert.deepEqual([record.headVersion, signatures.length], [1, 0]);
  await press("Sign");
  await eventually(async () => assert.deepEqual((await stored()).signatures.map(({ signer }) => signer), ["user"]));
}));

test("PAP-2: a member's change of the Draft she reads waits for her: declined, its member hears why; accepted, it takes the place of the text", () => withPaper(async ({ phone, hub, page, press, stands, stored, act }) => {
  await stands("Draft");
  const shorter = TEXT.replace("We meet once.", "We meet once, for an hour.");
  const change = async () => {
    const { projection } = await stored();
    await act("artifact.revise", "taylor", { baseVersion: 1, baseVersionEventId: projection[0].versionEventId, content: shorter, draft: true });
    await eventually(async () => assert.match(await phone.words(), /This paper has changed/));
  };
  await eventually(async () => assert.ok(hub.requests.some(({ path }) => path === "/v3/paper-view"), "the server knows that she reads it"));
  await change();
  assert.equal((await stored()).record.paper.change.by, "taylor");
  await press("Decline");
  await page.write("An hour is too short.", (see) => see.one("textarea", see.layer()));
  await press("Decline");
  await eventually(async () => assert.equal((await stored()).record.paper.change, undefined));
  assert.match((await phone.documents.read()).words, /We meet once\./);
  await change();
  await press("Accept");
  await eventually(async () => assert.match((await phone.documents.read()).words, /for an hour/));
}));

test("PAP-3: the version she reads stays where it is while the next one is written and comes out; each is told once, and she opens it when she likes", () => withPaper(async ({ phone, hub, page, press, stands, isOn, stored, act }) => {
  await stands("v1 · Published");
  const revise = async (content, more) => {
    const { record: { headVersion }, projection } = await stored();
    const { versionEventId } = projection.at(-1);
    await act("artifact.revise", "taylor", { baseVersion: headVersion, baseVersionEventId: versionEventId, content, ...more });
    // The member's program says so in the chat.
    await hub.addMessages("papers", [{ id: `after-${versionEventId}`, role: "system", content: "@taylor revised Team day", status: "done", createdAt: minutesAgo(0), metadata: {} }]);
  };
  const told = (words) => eventually(async () => assert.match(await phone.words(), words));
  const first = () => page.run((see) => {
    const words = see.all("p", see.front()).find((node) => see.words(node) === "Step 20 of the day.");
    return words && Math.round(words.getBoundingClientRect().top);
  });
  const middle = async () => {
    await page.run((see) => see.all("p", see.front()).find((node) => see.words(node) === "Step 20 of the day.").scrollIntoView({ block: "center" }));
    return first();
  };
  let place = await middle();
  await revise(steps("Lunch is at one."), { draft: true });
  await told(/A new draft has just been created/);
  await press("Stay on v1");
  await told(/A new draft has been created/);
  assert.equal(await first(), place, "nothing of what she reads has moved");
  assert.equal((await phone.documents.read()).state, "v1 · Published");
  // It is of the paper, not of a version.
  for (const isOff of [true, false]) {
    await page.tap((see) => see.one("[role=switch]", see.front()));
    await eventually(async () => assert.equal((await stored()).record.paper.signable, !isOff));
    await eventually(async () => assert.equal(await isOn("Sign"), isOff ? undefined : true));
  }
  await press("Sign");
  await eventually(async () => assert.deepEqual((await stored()).signatures.map(({ signer, versionEventId }) => [signer, versionEventId]), [["user", (await stored()).projection[0].versionEventId]]));
  place = await middle();

  // Without a signal both the version and the Draft after it come at once.
  await phone.loseSignal();
  await revise(steps("Lunch is at two."));
  await revise(steps("Lunch is at three."), { draft: true });
  await phone.findSignal();
  await told(/v2 has just been published/);
  await press("Stay on v1");
  await told(/v1 is outdated/);
  assert.equal(await first(), place);
  assert.equal(await isOn("Sign"), undefined, "v2 is in force");
  await press("Open v2");
  await stands("v2 · Published");
  assert.match((await phone.documents.read()).words, /at two/);
  await press("Open draft");
  await stands("Draft");
  assert.match((await phone.documents.read()).words, /at three/);
}, { content: steps("Lunch is at noon.") }));
