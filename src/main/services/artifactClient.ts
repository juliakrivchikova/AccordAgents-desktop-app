import { normalizeArtifactMember } from "../../shared/artifacts";
import {
  HUB_UNKNOWN_OP_KIND,
  isHubArtifactOpKind,
  isHubChatId,
  type HubArtifactAnswer,
  type HubArtifactImportRows,
  type HubArtifactNote,
  type HubArtifactOpKind,
  type HubArtifactRestore,
  type HubArtifactRevision,
  type HubArtifactState,
  type HubPaperUpdate,
  type HubFeedEntry,
  type HubOp,
  type HubOpEffect
} from "../../shared/hubOps";
import type {
  ArtifactDiffResult,
  ArtifactDraftContent,
  ArtifactDraftSummary,
  ArtifactDraftView,
  ArtifactError,
  ArtifactReadResult,
  ArtifactResult,
  ArtifactSummary,
  CollectingArtifactReadResult,
  CreateArtifactRequest,
  DecisionPlace,
  DiffArtifactRequest,
  ListArtifactDraftsRequest,
  LockArtifactTextRequest,
  PublishArtifactRequest,
  PublishedArtifactReadResult,
  ReadArtifactDraftRequest,
  ReadArtifactRequest,
  RenameArtifactRequest,
  ReplaceArtifactDraftRequest,
  ReviseArtifactRequest,
  SaveArtifactDraftRequest,
  SetArtifactArchivedRequest,
  SetArtifactRationaleRequest,
  SignArtifactRequest,
  SubmitArtifactDraftRequest,
  UnlockArtifactTextRequest,
  AddArtifactFileRequest,
  AddedArtifactFile,
  ArtifactFile,
  AskLockedChangeRequest,
  RemoveArtifactFileRequest,
  UpdateArtifactAccessRequest,
  UpdateArtifactDraftRosterRequest,
  WithdrawArtifactDraftRequest,
  AnswerDecisionRequest,
  AskPaperSignatureRequest,
  DecidePaperChangeRequest,
  DeclinePaperSignatureRequest,
  PaperViewRequest,
  PublishPaperRequest,
  SetPaperSignableRequest
} from "../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../shared/types";
import { allowsLockedChange, askedLockOf } from "../../shared/lockedChange";
import { unsentDecisions } from "../../shared/paperStatus";
import { lockedWithin } from "../../shared/lockedPieces";
import { CHAT_NOT_HERE } from "../../shared/tasks";
import { ArtifactService, artifactCreateMixedFieldError } from "./artifacts";
import { serverStateProblem, type ArtifactStore } from "./artifactStore";
import { updatedPaper } from "./paperUpdates";
import type { AnsweredPaper } from "./chat/comments/batch";
import { newOpId } from "./chatServerOps";
import { HubTransientError } from "./hubClient";
import { type AgreedTextFile, LockedTextGuard, type Releasing } from "./lockedTextGuard";
import type { HubOpOutcome } from "./hubOpsClient";

/** How long a document action waits for the server's answer before it is
 *  taken back and reported as not made (Д13). Under the minute a member's
 *  command line gives a tool call. */
export const ARTIFACT_SERVER_WAIT_MS = 45_000;
const OLDER_SERVER = "Your server runs an older program that does not know this paper action yet: update your server, then try again.";
const COPY_BEHIND = "Your server took the change, but this computer could not read the paper again yet. It will be here once the connection is back: do not make the change again.";
/** The User waits for a large file to go up a slow line; a tool call cannot. */
const USER_FILE_WAIT_MS = 5 * 60_000;
/** How long an accepted action waits for this device's copy to show it, so
 *  the caller's next read sees its own change. */
export const ARTIFACT_COPY_WAIT_MS = 15_000;

/** The server's answer, or that none came and the action was taken back. */
export type ArtifactWriteOutcome = HubOpOutcome | { status: "unconfirmed"; reason: string };

/** What this device's link to the User's server offers documents. */
export interface ArtifactServerLink {
  /** This device's id on the server. */
  deviceId(): string;
  /** Sends one document action (in order with this device's other writes)
   *  and waits up to `waitMs` for the server's answer; an action no answer
   *  came for is taken back unless a request is carrying it. */
  write(op: HubOp, waitMs: number): Promise<ArtifactWriteOutcome>;
  /** Resolves true once this device's copy holds the server's order through
   *  `seq`. */
  applied(seq: number, timeoutMs: number): Promise<boolean>;
  /** Whether an action of this kind may still reach the server from here. */
  isSending(kind: HubArtifactOpKind, conversationId: string): Promise<boolean>;
  /** A chat's documents as the server holds them (no revision bodies). */
  conversationArtifacts(conversationId: string): Promise<HubArtifactState[]>;
  /** One document (undefined: the server has none). */
  artifact(artifactId: string): Promise<HubArtifactState | undefined>;
  /** One revision's body (undefined: the server has none). */
  revision(artifactId: string, versionEventId: string): Promise<HubArtifactRevision | undefined>;
  /** Tells the server what the User has open. */
  view(request: PaperViewRequest): Promise<void>;
  /** The User is confirming what is written next. */
  prepareWrite?(): void;
}

/** The document actions the tools and the window call. The same on the
 *  computer and on every machine (parity requirement 1). */
export type ArtifactOperations = Pick<ArtifactService,
  "list" | "read" | "diff" | "create" | "revise" | "rename" | "sign" | "updateAccess" | "setArchived" | "setRationale" | "lock" | "unlock" | "askLockedChange" | "addFile" | "removeFile" |
  "listDrafts" | "readDraft" | "saveDraft" | "submitDraft" | "replaceDraft" | "withdrawDraft" | "updateDraftRoster" | "publish" |
  "answerDecision" | "publishDraft" | "setSignable" | "askSignature" | "declineSignature" | "decideChange">;

/** What a document's chat note is filed under besides its own text. */
export interface ArtifactNoteLinks {
  originMessageId?: string;
}

export interface ArtifactClientDeps {
  /** This device's copy of the documents. */
  store: ArtifactStore;
  /** A chat's members on this device ("user" + handles), undefined for no chat. */
  getMembers(conversationId: string): Promise<string[] | undefined>;
  /** Writes a document's chat note into the chat (once per note id), with
   *  the message the document was started for when it has one. */
  postNote(conversationId: string, eventId: string, content: string, links?: ArtifactNoteLinks): Promise<void>;
  /** Whether this device holds the chat. */
  hasChat(conversationId: string): Promise<boolean>;
  /** This chat's documents changed here. */
  onChanged?(conversationId: string): void;
  logger?(event: string, payload: Record<string, unknown>): void;
  /** The User's computer: where the text she locked is kept, to be put back
   *  when something changes it around the app (LockedTextGuard). */
  agreedText?: AgreedTextFile;
  /** There: the key of a phone of hers, which may have allowed a change. */
  phoneKey?(deviceId: string): Promise<string | undefined>;
  /** Tests: how long an action waits for the server (ARTIFACT_SERVER_WAIT_MS). */
  serverWaitMs?: number;
}

/**
 * Documents on a device (the computer or a machine), now that the User's
 * server owns them (agreements Д1, Д2, Д9, Д13). Reading is from this
 * device's copy, by the same rules as everywhere (ArtifactService). Every
 * change is an operation written to the server, which decides it by those
 * rules and answers; the answer is what the caller gets, never a change made
 * here first. The copy follows the server's feed, and the device that acted
 * writes the change's chat note into the chat.
 */
export class ArtifactClient implements ArtifactOperations {
  private readonly reader: ArtifactService;
  private link?: ArtifactServerLink;
  /** Copies of documents are replaced one at a time: a later reading is never
   *  overwritten by an earlier one that finished last. */
  private copying: Promise<unknown> = Promise.resolve();
  /** Documents whose copy here could not be replaced (this device's own
   *  database refused it): read again with the next feed entries, so one
   *  document never holds back the chats' feed. */
  private readonly uncopied = new Map<string, string>();
  private readonly guard?: LockedTextGuard;
  /** Actions of this device that wait for the copy to have them, by their place in the server's order. */
  private readonly copyWaits = new Set<{ seq: number; done: (copied: boolean) => void }>();

  constructor(private readonly deps: ArtifactClientDeps) {
    this.reader = new ArtifactService({
      store: deps.store,
      getMembers: (conversationId) => deps.getMembers(conversationId),
      postNote: (conversationId, eventId, content) => deps.postNote(conversationId, eventId, content),
      ...(deps.logger ? { logger: deps.logger } : {})
    });
    if (deps.agreedText) {
      this.guard = new LockedTextGuard({
        file: deps.agreedText,
        store: deps.store,
        link: () => this.link,
        hasChat: (conversationId) => deps.hasChat(conversationId),
        phoneKey: async (deviceId) => deps.phoneKey?.(deviceId),
        refresh: (conversationId, artifactId) => this.refresh(conversationId, artifactId),
        restore: (request) => this.restore(ARTIFACT_USER_MEMBER, request),
        changed: (conversationId) => this.notify(conversationId),
        log: (event, payload) => this.log(event, payload)
      });
    }
  }

  /** The link to the server (undefined while there is none). */
  setServerLink(link: ArtifactServerLink | undefined): void {
    this.link = link;
    if (link) void this.checkLockedText();
  }

  /** Whether the text the User locked is still as she agreed, here and on the
   *  server: at start, and after a turn (its member had a terminal). */
  async checkLockedText(): Promise<void> {
    await this.settleLocks();
    await this.guard?.checkServer();
  }

  /** The User read what was undone. */
  seenRestored(request: { conversationId: string; artifactId: string }): Promise<void> {
    return this.guard?.seen(request.conversationId, request.artifactId) ?? Promise.resolve();
  }

  private async settleLocks(conversationId?: string): Promise<void> {
    await this.guard?.settle(conversationId).catch((error: unknown) => {
      this.log("artifact.locks.unchecked", { message: error instanceof Error ? error.message : String(error) });
    });
  }

  /** What was undone in a document, for the User alone. */
  private withRestored(actor: string, summary: ArtifactSummary): ArtifactSummary {
    const restored = normalizeArtifactMember(actor) === ARTIFACT_USER_MEMBER ? this.guard?.undone(summary.id) : undefined;
    return restored ? { ...summary, restored } : summary;
  }

  // --- reading (this device's copy) ----------------------------------------

  async list(actor: string, conversationId: string): Promise<ArtifactResult<ArtifactSummary[]>> {
    await this.settleLocks(conversationId);
    const listed = await this.reader.list(actor, conversationId);
    return listed.ok ? { ok: true, value: listed.value.map((summary) => this.withRestored(actor, summary)) } : listed;
  }

  async read(actor: string, request: ReadArtifactRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    await this.settleLocks(request.conversationId);
    const read = await this.reader.read(actor, request);
    return read.ok ? { ok: true, value: { ...read.value, summary: this.withRestored(actor, read.value.summary) } } : read;
  }

  /** The chat a paper was written in, by its id alone: all a link to it holds.
   *  This copy may not have a new one yet: the server is asked then, and the
   *  paper copied, as the chat's panel reads this copy. */
  async chatOf(artifactId: string): Promise<ArtifactResult<string>> {
    const held = await this.deps.store.getById(artifactId).catch(() => undefined);
    if (held) return { ok: true, value: held.conversationId };
    try {
      const state = await this.requireLink().artifact(artifactId);
      if (!state) return notFound(`No paper with id ${artifactId}.`);
      if (!await this.deps.hasChat(state.record.conversationId)) return notFound(CHAT_NOT_HERE);
      await this.refresh(state.record.conversationId, artifactId);
      return { ok: true, value: state.record.conversationId };
    } catch (error) {
      this.log("artifact.server.chat-unknown", { artifactId, message: error instanceof Error ? error.message : String(error) });
      return unavailable("Try again once it answers.");
    }
  }

  diff(actor: string, request: DiffArtifactRequest): Promise<ArtifactResult<ArtifactDiffResult>> {
    return this.reader.diff(actor, request);
  }

  listDrafts(actor: string, request: ListArtifactDraftsRequest): Promise<ArtifactResult<ArtifactDraftView[]>> {
    return this.reader.listDrafts(actor, request);
  }

  readDraft(actor: string, request: ReadArtifactDraftRequest): Promise<ArtifactResult<ArtifactDraftContent>> {
    return this.reader.readDraft(actor, request);
  }

  // --- changing (the server decides) ---------------------------------------

  create(actor: string, request: CreateArtifactRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    if (isRequest(request)) {
      const mixed = artifactCreateMixedFieldError(request);
      if (mixed) return Promise.resolve(invalid(mixed));
    }
    return this.write("artifact.create", actor, inDraft(request), (answer, member) => this.readBack(member, request, answer));
  }

  async revise(actor: string, request: ReviseArtifactRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    const { artifactId, changesLocked } = request;
    const own = changesLocked && artifactId && normalizeArtifactMember(actor) === ARTIFACT_USER_MEMBER ? await this.guard?.rewording({ ...request, artifactId }) : undefined;
    const answer = await this.write("artifact.revise", actor, inDraft(request), (kept, member) => this.readBack(member, request, kept)).catch(async (error: unknown) => {
      if (own) await this.guard?.notReworded(own, true);
      throw error;
    });
    // Not confirmed is not refused: the server may have taken it.
    if (own && !answer.ok) await this.guard?.notReworded(own, answer.error.code === "server_unavailable");
    return answer;
  }

  rename(actor: string, request: RenameArtifactRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return this.write("artifact.rename", actor, request, (answer, member) => this.summaryBack(member, request, answer));
  }

  sign(actor: string, request: SignArtifactRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return this.write("artifact.sign", actor, request, (answer, member) => this.summaryBack(member, request, answer));
  }

  updateAccess(actor: string, request: UpdateArtifactAccessRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return this.write("artifact.access", actor, request, (answer, member) => this.summaryBack(member, request, answer));
  }

  setArchived(actor: string, request: SetArtifactArchivedRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return this.write("artifact.archive", actor, request, (answer, member) => this.summaryBack(member, request, answer));
  }

  setRationale(actor: string, request: SetArtifactRationaleRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.write("artifact.rationale", actor, request, (answer, member) => this.readBack(member, request, answer));
  }

  async lock(actor: string, request: LockArtifactTextRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    const answer = await this.write("artifact.lock", actor, request, (kept, member) => this.readBack(member, request, kept));
    // Put back: should this copy not have been without them yet, what the server holds tells.
    if (answer.ok && request.back) await this.guard?.unsure(new Map(request.back.locks.map(({ id }) => [id, undefined])));
    return answer;
  }

  async unlock(actor: string, request: UnlockArtifactTextRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    const { artifactId } = request;
    const going: Releasing = artifactId ? await this.guard?.release({ ...request, artifactId }) ?? new Map() : new Map();
    let readHere = false;
    const given = await this.write("artifact.unlock", actor, request, (kept, member) => {
      readHere = true;
      return this.readBack(member, request, kept);
    }).catch(async (error: unknown) => {
      await this.guard?.unsure(going);
      throw error;
    });
    const stays = "from" in request && given.ok && given.value.lifecycle === "published" &&
      lockedWithin(given.value.version.content, given.value.locks ?? [], request.from, request.to).locked;
    // Read in this copy, which may be behind: what the server holds tells.
    if (stays && readHere) await this.guard?.unsure(going);
    const answer = stays && !readHere ? invalid<ArtifactReadResult>(OLDER_SERVER) : given;
    // Not confirmed is not refused: the server may have taken the lock off.
    if (!answer.ok) await (answer.error.code === "server_unavailable" ? this.guard?.unsure(going) : this.guard?.hold(going, request.conversationId));
    return answer;
  }

  askLockedChange(actor: string, request: AskLockedChangeRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.write("artifact.ask", actor, request, (answer, member) => this.readBack(member, request, answer));
  }

  /** Its bytes, kept on this device, go to the server first (serverFiles.ts). */
  addFile(actor: string, request: AddArtifactFileRequest): Promise<ArtifactResult<AddedArtifactFile>> {
    return this.write("artifact.file.add", actor, inDraft(request), async (answer) => {
      const file = await this.file(request.conversationId, request.file.id);
      return file && answer?.artifactId ? { ok: true, value: { artifactId: answer.artifactId, file } } : notFound("The file is not in the paper.");
    }, normalizeArtifactMember(actor) === ARTIFACT_USER_MEMBER ? USER_FILE_WAIT_MS : undefined);
  }

  removeFile(actor: string, request: RemoveArtifactFileRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.write("artifact.file.remove", actor, inDraft(request), (answer, member) => this.readBack(member, request, answer));
  }

  /** A file of any of a chat's papers. */
  async file(conversationId: string, fileId: string): Promise<ArtifactFile | undefined> {
    return (await this.deps.store.files(conversationId, fileId)).find(({ id }) => id === fileId);
  }

  /** Asks the User to confirm a change of hers; what is sent once she did is got ready meanwhile. */
  confirmed<T>(ask: () => Promise<T>): Promise<T> {
    this.link?.prepareWrite?.();
    return ask();
  }

  /** The papers of a chat she answered questions of and has not sent, for her Send all. */
  async answeredPapers(conversationId: string): Promise<AnsweredPaper[]> {
    const answered = (await this.deps.store.listByConversation(conversationId)).filter(({ archivedAt, decisions }) => !archivedAt && unsentDecisions(decisions).length > 0);
    return Promise.all(answered.map(async ({ id, name, owner, headVersion, paper, decisions, locks }) => ({
      artifactId: id, name, owner, version: headVersion, ...(paper?.head === "draft" ? { draft: true as const } : {}), decisions, locks,
      content: (await this.deps.store.getVersion(id, headVersion))?.content ?? ""
    })));
  }

  /**
   * The User's answers at this computer to changes of her locked text, about
   * to be sent. One that allows a change she confirms herself (`confirm`, with
   * the papers' names); false when she did not, and then none is sent.
   */
  async answerLockedChanges(answers: readonly DecisionPlace[], confirm: (papers: string[]) => Promise<boolean>): Promise<boolean> {
    const known = (await Promise.all(answers.map(async (answer) => {
      const record = await this.deps.store.getById(answer.artifactId);
      const lock = askedLockOf(record?.locks, answer);
      // Allowed is what she read on the card.
      return record && lock ? [{ record, lock, asked: { id: lock.asked.id, to: answer.wording ?? "", ...(answer.replaces === undefined ? {} : { from: answer.replaces }) }, allows: allowsLockedChange(answer) }] : [];
    }))).flat();
    const allowing = known.filter(({ allows }) => allows);
    if (allowing.length > 0 && !await this.confirmed(() => confirm(allowing.map(({ record }) => record.name)))) return false;
    for (const one of known) await this.guard?.answered(one.record.id, one.lock.id, one.asked, one.allows);
    return true;
  }

  private restore(actor: string, request: HubArtifactRestore): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.write("artifact.restore", actor, request, (answer, member) => this.readBack(member, request, answer));
  }

  saveDraft(actor: string, request: SaveArtifactDraftRequest): Promise<ArtifactResult<ArtifactDraftContent>> {
    return this.write("artifact.draft.save", actor, request, (answer, member) => this.draftBack(member, request, answer));
  }

  submitDraft(actor: string, request: SubmitArtifactDraftRequest): Promise<ArtifactResult<ArtifactDraftContent>> {
    return this.write("artifact.draft.submit", actor, request, (answer, member) => this.draftBack(member, request, answer));
  }

  replaceDraft(actor: string, request: ReplaceArtifactDraftRequest): Promise<ArtifactResult<ArtifactDraftContent>> {
    return this.write("artifact.draft.replace", actor, request, (answer, member) => this.draftBack(member, request, answer));
  }

  withdrawDraft(actor: string, request: WithdrawArtifactDraftRequest): Promise<ArtifactResult<ArtifactDraftSummary>> {
    return this.write("artifact.draft.withdraw", actor, request, async (answer, member) => {
      const drafts = await this.reader.listDrafts(member, { conversationId: request.conversationId, artifactId: answer?.artifactId ?? request.artifactId, name: request.name });
      if (!drafts.ok) return drafts;
      const draft = drafts.value.find((item) => item.id === (answer?.draftId ?? request.draftId));
      return draft ? { ok: true, value: draft } : notFound("Draft not found.");
    });
  }

  updateDraftRoster(actor: string, request: UpdateArtifactDraftRosterRequest): Promise<ArtifactResult<CollectingArtifactReadResult>> {
    return this.write("artifact.roster", actor, request, async (answer, member) => {
      const read = await this.readBack(member, request, answer);
      if (!read.ok) return read;
      return read.value.lifecycle === "collecting_drafts" ? { ok: true, value: read.value } : invalid("The paper is no longer collecting drafts.");
    });
  }

  publish(actor: string, request: PublishArtifactRequest): Promise<ArtifactResult<PublishedArtifactReadResult>> {
    return this.write("artifact.publish", actor, request, async (answer, member) => {
      const read = await this.readBack(member, request, answer);
      if (!read.ok) return read;
      return read.value.lifecycle === "published" ? { ok: true, value: read.value } : invalid("Published paper could not be read.");
    });
  }

  // --- where a paper stands --------------------------------------------------

  answerDecision(actor: string, request: AnswerDecisionRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.write("artifact.answer", actor, request, (answer, member) => this.readBack(member, request, answer));
  }

  publishDraft(actor: string, request: PublishPaperRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.write("artifact.publishDraft", actor, request, (answer, member) => this.readBack(member, request, answer));
  }

  setSignable(actor: string, request: SetPaperSignableRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return this.write("artifact.signable", actor, request, (answer, member) => this.summaryBack(member, request, answer));
  }

  askSignature(actor: string, request: AskPaperSignatureRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return this.write("artifact.askSign", actor, request, (answer, member) => this.summaryBack(member, request, answer));
  }

  declineSignature(actor: string, request: DeclinePaperSignatureRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return this.write("artifact.declineSign", actor, request, (answer, member) => this.summaryBack(member, request, answer));
  }

  decideChange(actor: string, request: DecidePaperChangeRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.write("artifact.decide", actor, request, (answer, member) => this.readBack(member, request, answer));
  }

  /** What the User has open. Nothing waits for it: one that was not told is told again while the paper stays open. */
  async view(request: PaperViewRequest): Promise<void> {
    await this.link?.view(request).catch((error: unknown) => {
      this.log("artifact.view-not-told", { artifactId: request.artifactId, view: request.view, message: error instanceof Error ? error.message : String(error) });
    });
  }

  /**
   * One document action: written to the server, which decides it; its
   * answer is returned once this copy shows what it accepted. When no answer
   * comes in time the action is taken back (unless a request is carrying
   * it) and the caller is told plainly that it was not confirmed (Д13).
   * `readBack` builds the answer from this copy when the server kept no
   * answer of its own (it was asked the same action again).
   */
  private async write<T>(
    kind: HubArtifactOpKind,
    actorRaw: string,
    request: unknown,
    readBack: (answer: HubArtifactAnswer | undefined, actor: string) => Promise<ArtifactResult<T>>,
    waitMs = ARTIFACT_SERVER_WAIT_MS
  ): Promise<ArtifactResult<T>> {
    if (!isRequest(request)) return invalid("A request is required.");
    const conversationId = request.conversationId;
    if (typeof conversationId !== "string" || !conversationId) return invalid("conversationId is required.");
    const actor = normalizeArtifactMember(actorRaw);
    if (!actor) return invalid("Missing acting member.");
    if (!isHubChatId(conversationId)) return notFound("Chat not found.");
    const link = this.link;
    if (!link) {
      return unavailable("This device is not linked to your server, so nothing was changed. Try again once it is.");
    }
    // Her window reads the paper in this copy, but for what a lock took the place of: only the answer tells that (`replaced`).
    // A member's tool gets what the server answered.
    const isBrief = actor === ARTIFACT_USER_MEMBER && kind !== "artifact.lock" && kind !== "artifact.unlock";
    const op = { opId: newOpId(), kind, conversationId, actor, request: wireRequest(request), ...(isBrief ? { brief: true } : {}) } as HubOp;
    const started = Date.now();
    const outcome = await link.write(op, this.deps.serverWaitMs ?? waitMs);
    this.log("artifact.server.answer", { kind, conversationId, opId: op.opId, status: outcome.status, ms: Date.now() - started,
      ...(outcome.status === "rejected" ? { reason: outcome.reason } : {}) });
    if (outcome.status === "unconfirmed") return unavailable(outcome.reason);
    if (outcome.status === "rejected") {
      // A server of an older program than this device's (it updates with the app).
      if (outcome.reason === HUB_UNKNOWN_OP_KIND) {
        return invalid(OLDER_SERVER);
      }
      return (outcome.artifact?.result as ArtifactResult<T> | undefined) ?? invalid(outcome.reason);
    }
    // Accepted: the caller's next read on this device sees its own change.
    const result = outcome.artifact?.result as ArtifactResult<T> | undefined;
    const artifactId = outcome.artifact?.artifactId ?? (request as { artifactId?: string }).artifactId;
    let isHere = await this.copied(link, outcome.seq);
    if (!isHere) {
      this.log("artifact.server.copy-behind", { kind, conversationId, opId: op.opId, seq: outcome.seq });
      if (isBrief && !result && artifactId) isHere = await this.refresh(conversationId, artifactId).then(() => true, () => false);
    }
    if (result) return result;
    if (isBrief && (!isHere || this.uncopied.has(artifactId ?? ""))) return unavailable(COPY_BEHIND);
    return readBack(outcome.artifact, actor);
  }

  /** True once this copy has the change at `seq`; the chat's line about it may still be on its way then. */
  private copied(link: ArtifactServerLink, seq: number): Promise<boolean> {
    return new Promise((resolve) => {
      const wait = { seq, done: (copied: boolean) => { if (this.copyWaits.delete(wait)) resolve(copied); } };
      this.copyWaits.add(wait);
      void link.applied(seq, ARTIFACT_COPY_WAIT_MS).then(wait.done, () => wait.done(false));
    });
  }

  private async readBack(
    actor: string,
    request: { conversationId: string; artifactId?: string; name?: string },
    answer: HubArtifactAnswer | undefined
  ): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.reader.read(actor, { conversationId: request.conversationId, artifactId: answer?.artifactId ?? request.artifactId, name: request.name });
  }

  private async summaryBack(
    actor: string,
    request: { conversationId: string; artifactId?: string; name?: string },
    answer: HubArtifactAnswer | undefined
  ): Promise<ArtifactResult<ArtifactSummary>> {
    const read = await this.readBack(actor, request, answer);
    return read.ok ? { ok: true, value: read.value.summary } : read;
  }

  private async draftBack(
    actor: string,
    request: { conversationId: string; artifactId?: string; name?: string; draftId?: string },
    answer: HubArtifactAnswer | undefined
  ): Promise<ArtifactResult<ArtifactDraftContent>> {
    const draftId = answer?.draftId ?? request.draftId;
    if (!draftId) return notFound("Draft not found.");
    return this.reader.readDraft(actor, { conversationId: request.conversationId, artifactId: answer?.artifactId ?? request.artifactId, name: request.name, draftId });
  }

  // --- the copy ------------------------------------------------------------

  /** A chat deleted here: its documents go, and stay gone. */
  async deleteConversationArtifacts(conversationId: string): Promise<void> {
    await this.guard?.forget(conversationId);
    return this.deps.store.deleteByConversation(conversationId);
  }

  /** Notes of changes this device made before documents moved to the server
   *  and never got into the chat. */
  flushPendingArtifactEvents(): Promise<void> {
    return this.reader.flushPendingArtifactEvents();
  }

  /** Every row of a chat's documents, for the one-time move to the server. */
  exportConversation(conversationId: string): Promise<Required<HubArtifactImportRows>> {
    return this.deps.store.exportConversation(conversationId);
  }

  /**
   * What the server accepted for documents, in its order: each document it
   * names is read again whole and replaces this copy's; then the notes of the
   * changes this device made are written into their chats. Throws (the feed
   * is read again from the same place) when the server could not be read.
   * `papers`: what they are now, as far as the server said it with the entries.
   */
  async applyServerEntries(entries: HubFeedEntry[], papers?: readonly HubPaperUpdate[]): Promise<void> {
    const me = this.link?.deviceId();
    const changed = new Map<string, string>(this.uncopied);
    const notes: Array<{ conversationId: string; artifactId: string; note: HubArtifactNote }> = [];
    for (const entry of entries) {
      const effect = entry.effect;
      if (effect.kind === "artifact.import") {
        for (const artifactId of effect.artifactIds) changed.set(artifactId, entry.conversationId);
        continue;
      }
      if (!isHubArtifactOpKind(effect.kind)) continue;
      const change = effect as Extract<HubOpEffect, { kind: HubArtifactOpKind }>;
      changed.set(change.artifactId, entry.conversationId);
      if (change.note && me && entry.deviceId === me) notes.push({ conversationId: entry.conversationId, artifactId: change.artifactId, note: change.note });
    }
    for (const [artifactId, conversationId] of changed) await this.refresh(conversationId, artifactId, papers);
    const through = entries.at(-1)?.seq ?? 0;
    for (const wait of [...this.copyWaits]) if (wait.seq <= through) wait.done(true);
    for (const { conversationId, artifactId, note } of notes) {
      if (!await this.deps.hasChat(conversationId)) continue;
      // The copy was just replaced with the server's, so it knows the message
      // the document was started for (that message's card shows the note).
      const originMessageId = (await this.deps.store.getById(artifactId).catch(() => undefined))?.originMessageId;
      await this.deps.postNote(conversationId, note.eventId, note.content, originMessageId ? { originMessageId } : undefined);
    }
  }

  /** Replaces this copy of one document with the server's. Reading the
   *  server is what may fail and be tried again (it throws); this device's
   *  own database refusing the copy is logged and tried with the next
   *  entries instead. */
  refresh(conversationId: string, artifactId: string, papers?: readonly HubPaperUpdate[]): Promise<void> {
    return this.serially(async () => {
      const link = this.requireLink();
      const update = papers?.find((paper) => paper.artifactId === artifactId);
      const updated = update && await updatedPaper(this.deps.store, update).catch(() => undefined);
      if (update) this.log("artifact.server.updated", { conversationId, artifactId, from: updated === "held" ? "held" : updated ? "update" : "whole" });
      if (updated === "held") {
        this.uncopied.delete(artifactId);
        return;
      }
      const state = updated ? updated.state : await link.artifact(artifactId);
      const bodies = state ? await this.bodiesFor(link, [state], updated?.bodies) : new Map<string, HubArtifactRevision>();
      this.assertLinked(link);
      try {
        if (state) await this.deps.store.applyServerStates(state.record.conversationId, [state], bodies);
        else await this.deps.store.forgetArtifact(artifactId);
        this.uncopied.delete(artifactId);
      } catch (error) {
        this.uncopied.set(artifactId, conversationId);
        this.log("artifact.server.copy-failed", { conversationId, artifactId, message: error instanceof Error ? error.message : String(error) });
        return;
      }
      void this.settleLocks(conversationId);
      this.notify(state?.record.conversationId ?? conversationId);
    });
  }

  /** Her message that answers these papers is about to read as taken: they are read first. One that cannot be read
   *  never holds the message back; a server that is gone does, and both are read again together. */
  async readAnswered(conversationId: string, artifactIds: readonly string[], papers?: readonly HubPaperUpdate[]): Promise<void> {
    for (const artifactId of artifactIds) {
      await this.refresh(conversationId, artifactId, papers).catch((error: unknown) => this.unread("artifact.server.answered-unread", { conversationId, artifactId }, error));
    }
  }

  private unread(event: string, what: Record<string, string>, error: unknown): void {
    if (error instanceof HubTransientError) throw error;
    this.log(event, { ...what, message: error instanceof Error ? error.message : String(error) });
  }

  /** Reads again the chats whose papers this copy holds from before statuses: this program, or the server, was updated
   *  after the other, and no change of a paper tells of it. Stops at a server that has no statuses yet, or is not there.
   *  `mayRead`: not a chat whose papers are still to move to the server. */
  async readStatuses(mayRead: (conversationId: string) => boolean): Promise<void> {
    const { link } = this;
    for (const conversationId of await this.deps.store.chatsWithoutStatuses()) {
      const still = (): boolean => this.link === link && mayRead(conversationId);
      if (!still()) continue;
      try {
        const states = await this.reloadConversation(conversationId, still);
        if (states.length > 0 && !states.some(({ record }) => record.paper)) return;
      } catch (error) {
        this.unread("artifact.server.statuses-unread", { conversationId }, error);
      }
    }
  }

  /** Replaces this copy of a chat's documents with the server's, which it
   *  answers: what the server does not have goes. `still`: whether that is
   *  still asked once the server answered. */
  reloadConversation(conversationId: string, still = (): boolean => true): Promise<HubArtifactState[]> {
    return this.serially(async () => {
      const link = this.requireLink();
      const all = await link.conversationArtifacts(conversationId);
      // A document this copy cannot hold as sent is kept here as it was (and
      // said in the log), never dropped, and never holds the others back.
      const held = all.filter((state) => !serverStateProblem(state));
      const kept = all.filter((state) => serverStateProblem(state)).map((state) => state.record.id);
      for (const artifactId of kept) {
        this.log("artifact.server.copy-failed", { conversationId, artifactId, message: serverStateProblem(all.find((state) => state.record.id === artifactId)!) });
      }
      const bodies = await this.bodiesFor(link, held);
      this.assertLinked(link);
      if (!still()) return [];
      await this.deps.store.applyServerStates(conversationId, held, bodies, { replaceConversation: true, keep: kept });
      void this.settleLocks(conversationId);
      this.notify(conversationId);
      return all;
    });
  }

  /** The User may have moved to another server while this one answered: what
   *  it has, or has not, says nothing of the documents here any more. */
  private assertLinked(link: ArtifactServerLink): void {
    if (this.link !== link) throw new Error("This device is linked to another server now.");
  }

  /** The bodies of the revisions this copy does not hold yet, or holds without what
   *  stood with them when they stopped being the current version; `told`: those the server sent already. */
  private async bodiesFor(link: ArtifactServerLink, states: HubArtifactState[], told?: ReadonlyMap<string, HubArtifactRevision>): Promise<Map<string, HubArtifactRevision>> {
    const metas = states.flatMap((state) => state.revisions);
    const held = await this.deps.store.heldRevisions(metas.map((meta) => meta.versionEventId));
    const bodies = new Map<string, HubArtifactRevision>();
    for (const meta of metas) {
      const own = held.get(meta.versionEventId);
      if (own?.contentHash === meta.contentHash && own.marksHash === meta.marksHash) continue;
      const revision = told?.get(meta.versionEventId) ?? await link.revision(meta.artifactId, meta.versionEventId);
      if (!revision || revision.contentHash !== meta.contentHash) {
        throw new Error(`The server could not give revision ${meta.versionEventId} of paper ${meta.artifactId}.`);
      }
      bodies.set(meta.versionEventId, revision);
    }
    return bodies;
  }

  private serially<T>(work: () => Promise<T>): Promise<T> {
    const run = this.copying.then(work, work);
    this.copying = run.catch(() => undefined);
    return run;
  }

  private requireLink(): ArtifactServerLink {
    if (!this.link) throw new Error("This device is not linked to your server.");
    return this.link;
  }

  private notify(conversationId: string): void {
    try {
      this.deps.onChanged?.(conversationId);
    } catch {
      // A window that cannot be told never breaks the copy.
    }
  }

  private log(event: string, payload: Record<string, unknown>): void {
    try {
      this.deps.logger?.(event, payload);
    } catch {
      // Logging never breaks a document action.
    }
  }
}

function isRequest(value: unknown): value is { conversationId?: unknown } & Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** This program knows Drafts: what it writes goes into one, until it is published (a program of before publishes with each change). */
function inDraft<T>(request: T): T | T & { draft: true } {
  return isRequest(request) ? { ...request, draft: true } : request;
}

/**
 * A request as it travels. A number that is not a number (a tool gave
 * "abc" for a version) travels as its text, so the server's rules refuse it
 * as they did here, instead of reading the JSON null as zero.
 */
function wireRequest(request: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(request, (_key, value: unknown) =>
    typeof value === "number" && !Number.isFinite(value) ? String(value) : value)) as Record<string, unknown>;
}

function invalid<T>(message: string): ArtifactResult<T> {
  return { ok: false, error: { code: "invalid_request", message } };
}

function notFound<T>(message: string): ArtifactResult<T> {
  return { ok: false, error: { code: "not_found", message } };
}

function unavailable<T>(message: string): ArtifactResult<T> {
  const error: ArtifactError = { code: "server_unavailable", message };
  return { ok: false, error };
}
