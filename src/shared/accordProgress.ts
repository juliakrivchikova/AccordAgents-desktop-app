import { accordLaunchCardForMessage, accordLaunchTitleAndBody, type AccordLaunchCard } from "./accordLaunchCard";
import { parseArtifactNoteCard, type ArtifactNoteCard } from "./artifactNoteCard";
import { ARTIFACT_NOTE_MESSAGE_SOURCE, proposalsIn } from "./artifacts";
import { type AppText, appSentence } from "./i18n/appText";
import { linkedTextWords } from "./markdownInline";
import type { AccordRecord, ArtifactSummary } from "./types/artifacts";

// One card per Accord (the User, 2026-11-08): the launch card shows where the
// Accord stands, as the record of its document says it (AccordRecord): a chat
// is loaded from its end, so the notes at hand can be only the last of them.
// Without a record (an older server) it is worked out from those notes, and
// the notes of every Accord's document leave the timeline. The app files a note under the launch
// (metadata.accordLaunchMessageId) when the facilitator's document records
// the launch it was started for; that names the document, and every note of
// that document counts, also one written without the link (a device on an
// older version, a copy that failed to update). The card pinned above the
// composer shows the chat's newest Accord; the others are in their documents.
// The same reading on the desktop and the phone, over the same records and
// notes, so the two cannot drift apart. Accords from before the link keep their notes.

export type AccordStepState = "done" | "active" | "todo";

export interface AccordProgress {
  /** None before the Accord has a document: only its launch is known. */
  artifactId?: string;
  /** The document's name as the newest note gives it; before it, the first
   *  line of the subject. */
  title: string;
  /** Who proposes a text (the facilitator and every member, as the Accord
   *  skill sets it up) and who has submitted one. */
  drafts: { authors: string[]; submitted: string[]; state: AccordStepState };
  /** The newest published version, once there is one. */
  version?: { number: number; author: string; note?: string };
  publishState: AccordStepState;
  /** Who signs: the Accord's people and anyone else who signed; `total` is
   *  the count the notes give (it can name signers the card does not). */
  signatures: { signers: string[]; signed: string[]; given: number; total: number; state: AccordStepState };
  reached: boolean;
  /** Nothing is left to wait for: every signature is in, also when the
   *  version they are on is above the loaded notes, or its document is
   *  archived. */
  over: boolean;
}

export interface AccordNoteInput {
  content: string;
  accordLaunchMessageId?: unknown;
  /** Who leads the Accord and who is in it, as the note carries them. */
  accordLaunch?: unknown;
  createdAt?: string;
}

export interface AccordLaunchInput {
  id: string;
  card: AccordLaunchCard;
  createdAt: string;
}

export interface DockedAccord {
  launchId: string;
  card: AccordLaunchCard;
  progress: AccordProgress;
  /** Neither its launch nor a note of it is loaded: known by its document's record alone. */
  above?: true;
  /** Its records are still being read and its launch is above the loaded messages: how far it is is not known yet. */
  unsure?: true;
}

/** The records of a chat's Accord documents, or that they are still being read. */
type AccordRecords = readonly AccordRecord[] | "reading";

function launchFromNote(value: unknown): AccordLaunchCard | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { facilitator, members } = value as { facilitator?: unknown; members?: unknown };
  return typeof facilitator === "string" && facilitator && Array.isArray(members) && members.every((member) => typeof member === "string")
    ? { facilitator, members: members as string[], subject: "" }
    : undefined;
}

function launchFromRecord({ owner, draftAuthors }: AccordRecord): AccordLaunchCard {
  return { facilitator: owner, members: draftAuthors.filter((author) => author !== owner), subject: "" };
}

/** By launch, the record of its document, chosen as documentsByLaunch does: the newest that collects drafts, or without one the newest of all. */
function recordsByLaunch(records: AccordRecords): Map<string, AccordRecord> {
  const byLaunch = new Map<string, AccordRecord>();
  for (const record of records === "reading" ? [] : records) {
    const known = byLaunch.get(record.launchMessageId);
    const collects = Number(record.draftAuthors.length > 0) - Number((known?.draftAuthors.length ?? 0) > 0);
    if (!known || collects > 0 || (collects === 0 && known.createdAt <= record.createdAt)) byLaunch.set(record.launchMessageId, record);
  }
  return byLaunch;
}

function accordOf(launchId: string, card: AccordLaunchCard, notes: AccordNoteInput[], record: AccordRecord | undefined, records: AccordRecords): DockedAccord {
  const progress = record ? progressFromRecord(card, record) : accordProgressFromNotes(launchId, card, notes) ?? progressFromDocument(card, undefined, []);
  // The notes of a loaded launch are all loaded with it.
  return { launchId, card, progress, ...(records === "reading" && !card.subject ? { unsure: true } : {}) };
}

/** The chat's Accords, the newest first, whether their launch is among the
 *  loaded messages, only their notes are (a long chat), or neither, only the
 *  records of their documents. One without a document yet is what its launch
 *  says. */
export function accordsFrom(launches: AccordLaunchInput[], notes: AccordNoteInput[], records: AccordRecords = []): DockedAccord[] {
  const candidates = new Map<string, { card: AccordLaunchCard; at: string; above?: true }>();
  for (const launch of launches) candidates.set(launch.id, { card: launch.card, at: launch.createdAt });
  for (const note of notes) {
    const id = typeof note.accordLaunchMessageId === "string" ? note.accordLaunchMessageId : "";
    const card = id && !candidates.has(id) ? launchFromNote(note.accordLaunch) : undefined;
    if (card) candidates.set(id, { card, at: note.createdAt ?? "" });
  }
  const recorded = recordsByLaunch(records);
  for (const [id, record] of recorded) {
    if (!candidates.has(id)) candidates.set(id, { card: launchFromRecord(record), at: record.createdAt, above: true });
  }
  // Of two of one moment the later in the list is the newer: the sort keeps their order.
  return [...candidates].reverse().sort(([, left], [, right]) => (left.at === right.at ? 0 : left.at < right.at ? 1 : -1))
    .map(([launchId, { card, above }]) => ({ ...accordOf(launchId, card, notes, recorded.get(launchId), records), ...(above ? { above } : {}) }));
}

/** A chat's papers, each that is an Accord's document with the record of it. */
export function withAccords(papers: ArtifactSummary[], records: readonly AccordRecord[]): ArtifactSummary[] {
  const byPaper = new Map(records.map((accord) => [accord.artifactId, accord]));
  return papers.map((paper) => (byPaper.has(paper.id) ? { ...paper, accordRecord: byPaper.get(paper.id) } : paper));
}

/** The Accord pinned above the composer: the newest (of accordsFrom) of
 *  those the loaded messages tell of. Undefined while it has no document yet:
 *  a finished older one does not stand in for it. */
export function dockedAccordOf(accords: readonly DockedAccord[]): DockedAccord | undefined {
  const newest = accords.find(({ above }) => !above);
  return newest?.progress.artifactId ? newest : undefined;
}

/** The Accords listed with the chat's sessions, of accordsFrom (the User,
 *  2026-12-30): every one that is not over, from its launch on, and the one
 *  that stands above the composer (dockedAccordOf) also once it is. `goesOn`: whether a launch without a
 *  document still goes on (accordLaunchGoesOn). */
export function listedAccordsOf(accords: readonly DockedAccord[], goesOn: (launchId: string) => boolean): DockedAccord[] {
  // Of a launch above the loaded messages only the notes or the record are
  // known, which can be later than a newer launch: it is older than every
  // loaded one, whose card has its subject.
  const [loaded, above] = [accords.filter(({ card }) => card.subject), accords.filter(({ card }) => !card.subject)];
  const docked = dockedAccordOf(accords);
  return [...loaded, ...above].filter((accord) => (accord.progress.artifactId ? !accord.progress.over || accord === docked : goesOn(accord.launchId)));
}

const VERSION = /^v(\d+)$/;
const SIGNED_COUNT = /^(\d+)\/(\d+) signed$/;

// Parsed once per list of notes: a render asks for several Accords' cards
// (the pinned one, each closed one's line) over the same notes.
const parsedByNotes = new WeakMap<readonly AccordNoteInput[], Array<{ note: ArtifactNoteCard; launchId?: string }>>();

function parsedNotes(notes: AccordNoteInput[]): Array<{ note: ArtifactNoteCard; launchId?: string }> {
  const known = parsedByNotes.get(notes);
  if (known) return known;
  const result: Array<{ note: ArtifactNoteCard; launchId?: string }> = [];
  for (const input of notes) {
    const note = parseArtifactNoteCard(input.content);
    if (note) {
      result.push({ note, ...(typeof input.accordLaunchMessageId === "string" && input.accordLaunchMessageId ? { launchId: input.accordLaunchMessageId } : {}) });
    }
  }
  parsedByNotes.set(notes, result);
  return result;
}

/** The document each launch's card shows, by launch id: the newest draft
 *  collection filed under it (or, without one in the list, the newest
 *  document any of its notes names). */
function documentsByLaunch(notes: Array<{ note: ArtifactNoteCard; launchId?: string }>): Map<string, string> {
  const byLaunch = new Map<string, string>();
  for (const { note, launchId } of notes) {
    if (launchId && (note.action === "created-collection" || !byLaunch.has(launchId))) {
      byLaunch.set(launchId, note.artifactId);
    }
  }
  return byLaunch;
}

/** The Accord's progress from the chat's artifact notes, read in the order
 *  given (the timeline's). Undefined while no note is filed under it. */
export function accordProgressFromNotes(
  launchMessageId: string,
  card: AccordLaunchCard,
  notes: AccordNoteInput[]
): AccordProgress | undefined {
  const parsed = parsedNotes(notes);
  const artifactId = documentsByLaunch(parsed).get(launchMessageId);
  return artifactId ? progressFromDocument(card, artifactId, parsed.flatMap(({ note }) => (note.artifactId === artifactId ? note : []))) : undefined;
}

/** `notes`: those of its document alone. Without one it is as its launch leaves it: nobody's draft is in. */
function progressFromDocument(card: AccordLaunchCard, artifactId: string | undefined, notes: readonly ArtifactNoteCard[]): AccordProgress {
  const people = uniqueHandles([card.facilitator, ...card.members]);
  let title = linkedTextWords(accordLaunchTitleAndBody(card.subject).title);
  const submitted: string[] = [];
  let version: AccordProgress["version"];
  let signed: string[] = [];
  let signedCount: { done: number; total: number } | undefined;
  let fullyApproved = false;
  let approvedAbove = false;
  let archived = false;
  for (const note of notes) {
    title = note.label;
    const number = Number(VERSION.exec(note.details.find((detail) => VERSION.test(detail)) ?? "")?.[1] ?? NaN);
    switch (note.action) {
      case "submitted-draft":
        if (!submitted.includes(note.actor)) submitted.push(note.actor);
        break;
      case "withdrew-draft": {
        const index = submitted.indexOf(note.actor);
        if (index >= 0) submitted.splice(index, 1);
        break;
      }
      case "published":
      case "created":
      case "revised":
        if (Number.isFinite(number)) {
          // A new version waits for every signature again.
          version = { number, author: note.actor, ...(note.note ? { note: note.note } : {}) };
          signed = [];
          signedCount = undefined;
          fullyApproved = false;
        }
        break;
      case "archived":
      case "restored":
        archived = note.action === "archived";
        break;
      case "signed": {
        const count = note.details.map((detail) => SIGNED_COUNT.exec(detail)).find(Boolean);
        const isLast = note.details.includes("fully approved");
        if (!version) approvedAbove = isLast || Boolean(count && Number(count[1]) >= Number(count[2]));
        // A signature counts only on the version waiting for it.
        if (!version || number !== version.number) break;
        if (!signed.includes(note.actor)) signed.push(note.actor);
        if (count) signedCount = { done: Number(count[1]), total: Number(count[2]) };
        if (isLast) fullyApproved = true;
        break;
      }
      default:
        break;
    }
  }
  // Reached is what the document says: every required signature is in. The
  // card's people are not always the whole signer set (the User may approve
  // another signer), so it is never inferred from them.
  const reached = Boolean(version) && (fullyApproved || Boolean(signedCount && signedCount.done >= signedCount.total));
  const signers = uniqueHandles([...people, ...signed]);
  const total = Math.max(signedCount?.total ?? 0, signers.length);
  return progressOf({
    artifactId, title, authors: people, submitted, version, signers,
    signed: reached ? signers : signed,
    given: reached ? total : Math.max(signedCount?.done ?? 0, signed.length),
    total, reached,
    isOver: reached || (!version && approvedAbove) || archived
  });
}

function progressFromRecord(card: AccordLaunchCard, record: AccordRecord): AccordProgress {
  const people = uniqueHandles([card.facilitator, ...card.members]);
  const required = uniqueHandles(record.requiredSigners);
  // Nobody has to sign before the first version names who does.
  const signers = required.length > 0 ? required : people;
  const signed = signers.filter((signer) => record.signed.includes(signer));
  const reached = Boolean(record.version) && required.length > 0 && signed.length === required.length;
  return progressOf({
    artifactId: record.artifactId, title: record.name, authors: record.draftAuthors.length > 0 ? uniqueHandles(record.draftAuthors) : people, submitted: record.submitted,
    version: record.version, signers, signed, given: signed.length, total: signers.length, reached,
    isOver: reached || record.archived === true
  });
}

/** What the notes or the record say, as the card shows it. */
function progressOf(known: {
  artifactId?: string; title: string; authors: string[]; submitted: string[]; version?: AccordProgress["version"];
  signers: string[]; signed: string[]; given: number; total: number; reached: boolean; isOver: boolean;
}): AccordProgress {
  const { artifactId, title, authors, version, signers, given, total, reached } = known;
  const submitted = authors.filter((author) => known.submitted.includes(author));
  const allSubmitted = submitted.length === authors.length;
  return {
    ...(artifactId ? { artifactId } : {}),
    title,
    drafts: { authors, submitted, state: version || allSubmitted ? "done" : "active" },
    ...(version ? { version } : {}),
    publishState: version ? "done" : allSubmitted ? "active" : "todo",
    signatures: { signers, signed: signers.filter((signer) => known.signed.includes(signer)), given, total, state: reached ? "done" : version ? "active" : "todo" },
    reached,
    over: known.isOver
  };
}

/** The short state the card shows by its title: "Draft · 1 of 2 proposals", "v2 · 1/2 signed", "Signed 2/2". */
export function accordProgressStatus(progress: AccordProgress): AppText {
  const { total } = progress.signatures;
  if (progress.reached) return appSentence(`Signed ${total}/${total}`);
  if (progress.version) return appSentence(`v${progress.version.number} · ${progress.signatures.given}/${total} signed`);
  return proposalsIn(progress.drafts.submitted.length, progress.drafts.authors.length);
}

export interface AccordStageMember {
  handle: string;
  given: boolean;
  waiting: boolean;
}

export interface AccordStage {
  key: "drafts" | "publish" | "signatures" | "reached";
  state: AccordStepState;
  label: AppText;
  detail?: AppText;
  members: AccordStageMember[];
}

/** The card's stages in order, with their words: the same on both screens. */
export function accordProgressStages(progress: AccordProgress): AccordStage[] {
  const { drafts, version, signatures } = progress;
  const draftsDone = drafts.state === "done";
  return [
    {
      key: "drafts",
      state: drafts.state,
      label: "Proposals",
      detail: draftsDone ? "Each member answered without seeing the others" : "Each member answers without seeing the others",
      members: drafts.authors.map((handle) => ({ handle, given: drafts.submitted.includes(handle), waiting: !draftsDone }))
    },
    {
      key: "publish",
      state: progress.publishState,
      label: version ? appSentence(`v${version.number} published`) : "Publish",
      ...(version ? { detail: appSentence(`by @${version.author}`) } : {}),
      members: []
    },
    {
      key: "signatures",
      state: signatures.state,
      label: "Signatures",
      members: version
        ? signatures.signers.map((handle) => ({ handle, given: signatures.signed.includes(handle), waiting: signatures.state === "active" }))
        : []
    },
    { key: "reached", state: progress.reached ? "done" : "todo", label: "Accord reached", members: [] }
  ];
}

/** The line over the version's note: "v2 · note by @fable"; a version
 *  published without a note just names itself ("v2 by @fable"). */
export function accordProgressNoteHead(version: NonNullable<AccordProgress["version"]>): AppText {
  return appSentence(version.note ? `v${version.number} · note by @${version.author}` : `v${version.number} by @${version.author}`);
}

export interface AccordFoldInput extends AccordNoteInput {
  key: string;
}

/** Keys of the notes that leave the timeline: every note of a document
 *  filed under an Accord (the User, 2026-11-08: pinned, closed or older, an
 *  Accord's steps are on its card or in its document, never in the chat),
 *  also one written without the link. */
export function accordFoldedNoteKeys(notes: AccordFoldInput[]): Set<string> {
  const parsed = notes.flatMap((input) => {
    const note = parseArtifactNoteCard(input.content);
    return note ? [{ key: input.key, artifactId: note.artifactId, linked: typeof input.accordLaunchMessageId === "string" && Boolean(input.accordLaunchMessageId) }] : [];
  });
  const documents = new Set(parsed.filter((note) => note.linked).map((note) => note.artifactId));
  return new Set(parsed.filter((note) => documents.has(note.artifactId)).map((note) => note.key));
}

type FoldMessage = {
  id: string;
  role: string;
  content: string;
  createdAt: string;
  metadata?: {
    appMessageSource?: string;
    accordLaunchMessageId?: string;
    accordLaunch?: unknown;
    accordClosed?: unknown;
    serverRejected?: unknown;
    imageAttachments?: unknown[];
    repoFileMentions?: unknown[];
    accordLaunchByMainSession?: unknown;
  };
};

export function accordInputsOfMessages(messages: readonly FoldMessage[]): { launches: AccordLaunchInput[]; notes: AccordFoldInput[] } {
  const launches: AccordLaunchInput[] = [];
  const notes: AccordFoldInput[] = [];
  for (const message of messages) {
    if (message.role === "system" && message.metadata?.appMessageSource === ARTIFACT_NOTE_MESSAGE_SOURCE) {
      notes.push({
        key: message.id, content: message.content, createdAt: message.createdAt,
        accordLaunchMessageId: message.metadata.accordLaunchMessageId, accordLaunch: message.metadata.accordLaunch
      });
    } else if (message.role === "user" || message.role === "participant") {
      const card = accordLaunchCardForMessage(message);
      if (card) launches.push({ id: message.id, card, createdAt: message.createdAt });
    }
  }
  return { launches, notes };
}

/** The Accord one launch started, as its card shows it: also an older one
 *  the pinned card no longer shows, and one that has no document yet. */
export function accordOfLaunch(launches: AccordLaunchInput[], notes: AccordNoteInput[], launchId: string, records: AccordRecords = []): DockedAccord | undefined {
  const record = recordsByLaunch(records).get(launchId);
  let card = launches.find((launch) => launch.id === launchId)?.card;
  for (const note of notes) {
    if (card) break;
    if (note.accordLaunchMessageId === launchId) card = launchFromNote(note.accordLaunch);
  }
  card ??= record && launchFromRecord(record);
  return card && accordOf(launchId, card, notes, record, records);
}

/** accordOfLaunch over a chat's loaded messages. */
export function accordOfMessages(messages: readonly FoldMessage[], launchId: string): DockedAccord | undefined {
  const { launches, notes } = accordInputsOfMessages(messages);
  return accordOfLaunch(launches, notes, launchId);
}

/** metadata.appMessageSource of the line a closed Accord leaves in the chat
 *  (the User, 2026-11-16): her cross on the pinned card folds it into this
 *  line, written at the end of the chat as it stood then and kept on her
 *  server, so every device shows it in the same place; a click opens the
 *  card there. Members never read it: it is her own view of the chat. */
export const ACCORD_CLOSED_SOURCE = "app_accord_closed";

/** The line her cross writes, worded the same on every device. */
export function accordClosedLine(input: { id: string; launchMessageId: string; title?: string; createdAt: string }): {
  id: string; role: "system"; content: string; createdAt: string; status: "done";
  metadata: { appMessageSource: string; accordClosed: { launchMessageId: string; title?: string } };
} {
  const title = (input.title ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return {
    id: input.id, role: "system", content: title ? `Accord folded: ${title}` : "Accord folded", createdAt: input.createdAt, status: "done",
    metadata: { appMessageSource: ACCORD_CLOSED_SOURCE, accordClosed: { launchMessageId: input.launchMessageId, ...(title ? { title } : {}) } }
  };
}

/** The document's name as the line keeps it, for a line whose Accord's
 *  notes are not loaded. */
export function accordClosedLineTitle(message: { metadata?: { accordClosed?: unknown } }): string {
  const title = (message.metadata?.accordClosed as { title?: unknown } | undefined)?.title;
  return typeof title === "string" ? title : "";
}

/** The launch whose Accord this message folds; none for any other message. */
export function accordClosedLaunchId(
  message: { role: string; metadata?: { appMessageSource?: unknown; accordClosed?: unknown } }
): string | undefined {
  if (message.role !== "system" || message.metadata?.appMessageSource !== ACCORD_CLOSED_SOURCE) return undefined;
  // Written by another device: read as a string, or not as the line at all.
  const closed = message.metadata.accordClosed as { launchMessageId?: unknown } | undefined;
  return closed && typeof closed.launchMessageId === "string" && closed.launchMessageId ? closed.launchMessageId : undefined;
}

/** The Accords folded into a chat, launch ids in the order of their lines:
 *  her server's lines only, read anew each time (a copy whose message list
 *  changes in place -- the computer's, the server's -- records it on every
 *  save, so the record cannot drift from the lines). */
export function accordClosedLaunchIds(messages: readonly FoldMessage[]): string[] {
  const ids: string[] = [];
  for (const message of messages) {
    const launchId = accordClosedLaunchId(message);
    if (launchId && !message.metadata?.serverRejected && !ids.includes(launchId)) ids.push(launchId);
  }
  return ids;
}

/** A chat's record of its folded Accords, as every save of a copy writes it
 *  into its metadata (ConversationMetadata.accordClosedLaunchIds). */
export function recordClosedAccords(conversation: { messages: readonly FoldMessage[]; metadata: Record<string, unknown> }): void {
  const ids = accordClosedLaunchIds(conversation.messages);
  if (ids.length > 0) conversation.metadata.accordClosedLaunchIds = ids;
  else delete conversation.metadata.accordClosedLaunchIds;
}

// Worked out once per message list, not once per message asked about: for
// the renderer's lists, which are replaced, never changed in place.
const closedLinesByMessages = new WeakMap<readonly FoldMessage[], Map<string, string>>();

/** The first line written for each closed Accord, launch id to line id: a
 *  second one (closed on two devices at once) draws nothing, nor does one
 *  her server refused (its Accord stays pinned, as before the cross). */
export function accordClosedLines(messages: readonly FoldMessage[]): Map<string, string> {
  let lines = closedLinesByMessages.get(messages);
  if (!lines) {
    lines = new Map<string, string>();
    for (const message of messages) {
      const launchId = accordClosedLaunchId(message);
      if (launchId && !lines.has(launchId) && !message.metadata?.serverRejected) lines.set(launchId, message.id);
    }
    closedLinesByMessages.set(messages, lines);
  }
  return lines;
}

/** Accords whose only lines her server refused: their card is pinned again. */
export function accordRefusedLines(messages: readonly FoldMessage[]): string[] {
  const lines = accordClosedLines(messages);
  const refused = new Set<string>();
  for (const message of messages) {
    const launchId = accordClosedLaunchId(message);
    if (launchId && message.metadata?.serverRejected && !lines.has(launchId)) refused.add(launchId);
  }
  return [...refused];
}

/** A closed Accord's line that draws nothing: not the first for its Accord,
 *  or refused by her server. */
export function isRepeatedAccordClosedLine(messages: readonly FoldMessage[], message: FoldMessage): boolean {
  const launchId = accordClosedLaunchId(message);
  return Boolean(launchId) && accordClosedLines(messages).get(launchId as string) !== message.id;
}

/** What the line of a closed Accord says after its title: "Accord reached ·
 *  v3" once reached, otherwise where it stands, as the card's head says it. */
export function accordLineOutcome(progress: AccordProgress): AppText {
  return progress.reached && progress.version ? appSentence(`Accord reached · v${progress.version.number}`) : accordProgressStatus(progress);
}

// Worked out once per message list, not once per message asked about.
const foldedByMessages = new WeakMap<readonly FoldMessage[], Set<string>>();

/** Ids of a chat's loaded messages that leave the timeline: the notes of
 *  every Accord's document (accordFoldedNoteKeys). */
export function accordFoldedMessageIds(messages: readonly FoldMessage[]): Set<string> {
  let ids = foldedByMessages.get(messages);
  if (!ids) {
    ids = accordFoldedNoteKeys(messages
      .filter((message) => message.role === "system" && message.metadata?.appMessageSource === ARTIFACT_NOTE_MESSAGE_SOURCE)
      .map((message) => ({ key: message.id, content: message.content, accordLaunchMessageId: message.metadata?.accordLaunchMessageId })));
    foldedByMessages.set(messages, ids);
  }
  return ids;
}

function uniqueHandles(handles: string[]): string[] {
  const result: string[] = [];
  for (const handle of handles) {
    const normalized = handle.trim().replace(/^@/, "").toLowerCase();
    if (normalized && !result.includes(normalized)) result.push(normalized);
  }
  return result;
}
