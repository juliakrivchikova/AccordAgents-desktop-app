// The User reads a version on the phone while a member goes on with the paper (the User, 2027-01-01).
import assert from "node:assert/strict";
import test from "node:test";
import type { HubArtifactState } from "../../shared/hubOps";
import { ALLOWED_CHANGE_NOTE } from "../../shared/lockedChange";
import { firstOpened, newerIn, openedNewer, readAgain, stayedWith } from "./opened-text";
import { readDocument } from "./read-document";

const WRITTEN = "2027-01-02T12:00:00.000Z";
/** She has had it before her since before all that is written here, or came to it after that. */
const READING = Date.parse(WRITTEN) - 1;
const BACK = Date.parse(WRITTEN) + 1;

interface Written {
  by?: string;
  note?: string;
  publishedBy?: string;
}

/** Her server with one paper that taylor writes, and the phone that reads it. */
const reader = () => {
  const texts: (Written & { id: string })[] = [];
  const asked: string[] = [];
  let isDraft = false;
  let archivedAt: string | undefined;
  const write = (id: string, written: Written = {}, draft = false): void => {
    // A Draft's next text keeps its number.
    if (isDraft) texts.pop();
    texts.push({ id, ...written });
    isDraft = draft;
  };
  const published = ({ publishedBy = "taylor" }: Written) => ({ by: publishedBy, at: WRITTEN });
  const state = (): HubArtifactState => ({
    record: {
      id: "p", name: "Plan", archivedAt, lifecycle: "published", headVersion: texts.length, requiredSigners: ["user"], requiredDraftAuthors: [], decisions: [{ id: "day", question: "Which day?", answer: { option: texts.at(-1)!.id, at: "", messageId: "" } }],
      paper: { head: isDraft ? "draft" : "published", signable: true, ...(isDraft ? {} : { published: published(texts.at(-1)!) }) }
    },
    revisions: texts.map(({ id, by = "taylor", note, ...rest }) => ({ versionEventId: id, contentHash: id, author: by, createdAt: WRITTEN, ...(note ? { note } : {}), published: published(rest) })),
    projection: texts.map(({ id }, index) => ({ version: index + 1, versionEventId: id })), signatures: [], drafts: [], sources: []
  } as unknown as HubArtifactState);
  const server = {
    artifact: async () => ({ artifact: state() }),
    artifactRevision: async (_id: string, id: string) => {
      asked.push(id);
      return { revision: { content: `Text ${id}`, marks: { decisions: [{ id: "day", question: "Which day?", answer: { option: `as published ${id}`, at: "", messageId: "" } }] } } };
    }
  } as unknown as Parameters<typeof readDocument>[0];
  const read = async (held?: Awaited<ReturnType<typeof readDocument>>) => {
    const found = await readDocument(server, "p", held);
    assert.notEqual(found, "gone");
    return found as Exclude<typeof found, "gone">;
  };
  return { write, texts, asked, read, archive: () => { archivedAt = "2027"; }, open: async () => firstOpened(await read()) };
};

type Opened = ReturnType<typeof firstOpened>;
const againIn = (paper: ReturnType<typeof reader>, { since }: { since?: number } = { since: READING }) => async (opened: Opened) => readAgain(opened, await paper.read(opened.of), since);
const answerIn = ({ shown }: Opened) => shown.marks.decisions?.[0]?.answer?.option;
/** The text on screen with where it stands, whether she is asked, and what came out since. */
const seen = (opened: Opened): (string | undefined)[] => {
  const newer = newerIn(opened);
  return [opened.shown.content, opened.shown.reading.status, newer && `${newer.isAsked ? "asked: " : ""}${newer.kind} ${newer.version}`];
};

test("a version stays on screen while the next one is written, and each kind of news is asked about once", async () => {
  const paper = reader();
  const again = againIn(paper);
  paper.write("v1");
  let opened = await paper.open();
  paper.write("d1", {}, true);
  opened = await again(opened);
  assert.deepEqual(seen(opened), ["Text v1", "v1 · Published", "asked: draft 2"]);
  assert.equal(answerIn(opened), "v1", "with the answers it was read with");
  opened = stayedWith(opened, "draft");
  paper.write("d2", {}, true);
  opened = await again(opened);
  assert.deepEqual(seen(opened), ["Text v1", "v1 · Published", "draft 2"], "the same Draft goes on");
  paper.write("v2");
  opened = await again(opened);
  assert.deepEqual(seen(opened), ["Text v1", "v1 · Published", "asked: version 2"]);
  opened = stayedWith(opened, "version");
  paper.write("v3");
  opened = await again(opened);
  assert.deepEqual(seen(opened), ["Text v1", "v1 · Published", "version 3"], "only the number changes");
  opened = openedNewer(opened);
  assert.deepEqual(seen(opened), ["Text v3", "v3 · Published", undefined]);
  paper.write("v4");
  assert.deepEqual(seen(await again(opened)), ["Text v3", "v3 · Published", "asked: version 4"], "told anew of the one she opened");
});

test("what came out while she was not reading takes the place of the version at once, and where she had stayed on that only the line says it", async () => {
  // Under another screen; the app put away, which reads the paper once she is back.
  for (const since of [undefined, BACK]) {
    const paper = reader();
    const away = againIn(paper, { since });
    paper.write("v1");
    const first = await paper.open();
    paper.write("d1", {}, true);
    assert.deepEqual(seen(await away(first)), ["Text d1", "Draft", undefined]);
    const asked = await againIn(paper)(first);
    paper.write("v2");
    assert.deepEqual(seen(await away(first)), ["Text v2", "v2 · Published", undefined]);
    assert.deepEqual(seen(await away(stayedWith(asked, "draft"))), ["Text v1", "v1 · Published", "version 2"]);
    assert.deepEqual(seen(await away(asked)), ["Text v1", "v1 · Published", "asked: version 2"], "the window was up as she left");
  }
});

test("a phone that was offline gets the version and the Draft after it at once, and she opens the one and then the other", async () => {
  const paper = reader();
  paper.write("v1");
  let opened = await paper.open();
  paper.write("v2");
  paper.write("d3", {}, true);
  opened = readAgain(opened, await paper.read(opened.of), READING);
  assert.deepEqual(seen(opened), ["Text v1", "v1 · Published", "asked: version 2"]);
  paper.write("d4", {}, true);
  opened = openedNewer(readAgain(opened, await paper.read(opened.of), READING));
  assert.deepEqual(seen(opened), ["Text v2", "v2 · Published", "draft 3"]);
  assert.deepEqual(seen(openedNewer(opened)), ["Text d4", "Draft", undefined]);
  assert.deepEqual(paper.asked, ["v1", "d3", "v2", "d4"], "no text is read twice");
});

test("what she wrote, allowed or published herself takes the place of the version, and asks nothing of her who stays on it", async () => {
  for (const [id, written, isDraft] of [["hers", { by: "user" }, true], ["allowed", { note: ALLOWED_CHANGE_NOTE }, true], ["published", { publishedBy: "user" }, false]] as const) {
    const paper = reader();
    paper.write("v1");
    const first = await paper.open();
    paper.write("d1", {}, true);
    const stays = stayedWith(readAgain(first, await paper.read(first.of), READING), "draft");
    paper.write(id, written, isDraft);
    assert.deepEqual(seen(readAgain(first, await paper.read(first.of), READING)), [`Text ${id}`, isDraft ? "Draft" : "v2 · Published", undefined]);
    assert.deepEqual(seen(readAgain(stays, await paper.read(stays.of), READING)), ["Text v1", "v1 · Published", isDraft ? "draft 2" : "version 2"]);
  }
});

test("a version that was the Draft as the phone read it last opens with the answers it was published with", async () => {
  const paper = reader();
  const again = againIn(paper);
  paper.write("v1");
  const first = await paper.open();
  paper.write("d1", {}, true);
  const asked = await again(first);
  paper.write("d1");
  paper.write("d3", {}, true);
  const opened = openedNewer(await again(asked));
  assert.deepEqual([...seen(opened), answerIn(opened)], ["Text d1", "v2 · Published", "draft 3", "as published d1"]);
});

test("an archived paper still leads from the version on screen to the newest, and one that was put back shows what it is now", async () => {
  const paper = reader();
  const again = againIn(paper);
  paper.write("v1");
  const first = await paper.open();
  paper.write("v2");
  const asked = await again(first);
  paper.archive();
  assert.deepEqual(seen(await again(asked)), ["Text v1", "Archived · v1 · Published", "version 2"]);
  const second = openedNewer(asked);
  paper.write("d3", {}, true);
  const stays = await again(second);
  paper.texts.splice(1);
  paper.write("v1");
  assert.deepEqual(seen(await again(stays)), ["Text v1", "Archived · v1 · Published", undefined]);
});

test("the Draft on screen came out as it is while the phone was away: the one after it is asked about too", async () => {
  const paper = reader();
  const again = againIn(paper);
  paper.write("v1", {}, true);
  const first = await paper.open();
  paper.write("v1");
  paper.write("d2", {}, true);
  const opened = await again(first);
  assert.deepEqual([...seen(opened), answerIn(opened)], ["Text v1", "v1 · Published", "asked: draft 2", "as published v1"]);
  paper.write("d3", {}, true);
  assert.deepEqual(seen(await again(openedNewer(opened))), ["Text d3", "Draft", undefined], "a Draft is followed");
});
