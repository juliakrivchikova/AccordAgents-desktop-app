import { normalizeArtifactMember } from "../../shared/artifacts";
import { APP_ARTIFACT_ADD_FILE_TOOL, APP_ARTIFACT_PUBLISH_TOOL, APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_REQUEST_SIGNATURE_TOOL, APP_ARTIFACT_REVISE_TOOL, APP_ARTIFACT_SIGN_TOOL, APP_CHAT_ASK_USER_TOOL } from "../../shared/appMcpToolContracts/toolNames";
import { locksInPart } from "../../shared/askedPiece";
import { decisionCards } from "../../shared/decisionCards";
import { documentWords } from "../../shared/documentWords";
import { askedLockOf } from "../../shared/lockedChange";
import { lockedTextOf } from "../../shared/lockedText";
import { isPicture, missingPictures, pictureNamed, picturesIn } from "../../shared/paperFiles";
import { lineAt, type PaperPart, paperHeadings, paperPathAt, paperPlaces, paperSection } from "../../shared/paperParts";
import { publishBlockers } from "../../shared/paperStatus";
import { ARTIFACT_USER_MEMBER, type ArtifactFile, type ArtifactLock, type ArtifactResult, type ArtifactSummary, type PublishedArtifactReadResult } from "../../shared/types";
import { sayBlocker } from "./artifacts/paperGate";
import { paperFileForTool } from "./chat/attachments/paperFiles";
import { changesAsked, questionState } from "./lockedChangeTool";

type Read = Partial<PublishedArtifactReadResult> & { result?: unknown };

const invalid = (message: string): ArtifactResult<never> => ({ ok: false, error: { code: "invalid_request", message } });

/** A part of the text, as a call names it: what stands under a heading, around some words, or the headings alone. */
export interface PartAsked { outline?: true; section?: string; words?: string }

/** The part a read asks for, none for the whole, or why the call cannot be taken. */
export function partAskedIn(args: Record<string, unknown>): PartAsked | undefined | { problem: string } {
  const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);
  const asked: PartAsked = {
    ...(args.outline === true ? { outline: true as const } : {}), ...(text(args.section) ? { section: text(args.section) } : {}), ...(text(args.words) ? { words: text(args.words) } : {})
  };
  const given = Object.keys(asked).length;
  return given > 1 ? { problem: "Ask for one part at a time: outline, section or words." } : given ? asked : undefined;
}

/** A paper as a member is told of it: where it stands, and no number for a Draft. */
function paperForMember({ paper, headVersion, approval, openDecisionIds: _ids, ...summary }: ArtifactSummary): Record<string, unknown> {
  // A server of before statuses.
  if (!paper) return { ...summary, headVersion, approval };
  const { status, signable, signableBy, inForce, signedByUser, signRequest, change, unsentAnswers } = paper;
  return {
    ...summary, status: status[0]!.toUpperCase() + status.slice(1), ...(status === "draft" ? {} : { headVersion }),
    ...(inForce ? { inForce: { version: inForce.version, versionEventId: inForce.versionEventId, ...(signable ? { approval: inForce.approval } : {}) } } : {}),
    signable, ...(signableBy === "user" ? { signableSetByUser: true } : {}), ...(signable ? { approval } : {}),
    ...(signedByUser ? { lastSignedByUser: signedByUser.version } : {}), ...(unsentAnswers ? { answersNotSentYet: unsentAnswers } : {}),
    ...(signRequest ? { signatureAsked: { version: signRequest.version, by: signRequest.by, at: signRequest.at } } : {}),
    ...(change ? { changeWaitingForUser: { by: change.by, at: change.at, ...(change.note ? { note: change.note } : {}) } } : {})
  };
}

/** What stands in the way of publishing the Draft, when the paper read is one. */
function blocking({ summary, version, decisions, locks, files }: Read): Record<string, unknown> {
  if (summary?.paper?.status !== "draft" || !version || summary.lifecycle !== "published" || version.version !== summary.headVersion) return {};
  const blockers = publishBlockers({ content: version.content, decisions, locks, files, change: summary.paper.change }, "member");
  return blockers.length ? { canPublish: false, blockedBy: blockers.map(sayBlocker) } : { canPublish: true };
}

/** Its files without the pictures that only earlier texts showed. */
function filesNow(content: string, files: readonly ArtifactFile[]): Record<string, unknown> {
  const shown = new Set(picturesIn(content).map((name) => pictureNamed(files, name)?.id));
  const now = files.filter((file) => !(file.inText && isPicture(file)) || shown.has(file.id));
  const before = files.length - now.length;
  return { files: now.map(paperFileForTool), ...(before ? { picturesOnlyInEarlierTexts: before } : {}) };
}

const lacking = (missing: readonly string[]): Record<string, unknown> => (missing.length ? { missingPictures: {
  names: missing, note: `The text names these pictures and the paper does not have them, so the User sees an empty place: add each with ${APP_ARTIFACT_ADD_FILE_TOOL} under this name.` } } : {});

/** The locked text with what is asked about it, and the questions with what the User answered; `isIn`: of a part, the questions it holds. */
function marks(content: string, locks: readonly ArtifactLock[] | undefined, decisions: Read["decisions"], isIn: (id: string) => boolean = () => true): Record<string, unknown> {
  const document = locks?.length ? documentWords(content) : undefined;
  const asked = changesAsked(locks, decisions);
  const inText = decisions?.filter(({ id }) => !askedLockOf(locks, { decisionId: id }) && isIn(id));
  return {
    ...(document ? { lockedText: locks!.map((lock) => ({ id: lock.id, text: lockedTextOf(document, lock.passage) })) } : {}),
    ...(asked.length ? { lockedTextRequests: asked } : {}),
    ...(inText?.length ? { decisions: inText.map((decision) => ({ id: decision.id, question: decision.question, ...questionState(decision) })) } : {})
  };
}

const PART_NOTE = `Only this part of the text, as it is written. You can change it at once: pass edits to ${APP_ARTIFACT_REVISE_TOOL} with this versionEventId as baseVersionEventId. ` +
  "To sign the paper you read the whole text: a part is not enough.";

/** A part of the paper, with what stands in that part alone. */
function partOf(read: Read, asked: PartAsked): ArtifactResult<unknown> {
  const { summary, version, locks, decisions, files } = read;
  const { content, ...identity } = versionForMember(version!);
  const head = { lifecycle: read.lifecycle, summary: paperForMember(summary!), version: identity, ...blocking(read) };
  if (asked.outline) return { ok: true, value: { ...head, outline: paperHeadings(content), characters: content.length, note: `The headings alone. Read a section with ${APP_ARTIFACT_READ_TOOL} and section.` } };
  const found = asked.section === undefined ? paperPlaces(content, asked.words!) : paperSection(content, asked.section);
  if ("problem" in found) return invalid(found.problem);
  const places: PaperPart[] = "places" in found ? found.places : [found];
  const texts = places.map(({ from, to }) => content.slice(from, to));
  const pictures = new Set(texts.flatMap(picturesIn));
  const ids = new Set(texts.flatMap((text) => decisionCards(text).map(({ id }) => id)));
  const own = new Map<string, ArtifactLock>();
  for (const lock of places.flatMap((place) => locksInPart(content, locks ?? [], place))) {
    const asks = [...new Map([...own.get(lock.id)?.asks ?? [], ...lock.asks ?? []].map((ask) => [ask.id, ask])).values()];
    own.set(lock.id, { ...lock, ...(asks.length ? { asks } : {}) });
  }
  const shown = [...pictures].flatMap((name) => pictureNamed(files, name) ?? []);
  return { ok: true, value: {
    ...head,
    parts: places.map(({ from }, index) => ({ line: lineAt(content, from), ...(paperPathAt(content, from) ? { under: paperPathAt(content, from) } : {}), text: texts[index] })),
    ...("count" in found && found.count > 1 ? { placesInText: found.count } : {}), characters: content.length, note: PART_NOTE,
    ...marks(content, [...own.values()], decisions, (id) => ids.has(id)),
    ...(shown.length ? { files: [...new Map(shown.map((file) => [file.id, file])).values()].map(paperFileForTool) } : {}),
    ...lacking([...pictures].filter((name) => !pictureNamed(files, name)))
  } };
}

/** The version read: a Draft has no number for anyone. */
function versionForMember({ version, draft, ...rest }: NonNullable<Read["version"]>): Omit<NonNullable<Read["version"]>, "version"> & { version?: number } {
  return draft ? { draft, ...rest } : { version, ...rest };
}

/** What a member gets of a paper besides its text: where it stands, the locked text itself with
 *  what it asked to change in it, each question with what the User answered,
 *  and its files by their names, with the pictures the text names and has not. */
export function asMemberReads(answer: unknown, part?: PartAsked): unknown {
  const read = answer as ArtifactResult<Read | readonly ArtifactSummary[] | undefined>;
  if (!read.ok || !read.value) return answer;
  if (isList(read.value)) return { ...read, value: read.value.map(paperForMember) };
  // A paper of another chat stands inside the answer about that chat.
  if (read.value.result) {
    const inner = asMemberReads({ ok: true, value: read.value.result }, part) as ArtifactResult<unknown>;
    return inner.ok ? { ...read, value: { ...read.value, result: inner.value } } : inner;
  }
  const { summary } = read.value;
  if (!read.value.version || !summary) return summary ? { ok: true, value: { ...read.value, summary: paperForMember(summary) } } : isSummary(read.value) ? { ok: true, value: paperForMember(read.value) } : answer;
  if (part) return partOf(read.value, part);
  const { locks, decisions, files, version, history, summary: _summary, ...value } = read.value;
  const { content } = version;
  return { ok: true, value: {
    ...value, summary: paperForMember(summary), version: versionForMember(version), ...blocking(read.value),
    ...(history ? { history: history.map((one) => versionForMember({ ...one, content: "" })).map(({ content: _none, ...one }) => one) } : {}),
    ...marks(content, locks, decisions), ...(files ? filesNow(content, files) : {}), ...lacking(missingPictures(content, files))
  } };
}

const isList = (value: unknown): value is readonly ArtifactSummary[] => Array.isArray(value);
const isSummary = (value: unknown): value is ArtifactSummary => typeof (value as Partial<ArtifactSummary>).headVersion === "number" && "contributors" in (value as object);

const WAITS = "Nothing in the paper has changed yet: the User has this Draft open, so your change waits for her word. She sees it and accepts or declines it, and the app writes to you what she decided. Do not make the change again, and go on with your other work meanwhile.";

const PUBLISH = `Nothing keeps this Draft from being published. Publish it with ${APP_ARTIFACT_PUBLISH_TOOL} once you have dealt with everything User sent. If she sends comments one at a time, ask her in the chat first whether that is all.`;
const SIGN = `This version is out, and your signature on it is still missing: it comes next, before you reply. It says that you have read all of the text and agree with all of it: if so, sign it now with ${APP_ARTIFACT_SIGN_TOOL}; if not, do not.`;
/** One published its first version and wrote to her that it waits for her signature, with neither its own nor her card there. */
const SIGN_BEFORE_USER = " User is asked for her signature only after yours: until you sign she has no card for it, so do not write to her that the paper waits for her signature.";
/** Of an Accord that published before: its leader, the skill read long ago, started the sign round by itself. */
const SIGN_ACCORD = `This version is out, without signatures. If every member had signed an earlier one and this one follows an answer that User changed, sign nothing and ask nobody to sign: propose the new sign round to User first, on a card (${APP_CHAT_ASK_USER_TOOL} with proposal), as "User changed an answer after the members signed" in the accord skill says. ` +
  `Otherwise your signature says that you have read all of the text and agree with all of it: if so, sign it with ${APP_ARTIFACT_SIGN_TOOL}, then ask the members; if not, do not.`;

/** What can come next for who changed the paper; nothing, when that is not the paper's to say. */
function nextStep({ summary, decisions, ...read }: Read, member: string): string | undefined {
  const paper = summary?.paper;
  if (!paper) return undefined;
  if (paper.change?.by === member) return WAITS;
  if (paper.status === "draft") return blocking({ summary, decisions, ...read }).canPublish ? PUBLISH : undefined;
  const approval = paper.inForce?.approval;
  if (!approval?.requiredSigners.includes(member) || approval.signedCurrent.includes(member)) return undefined;
  // Signed by members alone: an Accord's.
  const isAccord = approval.requiredSigners.length > 1 && !approval.requiredSigners.includes(ARTIFACT_USER_MEMBER);
  if (isAccord && summary.owner === member && summary.headVersion > 1) return SIGN_ACCORD;
  const userSignsNext = approval.requiredSigners.includes(ARTIFACT_USER_MEMBER) && !approval.signedCurrent.includes(ARTIFACT_USER_MEMBER);
  return userSignsNext ? SIGN + SIGN_BEFORE_USER : SIGN;
}

/** What a member gets once it changed a paper: how the paper stands now, without the text and the files, which it has already. */
export function asMemberWrote(answer: unknown, member: string): unknown {
  const wrote = asMemberReads(answer) as ArtifactResult<Record<string, unknown> & { version?: { content?: string } } | undefined>;
  if (!wrote.ok || !wrote.value?.version) return wrote;
  const { version: { content: _content, ...version }, lockedText: _locked, files: _files, picturesOnlyInEarlierTexts: _earlier, subject: _subject, rationale: _rationale, sources: _sources, ...value } = wrote.value;
  const next = nextStep((answer as { value: Read }).value, normalizeArtifactMember(member));
  return { ok: true, value: { ...(next ? { next } : {}), ...value, version } };
}

const ASK_USER = `User signs this version too and has not yet: put up the card that asks her for it now, with ${APP_ARTIFACT_REQUEST_SIGNATURE_TOOL}. She agrees by that card, so do not ask her in the chat instead. If she answered Not now to this version, do not ask again.`;
/** She signed an earlier version, so its work can be under way: then the card comes at the end of it. */
const ASK_USER_LATER = ` One exception: you already work by the version she signed before, and it does not say that every change needs her approval first (her answer to its question later-changes). Then go on with the work, and ask for her signature once, when it is done.`;

/** What a member gets once it signed, or changed who signs. The paper's author asks the User next: the cheaper models stopped there, after she had accepted a change of theirs, and told her in the chat that her signature is missing. */
export function asMemberSigned(answer: unknown, member: string): unknown {
  const signed = asMemberReads(answer) as ArtifactResult<Record<string, unknown>>;
  const { paper, owner } = signed.ok ? (answer as { value: ArtifactSummary }).value : {};
  const { requiredSigners = [], signedCurrent = [] } = paper?.inForce?.approval ?? {};
  const asks = paper?.status === "published" && !paper.signRequest && owner === normalizeArtifactMember(member) && signedCurrent.includes(owner) &&
    requiredSigners.includes(ARTIFACT_USER_MEMBER) && !signedCurrent.includes(ARTIFACT_USER_MEMBER);
  return signed.ok && asks ? { ok: true, value: { next: ASK_USER + (paper.signedByUser ? ASK_USER_LATER : ""), ...signed.value } } : signed;
}
