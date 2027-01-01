import assert from "node:assert/strict";
import test from "node:test";
import { accordLaunchGoesOn } from "./accordLaunchGoesOn";
import {
  ACCORD_CLOSED_SOURCE, accordClosedLaunchId, accordClosedLines, accordFoldedMessageIds, accordFoldedNoteKeys, accordLineOutcome, accordOfLaunch, accordsFrom,
  accordOfMessages, accordProgressFromNotes, accordProgressNoteHead, accordProgressStages, accordProgressStatus, dockedAccordOf, listedAccordsOf,
  isRepeatedAccordClosedLine, recordClosedAccords
} from "./accordProgress";
import { isChatMessageHiddenFromTimeline } from "./chatTimelineVisibility";
import { parseArtifactNoteCard } from "./artifactNoteCard";
import type { AccordRecord, ChatMessage } from "./types";

const LAUNCH = "launch-1";
const card = { facilitator: "fable", members: ["argon"], subject: "Sell now or hold?" };
const ref = "[Applied Materials: sell or hold](#artifact:art-1)";
const filed = (content: string, launch = LAUNCH) => ({ content, accordLaunchMessageId: launch });

const created = filed(`@fable created draft collection ${ref} · Drafts 0/2`);
const fableDraft = filed(`@fable submitted a draft to ${ref} · Submitted`);
const argonDraft = filed(`@argon submitted a draft to ${ref} · Submitted`);
const v1 = filed(`@fable published ${ref} · v1 — Sell before the Nov 12 earnings, unless you are in it for years.`);
const fableSignsV1 = filed(`@fable signed ${ref} v1 (1/2 signed)`);
const v2 = filed(`@fable revised ${ref} · v2 — Hold only if all four are true; otherwise sell.`);
const fableSignsV2 = filed(`@fable signed ${ref} v2 (1/2 signed)`);
const argonSignsV2 = filed(`@argon signed ${ref} v2 (fully approved)`);

test("a publication carries its version's note, and a note without one still reads", () => {
  assert.equal(parseArtifactNoteCard(v1.content)?.note, "Sell before the Nov 12 earnings, unless you are in it for years.");
  assert.deepEqual(parseArtifactNoteCard(`@fable published ${ref} · v1`)?.details, ["v1"]);
});

test("the Accord's stages follow its notes: drafts, a version with its note, signatures, the outcome", () => {
  assert.equal(accordProgressFromNotes(LAUNCH, card, []), undefined, "nothing filed yet: the card stays as it was");

  const drafting = accordProgressFromNotes(LAUNCH, card, [created, fableDraft])!;
  assert.deepEqual(drafting.drafts, { authors: ["fable", "argon"], submitted: ["fable"], state: "active" });
  assert.equal(drafting.publishState, "todo");
  assert.equal(drafting.signatures.state, "todo");
  assert.equal(accordProgressStatus(drafting), "Draft · 1 of 2 proposals");

  const allIn = accordProgressFromNotes(LAUNCH, card, [created, fableDraft, argonDraft])!;
  assert.equal(allIn.drafts.state, "done");
  assert.equal(allIn.publishState, "active", "every draft is in: the facilitator is writing v1");

  const signing = accordProgressFromNotes(LAUNCH, card, [created, fableDraft, argonDraft, v1, fableSignsV1])!;
  assert.deepEqual(signing.version, { number: 1, author: "fable", note: "Sell before the Nov 12 earnings, unless you are in it for years." });
  assert.deepEqual(signing.signatures, { signers: ["fable", "argon"], signed: ["fable"], given: 1, total: 2, state: "active" });
  assert.equal(signing.reached, false);
  assert.equal(accordProgressStatus(signing), "v1 · 1/2 signed");

  // A revision waits for every signature again, with its own note.
  const revised = accordProgressFromNotes(LAUNCH, card, [created, fableDraft, argonDraft, v1, fableSignsV1, v2])!;
  assert.equal(revised.version?.number, 2);
  assert.equal(revised.version?.note, "Hold only if all four are true; otherwise sell.");
  assert.deepEqual(revised.signatures.signed, []);

  const reached = accordProgressFromNotes(LAUNCH, card, [created, fableDraft, argonDraft, v1, fableSignsV1, v2, fableSignsV2, argonSignsV2])!;
  assert.equal(reached.reached, true);
  assert.equal(reached.signatures.state, "done");
  assert.equal(accordProgressStatus(reached), "Signed 2/2");
});

test("a signature on an older version, a withdrawn draft and another Accord's notes change nothing", () => {
  const late = filed(`@argon signed ${ref} v1 (2/2 signed)`);
  const progress = accordProgressFromNotes(LAUNCH, card, [created, fableDraft, argonDraft, v1, v2, late])!;
  assert.deepEqual(progress.signatures.signed, [], "a v1 signature does not count for v2");

  const withdrawn = accordProgressFromNotes(LAUNCH, card, [created, fableDraft, filed(`@fable withdrew a draft from ${ref} · Withdrawn`)])!;
  assert.deepEqual(withdrawn.drafts.submitted, []);

  assert.equal(accordProgressFromNotes(LAUNCH, card, [filed(`@fable created draft collection ${ref} · Drafts 0/2`, "launch-2")]), undefined);
});

test("reached is only what the document says: a signer beyond the Accord's people keeps it open", () => {
  // The User approved a third signer: the card's two people signing is 2/3.
  const signing = accordProgressFromNotes(LAUNCH, card, [
    created, fableDraft, argonDraft, v1,
    filed(`@fable signed ${ref} v1 (1/3 signed)`),
    filed(`@argon signed ${ref} v1 (2/3 signed)`)
  ])!;
  assert.equal(signing.reached, false);
  assert.equal(accordProgressStatus(signing), "v1 · 2/3 signed");
  const done = accordProgressFromNotes(LAUNCH, card, [
    created, fableDraft, argonDraft, v1,
    filed(`@fable signed ${ref} v1 (1/3 signed)`),
    filed(`@argon signed ${ref} v1 (2/3 signed)`),
    filed(`@nova signed ${ref} v1 (fully approved)`)
  ])!;
  assert.equal(done.reached, true);
  assert.deepEqual(done.signatures.signers, ["fable", "argon", "nova"], "whoever signed shows");
  assert.equal(accordProgressStatus(done), "Signed 3/3");
  // A version created already published is a version too.
  assert.equal(accordProgressFromNotes(LAUNCH, card, [filed(`@fable created artifact ${ref} · v1`)])!.version?.number, 1);
  // Handles read as the chat writes them.
  const mixed = accordProgressFromNotes(LAUNCH, { ...card, facilitator: "@Fable", members: ["fable", "Argon"] }, [created])!;
  assert.deepEqual(mixed.drafts.authors, ["fable", "argon"]);
});

test("a note written without the link still counts for its document, and every Accord document's notes leave the chat", () => {
  // @argon's device was on an older version: its note carries no link.
  const unlinked = { content: `@argon submitted a draft to ${ref} · Submitted` };
  const progress = accordProgressFromNotes(LAUNCH, card, [created, fableDraft, unlinked])!;
  assert.deepEqual(progress.drafts.submitted, ["fable", "argon"]);
  const other = { content: "@fable created artifact [Notes](#artifact:art-9) · v1" };
  const notes = [created, fableDraft, unlinked, other].map((note, index) => ({ key: `k${index}`, ...note }));
  assert.deepEqual([...accordFoldedNoteKeys(notes)], ["k0", "k1", "k2"], "a document filed under no Accord keeps its card");

  // The facilitator made the document again: the card follows the newest;
  // both documents' notes stay out of the chat (they are in the documents).
  const again = "[Applied Materials v2](#artifact:art-2)";
  const second = [created, fableDraft, filed(`@fable created draft collection ${again} · Drafts 0/2`), filed(`@fable submitted a draft to ${again} · Submitted`)];
  assert.equal(accordProgressFromNotes(LAUNCH, card, second)!.artifactId, "art-2");
  assert.deepEqual([...accordFoldedNoteKeys(second.map((note, index) => ({ key: `k${index}`, ...note })))], ["k0", "k1", "k2", "k3"]);
});

test("the chat's folded notes: worked out from the loaded messages once per list", () => {
  const at = "2026-11-08T10:00:00Z";
  const launch = {
    id: LAUNCH, role: "user", createdAt: at,
    content: [
      "@fable /accord", "", "Subject:", "Sell now or hold?", "", "Selected accord members: argon.",
      "Run the accord skill for exactly those selected members and this subject. Use app_chat_request_participants for those members only. The app has enabled request-members permission for you in this chat; the user can revoke it from your member controls."
    ].join("\n")
  };
  const note = (id: string, input: { content: string; accordLaunchMessageId?: string }) => ({
    id, role: "system", createdAt: at, content: input.content,
    metadata: { appMessageSource: "app_artifact_note", ...(input.accordLaunchMessageId ? { accordLaunchMessageId: input.accordLaunchMessageId } : {}) }
  });
  const messages = [launch, note("n1", created), note("n2", fableDraft), note("n3", { content: "@fable created artifact [Notes](#artifact:art-9) · v1" })];
  assert.deepEqual([...accordFoldedMessageIds(messages)], ["n1", "n2"]);
  assert.equal(accordFoldedMessageIds(messages), accordFoldedMessageIds(messages), "the same list is not read twice");
  assert.deepEqual([...accordFoldedMessageIds(messages.slice(1))], ["n1", "n2"], "also without the launch loaded");
});

test("the stages carry the same words on both screens", () => {
  const stages = accordProgressStages(accordProgressFromNotes(LAUNCH, card, [created, fableDraft, argonDraft, v1, fableSignsV1])!);
  assert.deepEqual(stages.map((stage) => [stage.label, stage.state, stage.detail ?? ""]), [
    ["Proposals", "done", "Each member answered without seeing the others"],
    ["v1 published", "done", "by @fable"],
    ["Signatures", "active", ""],
    ["Accord reached", "todo", ""]
  ]);
  assert.deepEqual(stages[2]!.members, [{ handle: "fable", given: true, waiting: true }, { handle: "argon", given: false, waiting: true }]);
});

test("a version published without a note names itself, not an empty note", () => {
  assert.equal(accordProgressNoteHead({ number: 1, author: "fable", note: "Sell." }), "v1 · note by @fable");
  assert.equal(accordProgressNoteHead({ number: 1, author: "fable" }), "v1 by @fable");
});

test("the pinned Accord is the chat's newest, also when only its notes are loaded", () => {
  const launchCard = { facilitator: "fable", members: ["argon"] };
  const at = (minute: number) => `2026-11-08T10:${String(minute).padStart(2, "0")}:00Z`;
  const notes = [
    { ...created, createdAt: at(1), accordLaunch: launchCard },
    { ...fableDraft, createdAt: at(2), accordLaunch: launchCard }
  ];
  // A long chat: the launch is not among the loaded messages; its notes say who is in it.
  const docked = dockedAccordOf(accordsFrom([], notes))!;
  assert.equal(docked.launchId, LAUNCH);
  assert.deepEqual(docked.progress.drafts.authors, ["fable", "argon"]);
  // A newer Accord has started and has no document yet: the older one is not pinned in its place.
  assert.equal(dockedAccordOf(accordsFrom([{ id: "launch-new", card, createdAt: at(5) }], notes)), undefined);
  // Notes from before the link name no launch: nothing is pinned.
  assert.equal(dockedAccordOf(accordsFrom([], [{ content: created.content, createdAt: at(1) }])), undefined);
});

test("every Accord that is not over is listed, the newest first, and the newest also once it is (the User, 2026-12-30)", () => {
  const at = (minute: number) => `2026-12-30T10:${String(minute).padStart(2, "0")}:00Z`;
  const launches = [1, 2, 3].map((minute) => ({ id: `launch-${minute}`, card, createdAt: at(minute) }));
  const of = (launch: number, text: string) => ({ ...filed(`@fable ${text.replace("REF", `[Doc ${launch}](#artifact:doc-${launch})`)}`, `launch-${launch}`), createdAt: at(10 + launch), accordLaunch: { facilitator: "fable", members: ["argon"] } });
  const listed = (notes: ReturnType<typeof of>[], goingOn: string[] = [], known = launches) => listedAccordsOf(accordsFrom(known, notes), (id) => goingOn.includes(id)).map(({ launchId }) => launchId);
  const started = (launch: number) => of(launch, "created draft collection REF · Drafts 0/2");
  const signed = (launch: number) => [started(launch), of(launch, "published REF · v1"), of(launch, "signed REF v1 (fully approved)")];
  assert.deepEqual(listed([], ["launch-3", "launch-2"]), ["launch-3", "launch-2"], "before any document, while their turns go on");
  assert.deepEqual(listed([started(1), started(2)]), ["launch-2", "launch-1"], "the newest ended without a document");
  assert.deepEqual(listed([...signed(1), started(2), started(3)]), ["launch-3", "launch-2"], "an older finished one leaves the list");
  assert.deepEqual(listed([started(2), ...signed(3)]), ["launch-3", "launch-2"], "the newest stays when finished");
  assert.deepEqual(listed([...signed(1), of(1, "revised REF · v2 — again"), started(3)]), ["launch-3", "launch-1"], "a new version waits for its signatures");
  assert.deepEqual(listed([started(1), of(1, "archived artifact REF"), started(3)]), ["launch-3"], "its document archived, nobody goes on with it");
  // A long chat: neither the launch nor the version is among the loaded messages.
  assert.deepEqual(listed([of(1, "signed REF v3 (1/2 signed)"), started(3)], [], [launches[2]!]), ["launch-3", "launch-1"]);
  assert.deepEqual(listed([started(3), of(1, "signed REF v3 (fully approved)")], [], [launches[2]!]), ["launch-3", "launch-1"], "finished, and pinned as the newest by its notes: listed as well");
  assert.deepEqual(listed([of(1, "signed REF v3 (fully approved)"), started(2)], [], []), ["launch-2"]);
});

test("a launch without a document goes on while its facilitator works on it or is to be called on it again", () => {
  type Reply = { status?: string; metadata?: Record<string, unknown> };
  const message = (index: number, { status = "done", metadata = {} }: Reply) =>
    ({ id: `m${index}`, role: "participant", participantId: "lead", content: "", createdAt: `2026-12-30T10:0${index}:00Z`, status, metadata: { sourceMessageId: "launch", threadId: "launch", ...metadata } }) as unknown as ChatMessage;
  const goesOn = (replies: Reply[], { members = ["lead"], waits = [] as string[], since = "2026-12-30T10:00:30Z" } = {}) =>
    accordLaunchGoesOn("launch", replies.map((reply, index) => message(index, reply)), members.map((id) => ({ id })), new Map(waits.map((id) => [id, since])));
  const elsewhere = { sourceMessageId: "other", threadId: "other" };
  const later = { sourceMessageId: "later", threadId: "later" };
  const asked = (status: string, more = {}, threadId = "launch") => ({ metadata: { sourceMessageId: "x", threadId, participantRequest: { resumeRequester: true, items: [{ status }], ...more } } });
  const running = { status: "pending" };
  const joined = { metadata: { turnContinues: true } };
  const joinedElsewhere = { metadata: { ...elsewhere, turnContinues: true } };
  const post = { metadata: { sourceMessageId: undefined } };
  assert.deepEqual([
    goesOn([running]), goesOn([{ status: "pending", metadata: { queuedBehind: "m9" } }]),
    goesOn([{}, asked("running")]), goesOn([{}, asked("pending_approval")]), goesOn([{}], { waits: ["lead"] }),
    goesOn([{ metadata: { selfCompaction: { state: "waiting" } } }]), goesOn([joined, { status: "pending", metadata: elsewhere }]),
    goesOn([joined, joinedElsewhere, { status: "pending", metadata: elsewhere }]),
    // The answers are in, the turn they start is not in the chat yet.
    goesOn([{}, asked("answered")]),
    // Send now, over a message that waits in the queue, and past a post of its own.
    goesOn([joined, { status: "pending", metadata: { ...later, turnQueued: true } }, { status: "pending", metadata: elsewhere }]),
    goesOn([joined, post, { status: "pending", metadata: elsewhere }]),
    // Two joined at once: the turn is in the second, and the first is not marked so yet.
    goesOn([joined, { status: "pending", metadata: { ...elsewhere, runId: "run-1" } }, { status: "pending", metadata: { ...later, runId: "run-2", continuesRunIds: ["run-1"] } }]),
    // What it asked, or asks her, after another message joined the turn.
    goesOn([joined, { metadata: elsewhere }], { waits: ["lead"] }), goesOn([joined, { metadata: elsewhere }, asked("running", {}, "other")])
  ], Array(14).fill(true));
  assert.deepEqual([
    goesOn([]), goesOn([{}]), goesOn([{ status: "error", metadata: { terminalReason: "user-stopped" } }]), goesOn([running], { members: ["argon"] }),
    goesOn([{}, asked("answered", { autoResumeMessageId: "r" })]), goesOn([{}, asked("running", { requesterResumeEnded: { reason: "stopped" } })]),
    goesOn([{ metadata: { selfCompaction: { state: "ended" } } }]), goesOn([{}, { status: "pending", metadata: elsewhere }]), goesOn([{}, { metadata: elsewhere }], { waits: ["lead"] }),
    goesOn([{ status: "error", metadata: { terminalReason: "user-stopped" } }], { waits: ["lead"] }),
    // The turn that went on in other work ended: a later turn is not the launch's.
    goesOn([joined, { metadata: elsewhere }, { status: "pending", metadata: later }]),
    goesOn([joined, { status: "pending", metadata: { ...later, takenAt: "2026-12-30T10:09:00Z" } }, { metadata: elsewhere }]),
    goesOn([{}, asked("denied")]), goesOn([{}, asked("answered"), { metadata: elsewhere }]),
    // It went on after its compaction and ended: the phone can hold the mark for longer.
    goesOn([{ metadata: { selfCompaction: { state: "waiting" } } }, {}]),
    goesOn([{ status: "error", metadata: { terminalReason: "user-stopped" } }, post], { waits: ["lead"] }),
    goesOn([joined, { status: "error", metadata: { ...elsewhere, terminalReason: "user-stopped" } }], { waits: ["lead"] }),
    // Her card from before the launch, and a turn that ended before the message sent into it was taken.
    goesOn([{}], { waits: ["lead"], since: "2026-12-30T09:00:00Z" }),
    goesOn([{ metadata: { runId: "run-1" } }, { status: "pending", metadata: { ...elsewhere, runId: "run-2", continuesRunIds: ["run-1"] } }])
  ], Array(19).fill(false));
});

test("an Accord's notes stay out of the chat, also without its launch loaded", () => {
  const at = "2026-11-08T10:00:00Z";
  const note = (id: string, input: { content: string; accordLaunchMessageId?: string }) => ({
    id, role: "system", createdAt: at, content: input.content,
    metadata: { appMessageSource: "app_artifact_note", accordLaunchMessageId: input.accordLaunchMessageId, accordLaunch: { facilitator: "fable", members: ["argon"] } }
  });
  const messages = [note("n1", created), note("n2", fableDraft)];
  assert.deepEqual([...accordFoldedMessageIds(messages)], ["n1", "n2"]);
});

test("a closed Accord's line: read only from its own shape, one per Accord, shown on the timeline (the User, 2026-11-16)", () => {
  const line = (id: string, launchMessageId: unknown = LAUNCH) => ({
    id, role: "system", content: "Accord folded: Sell or hold", createdAt: "2026-11-16T10:00:00.000Z",
    metadata: { appMessageSource: ACCORD_CLOSED_SOURCE, accordClosed: { launchMessageId } }
  });
  assert.equal(accordClosedLaunchId(line("a")), LAUNCH);
  assert.equal(accordClosedLaunchId({ ...line("a"), role: "participant" }), undefined, "only the app's line");
  assert.equal(accordClosedLaunchId(line("a", 42)), undefined, "written by another device: a string, or not a line");
  assert.equal(accordClosedLaunchId(line("a", "")), undefined);
  assert.equal(accordClosedLaunchId({ ...line("a"), metadata: { appMessageSource: "app_artifact_note", accordClosed: { launchMessageId: LAUNCH } } }), undefined);
  const messages = [line("first"), line("second"), line("other", "launch-2")];
  assert.deepEqual([...accordClosedLines(messages)], [[LAUNCH, "first"], ["launch-2", "other"]]);
  assert.equal(accordClosedLines(messages), accordClosedLines(messages), "worked out once per list");
  assert.deepEqual(messages.map((message) => isRepeatedAccordClosedLine(messages, message)), [false, true, false]);
  assert.equal(isChatMessageHiddenFromTimeline(line("first") as never), false, "her line is on the timeline, as an artifact note is");
});

test("a copy whose messages change in place records its folded Accords anew on every save", () => {
  const line = (id: string, launchMessageId: string, extra: Record<string, unknown> = {}) => ({
    id, role: "system", content: "Accord folded", createdAt: "2026-11-16T10:00:00.000Z",
    metadata: { appMessageSource: ACCORD_CLOSED_SOURCE, accordClosed: { launchMessageId }, ...extra }
  });
  const conversation = { messages: [line("a", "launch-1")] as Array<ReturnType<typeof line>>, metadata: {} as Record<string, unknown> };
  recordClosedAccords(conversation);
  assert.deepEqual(conversation.metadata.accordClosedLaunchIds, ["launch-1"]);
  // The same list, grown in place (the computer's and the server's copies).
  conversation.messages.push(line("b", "launch-2"), line("c", "launch-2"), line("d", "launch-3", { serverRejected: "no" }));
  recordClosedAccords(conversation);
  assert.deepEqual(conversation.metadata.accordClosedLaunchIds, ["launch-1", "launch-2"], "a refused line is not recorded; one per Accord");
  conversation.messages.splice(0, conversation.messages.length);
  recordClosedAccords(conversation);
  assert.equal("accordClosedLaunchIds" in conversation.metadata, false);
});

test("a closed Accord's card is worked out for its own launch, also an older one, also without its launch loaded", () => {
  const launches = [{ id: LAUNCH, card, createdAt: "2026-11-01T10:00:00.000Z" }];
  const notes = [created, fableDraft, argonDraft, v1, fableSignsV1].map((note) => ({ ...note, createdAt: "2026-11-01T10:00:00.000Z" }));
  const accord = accordOfLaunch(launches, notes, LAUNCH)!;
  assert.equal(accord.launchId, LAUNCH);
  assert.deepEqual(accord.card, card);
  assert.equal(accordLineOutcome(accord.progress), "v1 · 1/2 signed");
  // A newer Accord is pinned now; the older one's line still opens its own card.
  const newer = filed(`@argon created draft collection [Other](#artifact:art-9) · Drafts 0/1`, "launch-2");
  assert.equal(accordOfLaunch(launches, [...notes, { ...newer, createdAt: "2026-11-02T10:00:00.000Z" }], LAUNCH)?.progress.artifactId, "art-1");
  // Without its launch: the card from what its notes say of it.
  const withPeople = notes.map((note) => ({ ...note, accordLaunch: { facilitator: "fable", members: ["argon"] } }));
  assert.deepEqual(accordOfLaunch([], withPeople, LAUNCH)?.card, { facilitator: "fable", members: ["argon"], subject: "" });
  assert.equal(accordOfLaunch([], notes, LAUNCH), undefined, "nothing says who is in it");
  const early = accordOfLaunch(launches, [], LAUNCH)!.progress;
  assert.deepEqual([early.artifactId, early.title, accordProgressStatus(early)], [undefined, card.subject, "Draft · 0 of 2 proposals"], "no document yet: what its launch says");
  const pointing = { ...card, subject: "Approve [Plan](#artifact:art-7) as it is\nBy Friday" };
  assert.equal(accordOfLaunch([{ ...launches[0]!, card: pointing }], [], LAUNCH)?.progress.title, "Approve Plan as it is", "in words, no markup");
  const reached = accordOfLaunch(launches, [...notes, v2, fableSignsV2, argonSignsV2], LAUNCH)!;
  assert.equal(accordLineOutcome(reached.progress), "Accord reached · v2");
  // The same over a chat's messages.
  const messages = [
    { id: LAUNCH, role: "user", content: "", createdAt: "2026-11-01T09:00:00.000Z" },
    ...notes.map((note, index) => ({ id: `n${index}`, role: "system", content: note.content, createdAt: note.createdAt,
      metadata: { appMessageSource: "app_artifact_note", accordLaunchMessageId: LAUNCH, accordLaunch: { facilitator: "fable", members: ["argon"] } } }))
  ];
  assert.equal(accordOfMessages(messages, LAUNCH)?.progress.version?.number, 1);
});

test("where an Accord stands is what its document's record says, whatever is loaded of its notes", () => {
  const at = (minute: number) => `2026-12-31T10:${String(minute).padStart(2, "0")}:00Z`;
  const people = { facilitator: "fable", members: ["argon", "xenon"] };
  const collecting: AccordRecord = { launchMessageId: LAUNCH, artifactId: "art-1", name: "Hold", owner: "fable", createdAt: at(1), draftAuthors: ["fable", "argon", "xenon"], submitted: ["fable", "argon"], requiredSigners: [], signed: [] };
  const published: AccordRecord = { ...collecting, version: { number: 2, author: "fable", note: "Hold" }, requiredSigners: ["fable", "argon", "user"], signed: ["fable", "user"] };
  const read = (record: AccordRecord, notes: Parameters<typeof accordsFrom>[1] = []) => accordsFrom([], notes, [record])[0]!;
  const status = (record: AccordRecord) => accordProgressStatus(read(record).progress);
  // The first draft's note is above the loaded messages.
  const second = [{ ...argonDraft, createdAt: at(3), accordLaunch: people }];
  assert.equal(accordProgressStatus(accordsFrom([], second)[0]!.progress), "Draft · 1 of 3 proposals");
  assert.equal(accordProgressStatus(read(collecting, second).progress), "Draft · 2 of 3 proposals");
  assert.deepEqual([status(published), read(published).progress.signatures.signers, read(published).progress.version?.note], ["v2 · 2/3 signed", ["fable", "argon", "user"], "Hold"]);
  // A signer who has not signed was taken off the list: no note tells of it.
  const reached = { ...published, requiredSigners: ["fable", "user"] };
  assert.deepEqual([status(reached), read(reached).progress.over], ["Signed 2/2", true]);
  assert.deepEqual([read({ ...collecting, archived: true }).progress.over, read({ ...published, requiredSigners: [], signed: [] }).progress.reached], [true, false]);

  // Nothing of it is loaded: listed while it goes on, never pinned above the composer; its closing line knows its outcome.
  const above = accordsFrom([], [], [collecting]);
  assert.deepEqual([above[0]!.card, dockedAccordOf(above), listedAccordsOf(above, () => false).length], [{ ...people, subject: "" }, undefined, 1]);
  assert.deepEqual(listedAccordsOf(accordsFrom([], [], [reached]), () => false), []);
  assert.equal(accordLineOutcome(accordOfLaunch([], [], LAUNCH, [reached])!.progress), "Accord reached · v2");
  const later = [{ id: "launch-2", card, createdAt: at(9) }];
  const other = { ...created, accordLaunchMessageId: "launch-2", content: created.content.replace("art-1", "art-2"), createdAt: at(10) };
  const both = accordsFrom(later, [other], [collecting]);
  assert.deepEqual([dockedAccordOf(both)?.launchId, listedAccordsOf(both, () => false).map(({ launchId }) => launchId)], ["launch-2", ["launch-2", LAUNCH]]);
  // Until the records are read the notes of an Accord started above the loaded messages settle nothing; those of a loaded one do.
  assert.deepEqual(accordsFrom(later, [...second, other], "reading").map(({ launchId, unsure }) => [launchId, unsure]), [["launch-2", undefined], [LAUNCH, true]]);
  // Of several documents of one launch the newest that collects drafts counts, whatever paper was made on the side.
  const several = [{ ...reached, archived: true as const }, { ...collecting, artifactId: "art-3", createdAt: at(2) }, { ...reached, artifactId: "side-paper", draftAuthors: [], createdAt: at(3) }];
  for (const records of [several, [...several].reverse()]) assert.equal(accordsFrom([], [], records)[0]!.progress.artifactId, "art-3");
});
