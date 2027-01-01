import assert from "node:assert/strict";
import test from "node:test";
import { documentsOf, launchOf } from "./documents";
import type { Row } from "./rows";

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 25, 10, minute)).toISOString();
const row = (minute: number, content: string, more: Partial<Row> = {}): Row => ({ id: `r${minute}`, role: "system", content, status: "done", createdAt: at(minute), ...more });

/** The form in which the apps start an Accord. */
const LAUNCH = `@taylor /accord

Subject:
Which schedule?

Selected accord members: drew, gera.
Run the accord skill for exactly those selected members and this subject. Use app_chat_request_participants for those members only. The app has enabled request-members permission for you in this chat; the user can revoke it from your member controls.`;
const launch = row(1, LAUNCH, { role: "you" });
const ofAccord = { accordLaunchMessageId: launch.id };
const collected = (more: Partial<Row>): Row => row(2, "@taylor created draft collection [Schedule](#artifact:a) · Drafts 0/3", more);
const published = (more: Partial<Row>): Row => row(3, "@taylor published [Schedule](#artifact:a) · v1 — Monday it is", more);
const plan = row(4, "User created artifact [Plan](#artifact:p) · v1");
const closed = (minute: number): Row => row(minute, "Accord folded: Schedule", { accordClosed: { launchMessageId: launch.id, title: "Schedule" } });

const CASES: Array<{ name: string; rows: Row[]; closedOnServer?: string[]; apart: string[]; newest?: string; pinned?: string }> = [
  { name: "the notes of an Accord's document stand in the Accord alone, those of another document in the chat",
    rows: [launch, collected(ofAccord), published(ofAccord), plan], apart: ["r2", "r3"], newest: "r1", pinned: "r1" },
  { name: "closed twice, on two devices, it leaves one line", rows: [launch, collected(ofAccord), closed(5), closed(6)], apart: ["r2", "r6"], newest: "r1" },
  { name: "closed by a line that is not on the phone", rows: [launch, collected(ofAccord)], closedOnServer: ["r1"], apart: ["r2"], newest: "r1" },
  { name: "one from before its notes named it keeps them in the chat", rows: [launch, collected({}), published({})], apart: [] },
  { name: "one without a document yet is only its first message", rows: [launch, plan], apart: [] }
];
for (const { name, rows, closedOnServer, apart, newest, pinned } of CASES) test(name, () => {
  const documents = documentsOf(rows, closedOnServer);
  assert.deepEqual([Object.keys(documents.apart).sort(), documents.newest?.launchId, documents.pinned?.launchId], [apart, newest, pinned]);
});

test("a note says who had signed when it was written, and a new version starts over", () => {
  const { marks } = documentsOf([plan, row(5, "@taylor signed [Plan](#artifact:p) v1 (1/2 signed)"), row(6, "@drew signed [Plan](#artifact:p) v1 (fully approved)"), row(7, "User revised [Plan](#artifact:p) · v2 — shorter")]);
  assert.deepEqual([marks.r5, marks.r6, marks.r7].map((mark) => [mark?.done, mark?.total, mark?.complete]), [[["taylor"], 2, false], [["taylor", "drew"], 2, true], [[], 2, false]]);
});

test("the note of a document's current version says how many of its questions wait", () => {
  const revised = row(7, "@taylor revised [Plan](#artifact:p) · v2 — shorter");
  assert.deepEqual(documentsOf([plan, revised], [], { openDecisions: [{ artifactId: "p", version: 2, open: 3 }] }).open, { r7: 3 });
});

test("a paper that became a Draft without a word in the chat says so on its newest note alone, with the questions that wait", () => {
  const revised = row(7, "@taylor revised [Plan](#artifact:p) · v2 — shorter");
  const { drafts, open } = documentsOf([plan, revised], [], { openDecisions: [{ artifactId: "p", version: 3, open: 1 }], papers: [{ artifactId: "p", headVersion: 3, status: "draft" }] });
  assert.deepEqual([drafts, open], [{ r7: true }, { r7: 1 }]);
});

test("an Accord started with a picture is a message, which shows it", () => {
  assert.deepEqual(launchOf(launch)?.members, ["drew", "gera"]);
  assert.equal(launchOf({ ...launch, attachments: [{ id: "i", filename: "a.png", mimeType: "image/png" }] as Row["attachments"] }), undefined);
});
