import { accordFoldedNoteKeys, accordsFrom, dockedAccordOf, type DockedAccord } from "../../shared/accordProgress";
import { accordLaunchCardForMessage, type AccordLaunchCard } from "../../shared/accordLaunchCard";
import { artifactNoteVersion, parseArtifactNoteCard, type ArtifactNoteCard } from "../../shared/artifactNoteCard";
import { artifactNoteProgressById, type ArtifactNoteProgress } from "../../shared/artifactNoteProgress";
import type { ChatPage } from "../data/page";
import { waitingAlerts } from "./alerts";
import type { Row } from "./rows";

export type Accord = DockedAccord;

/** What the rows of a chat say of its documents and Accords. Plain records: what did not change stays the same object. */
export interface ChatDocuments {
  /** By document, the name its newest note gives it. */
  names: Readonly<Record<string, string>>;
  /** By note: whose draft or signature its document waited for, and who had given it when the note was written. */
  marks: Readonly<Record<string, ArtifactNoteProgress>>;
  /** By note, of the version it is the note of, or the newest one of a Draft: how many of the document's questions wait for her. */
  open: Readonly<Record<string, number>>;
  /** The newest notes of papers that are a Draft by now, where the note itself is of a version: her answer starts one without a word in the chat. */
  drafts: Readonly<Record<string, true>>;
  /** By the message that started it, every Accord, the newest first. */
  accords: Readonly<Record<string, Accord>>;
  /** The newest one, once it has a document and unless it was closed into the chat: it stands above the composer. */
  pinned?: Accord;
  /** The newest one, once it has a document, closed or not. */
  newest?: Accord;
  /**
   * Rows that do not stand in the chat, by id: the notes of every Accord's
   * document, a second closing line of one Accord, and the alerts that wait
   * above the composer.
   */
  apart: Readonly<Record<string, true>>;
}

/** The start of an Accord. One with pictures is an ordinary message: the card would hide them. */
export const launchOf = (row: Row): AccordLaunchCard | undefined => row.role === "system" ? undefined : accordLaunchCardForMessage({
  role: row.role === "you" ? "user" : "participant",
  content: row.content,
  metadata: { imageAttachments: row.attachments, accordLaunchByMainSession: row.accordLaunchByMainSession }
});

/** A line about a document. One this app cannot read is a line like any other. */
export const noteOf = (row: Row): ArtifactNoteCard | undefined =>
  row.role === "system" && !row.finishedNote && !row.accordClosed ? parseArtifactNoteCard(row.content) : undefined;

/** `closedOnServer`: the Accords the list knows as closed, also by lines the phone has not read. The page: what the server says of the documents themselves. */
export const documentsOf = (rows: readonly Row[], closedOnServer: readonly string[] = [], { openDecisions = [], accords: records = [], papers = [] }: Pick<ChatPage, "openDecisions" | "accords" | "papers"> = {}): ChatDocuments => {
  const notes = rows.filter((row) => noteOf(row) !== undefined)
    .map((row) => ({ key: row.id, id: row.id, content: row.content, createdAt: row.createdAt, accordLaunchMessageId: row.accordLaunchMessageId, accordLaunch: row.accordLaunch }));
  const launches = rows.flatMap((row) => {
    const card = launchOf(row);
    return card ? [{ id: row.id, card, createdAt: row.createdAt }] : [];
  });
  const closings = rows.flatMap((row) => row.accordClosed ? [{ id: row.id, launchId: row.accordClosed.launchMessageId }] : []);
  const closed = new Set([...closedOnServer, ...closings.map(({ launchId }) => launchId)]);
  const repeated = closings.filter(({ launchId }, index) => closings.findIndex((line) => line.launchId === launchId) !== index);
  const accords = accordsFrom(launches, notes, records);
  // An Accord from before its notes named it keeps them in the chat, and nothing stands for it.
  const newest = dockedAccordOf(accords);
  const told = rows.flatMap((row) => {
    const note = noteOf(row);
    return note ? [{ id: row.id, note }] : [];
  });
  // A Draft has no number in its notes: the newest one tells of it.
  const newestOf = new Map(told.map(({ id, note }) => [note.artifactId, id]));
  const isDraftNow = (artifactId: string): boolean => papers.some((paper) => paper.artifactId === artifactId && paper.status === "draft");
  const apart = [...accordFoldedNoteKeys(notes), ...repeated.map(({ id }) => id), ...waitingAlerts(rows).map(({ id }) => id)];
  return {
    names: Object.fromEntries(told.map(({ note }) => [note.artifactId, note.label])),
    marks: Object.fromEntries(artifactNoteProgressById(notes)),
    open: Object.fromEntries(told.flatMap(({ id, note }) => {
      const asked = openDecisions.find(({ artifactId, version }) => artifactId === note.artifactId && (isDraftNow(artifactId) ? newestOf.get(artifactId) === id : version === artifactNoteVersion(note)));
      return asked ? [[id, asked.open]] : [];
    })),
    drafts: Object.fromEntries(told.filter(({ id, note }) => isDraftNow(note.artifactId) && newestOf.get(note.artifactId) === id && note.details[0] !== "Draft").map(({ id }) => [id, true])),
    accords: Object.fromEntries(accords.map((accord) => [accord.launchId, accord])),
    ...(newest ? { newest } : {}),
    ...(newest && !closed.has(newest.launchId) ? { pinned: newest } : {}),
    apart: Object.fromEntries(apart.map((id) => [id, true]))
  };
};
