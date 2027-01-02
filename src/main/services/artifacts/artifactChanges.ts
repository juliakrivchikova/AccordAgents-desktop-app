import { randomUUID } from "node:crypto";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import type {
  ArtifactReadResult, ArtifactResult, ArtifactSummary, RemovedQuestion, RenameArtifactRequest, ReviseArtifactRequest, SetArtifactArchivedRequest,
  SetArtifactRationaleRequest, SignArtifactRequest, UpdateArtifactAccessRequest
} from "../../../shared/types";
import {
  artifactApprovalShortLabel, artifactMemberLabel, artifactNameKey, artifactReference, computeArtifactApproval,
  normalizeArtifactMember, normalizeArtifactMemberList, normalizeArtifactName
} from "../../../shared/artifacts";
import { answerText, sentAnswer } from "../../../shared/decisionCards";
import { versionName } from "../../../shared/paperStatus";
import type { ArtifactRecord } from "../artifactStore";
import { carriedDecisions, sayRemoved } from "./artifactDecisions";
import { archivedMutationError, artifactEvent, canManageAccess, requireContributor } from "./artifactRules";
import { concerned, freed, keptFrom } from "./paperGate";
import { signedNews } from "./paperNow";
import { isAsRead, isDraftNow, standOf, versionInForce, withSignature, withState, withText } from "./paperMoves";
import { fail, invalid } from "./results";
import {
  isVersionNumber, normalizeLabels, normalizeNote, validateContent, validateMemberSets, validateName, validateRationale
} from "./validation";
import type { ArtifactModules } from "./modules";
import type { ArtifactServiceDeps } from "./dependencies";

/** Changes a published document. */
export class ArtifactChanges {
  constructor(
    private readonly artifacts: Pick<ArtifactModules, "artifactLocks" | "artifactLookups" | "artifactMutations" | "artifactPublishing" | "artifactReads" | "paperGate" | "paperPublishing">,
    private readonly deps: Pick<ArtifactServiceDeps, "store">
  ) {}

  async deleteConversationArtifacts(conversationId: string): Promise<void> {
    await this.artifacts.artifactMutations.withMutation(conversationId, () => this.deps.store.deleteByConversation(conversationId));
  }

  /**
   * The next text of a paper: of its Draft, which a published version gets
   * first. A program of before Drafts says nothing of one (`draft`), and its
   * text is a version at once unless something keeps it from being published.
   * While the User has the Draft on a screen, a member's text waits beside it
   * for her word (paperActs.ts).
   */
  async revise(actorRaw: string, request: ReviseArtifactRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    const { artifactLocks, artifactLookups, artifactMutations, artifactPublishing, artifactReads, paperGate, paperPublishing } = this.artifacts;
    return artifactMutations.withMutation(request.conversationId, async () => {
      const context = await artifactLookups.requireMember(actorRaw, request.conversationId);
      if (!context.ok) {
        return context;
      }
      const { actor, members } = context.value;
      const resolved = await artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
      if (!resolved.ok) {
        return resolved;
      }
      const record = resolved.value;
      const refused = requireContributor(record, actor, "revise") ?? archivedMutationError(record, "revising it");
      if (refused) {
        return fail<ArtifactReadResult>(refused);
      }
      const contentError = validateContent(request.content);
      if (record.lifecycle !== "published") {
        if (request.draft !== true) return invalid("Publish the paper before revising published versions.");
        return contentError ? invalid(contentError) : artifactPublishing.writeFirstDraft(actorRaw, actor, members, record, request);
      }
      if (!isVersionNumber(request.baseVersion)) {
        return invalid<ArtifactReadResult>("baseVersion must be the version number your edit is based on.");
      }
      if (contentError) {
        return invalid<ArtifactReadResult>(contentError);
      }
      const held = await paperGate.refusal(record, actor);
      if (held) {
        return fail(held);
      }
      const baseVersion = Math.floor(request.baseVersion);
      const at = await artifactLookups.paperNow(record);
      const base = request.baseVersionEventId;
      const isCurrent = base === undefined ? baseVersion === record.headVersion
        : at !== undefined && isAsRead(at, base) && baseVersion === (base === at.head.versionEventId ? record.headVersion : versionInForce(record));
      if (!at || !isCurrent || (request.baseContentHash !== undefined && request.baseContentHash !== at.head.contentHash)) {
        return artifactLookups.staleVersionError(record, baseVersion, request.draft ? await this.movedOn(record, base) : undefined);
      }
      if (base === undefined && isDraftNow(record)) {
        return invalid(`Nothing was saved: the edits of a Draft have no numbers, so say which text yours is made on. Read "${record.name}" and pass its versionEventId as baseVersionEventId.`);
      }
      const now = artifactMutations.now();
      const standing = artifactLocks.carried(record, actor, at.head.content, request.content, request.changesLocked === true);
      if (!standing.ok) {
        return standing;
      }
      const { locks, unasked } = standing.value;
      const carried = carriedDecisions(record, actor, at.head.content, request.content, locks, now);
      if (!carried.ok) {
        return carried;
      }
      const { decisions, removed, out } = carried.value;
      const read = (): Promise<ArtifactResult<ArtifactReadResult>> => artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: record.id });
      const note = normalizeNote(request.note);
      const next = withState(withText(at, { content: request.content, author: actor, note, locks, decisions, ...(request.changesLocked ? { isKept: true as const } : {}) }, now), { removed: out });
      const isToBePublished = (request.publish === true || request.draft !== true) && !keptFrom(next, actor);
      const change = at.record.paper.change;
      if (actor !== ARTIFACT_USER_MEMBER && paperGate.isReading(record)) {
        const waits = { id: randomUUID(), by: actor, at: now, ...(note ? { note } : {}), from: at.head.versionEventId, to: next.head.versionEventId, ...(isToBePublished ? { publish: true as const, ...(note ? { versionNote: note } : {}) } : {}) };
        const stored = await artifactMutations.store({ ...withState(at, { change: waits }), revisions: next.revisions });
        return stored ? read() : artifactLookups.staleVersionError(record, baseVersion);
      }
      const done = isToBePublished ? await paperPublishing.asNext(next, actor, note, now) : next;
      const isOut = done.record.paper.head === "published";
      const stored = await artifactMutations.store(withState(done, { change: undefined, ...(change ? { refused: undefined } : {}) }), {
        // Her own edits of a Draft are told once she publishes it.
        ...(actor === ARTIFACT_USER_MEMBER && !isOut ? {} : { event: revisedEvent(done.record, actor, note, removed, now) }),
        ...(change ? { tell: [{ kind: "overtaken", to: change.by }, ...freed(record, change.by)] } : {}),
        ...(unasked ? { unasked } : {})
      });
      // Another writer advanced the head between our read and the guarded
      // write (only possible across processes; in-process writes are queued).
      return stored ? read() : artifactLookups.staleVersionError(await this.deps.store.getById(record.id) ?? record, baseVersion);
    });
  }

  /** Why an edit of a Draft was written on a text that is not the current one any more. */
  private async movedOn(record: ArtifactRecord, base: string | undefined): Promise<string> {
    const head = await this.deps.store.getVersion(record.id, record.headVersion);
    const before = base === undefined ? undefined : await this.deps.store.getRevision(record.id, base);
    const again = `Nothing was saved. Read "${record.name}" again and make your change on what it says now.`;
    if (!isDraftNow(record)) return `"${record.name}" was changed since you read it: v${record.headVersion} is the version in force now, and there is no Draft beside it. ${again}`;
    if (before && !before.superseded && before.contentHash !== head?.contentHash) return `"${record.name}" has a Draft beside v${before.version} already. ${again}`;
    if (!before || before.contentHash !== head?.contentHash) return `"${record.name}" was changed since you read it: its Draft has another text now. ${again}`;
    const answers = (record.decisions ?? []).flatMap((decision) => {
      const sent = sentAnswer(decision);
      return sent ? [`- "${decision.question}": "${answerText(sent)}"`] : [];
    });
    return `User changed her answers in "${record.name}" while you were writing. Nothing was saved. What she says now:\n${answers.join("\n")}\nRead the paper again and write your change for these answers.`;
  }

  async rename(actorRaw: string, request: RenameArtifactRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return this.artifacts.artifactMutations.withMutation(request.conversationId, async () => {
      const context = await this.artifacts.artifactLookups.requireMember(actorRaw, request.conversationId);
      if (!context.ok) {
        return context;
      }
      const { actor } = context.value;
      const resolved = await this.artifacts.artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
      if (!resolved.ok) {
        return resolved;
      }
      const record = resolved.value;
      const accessError = requireContributor(record, actor, "rename");
      if (accessError) {
        return fail<ArtifactSummary>(accessError);
      }
      const archivedError = archivedMutationError(record, "renaming it");
      if (archivedError) {
        return fail<ArtifactSummary>(archivedError);
      }
      const newName = normalizeArtifactName(request.newName);
      const nameError = validateName(newName);
      if (nameError) {
        return invalid<ArtifactSummary>(nameError);
      }
      const newKey = artifactNameKey(newName);
      const existing = await this.deps.store.getByName(request.conversationId, newKey);
      if (existing && existing.id !== record.id) {
        return fail<ArtifactSummary>({
          code: "name_taken",
          message: `A paper named "${existing.name}" already exists in this chat.`
        });
      }
      if (record.name === newName) {
        return this.artifacts.artifactLookups.summaryResult(record.id);
      }
      const oldName = record.name;
      const now = this.artifacts.artifactMutations.now();
      // Rename is a label change only: no new version, signatures untouched.
      const event = artifactEvent(
        record,
        actor,
        "renamed",
        `${artifactMemberLabel(actor)} renamed paper ${artifactReference(record.id, newName)} (was "${oldName}")`,
        now
      );
      await this.artifacts.artifactMutations.commit({ conversationId: request.conversationId, artifactId: record.id, event }, "1",
        sql => this.deps.store.updateName(record.id, newName, newKey, now, event, sql)
      );
      this.artifacts.artifactMutations.notifyChanged(request.conversationId);
      await this.artifacts.artifactMutations.flushPendingArtifactEvents();
      return this.artifacts.artifactLookups.summaryResult(record.id);
    });
  }

  /** What the content rests on: the document's own field, outside every
   *  version, so nobody signs it and a change keeps the signatures. */
  async setRationale(actorRaw: string, request: SetArtifactRationaleRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.artifacts.artifactMutations.withMutation(request.conversationId, async () => {
      const context = await this.artifacts.artifactLookups.requireMember(actorRaw, request.conversationId);
      if (!context.ok) {
        return context;
      }
      const resolved = await this.artifacts.artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
      if (!resolved.ok) {
        return resolved;
      }
      const record = resolved.value;
      if (record.lifecycle !== "published") {
        return invalid<ArtifactReadResult>("Its proposals are still being collected: write its text first, then its Details.");
      }
      const accessError = requireContributor(record, context.value.actor, "change the rationale of") ?? archivedMutationError(record, "changing its rationale");
      if (accessError) {
        return fail<ArtifactReadResult>(accessError);
      }
      const rationaleError = validateRationale(request.rationale);
      if (rationaleError) {
        return invalid<ArtifactReadResult>(rationaleError);
      }
      const rationale = request.rationale.trim() ? request.rationale : undefined;
      if (rationale !== record.rationale) {
        await this.artifacts.artifactMutations.commit({ conversationId: request.conversationId, artifactId: record.id }, "1",
          sql => this.deps.store.updateRationale(record.id, rationale, this.artifacts.artifactMutations.now(), sql)
        );
        this.artifacts.artifactMutations.notifyChanged(request.conversationId);
      }
      return this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: record.id });
    });
  }

  async sign(actorRaw: string, request: SignArtifactRequest): Promise<ArtifactResult<ArtifactSummary>> {
    const { artifactLookups, artifactMutations } = this.artifacts;
    return artifactMutations.withMutation(request.conversationId, async () => {
      const context = await artifactLookups.requireMember(actorRaw, request.conversationId);
      if (!context.ok) {
        return context;
      }
      const { actor } = context.value;
      const resolved = await artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
      if (!resolved.ok) {
        return resolved;
      }
      const record = resolved.value;
      if (record.lifecycle !== "published") {
        return invalid<ArtifactSummary>("Publish the paper before signing a published version.");
      }
      const isUser = actor === ARTIFACT_USER_MEMBER;
      const { signable, asked: setAside, signRequest = setAside } = standOf(record);
      // The User signs any paper, asked or not (2026-12-31).
      if (!isUser && !signable) {
        return fail<ArtifactSummary>({ code: "access_denied", message: `"${record.name}" is not there to be signed: nobody has to agree to it (signable is off).` });
      }
      if (!isUser && !record.requiredSigners.includes(actor)) {
        return fail<ArtifactSummary>({
          code: "access_denied",
          message: `${artifactMemberLabel(actor)} is not in the required-signer set of "${record.name}" (required: ${record.requiredSigners.map(artifactMemberLabel).join(", ") || "none"}).`
        });
      }
      const archivedError = archivedMutationError(record, "signing it");
      if (archivedError) {
        return fail<ArtifactSummary>(archivedError);
      }
      if (request.version !== undefined && !isVersionNumber(request.version)) {
        return invalid<ArtifactSummary>("version must be a positive integer.");
      }
      const at = await artifactLookups.paperNow(record);
      const [inForce, isDraft] = [versionInForce(record), isDraftNow(record)];
      // Unasked, a member means what it read last: never an earlier version in place of the Draft.
      const version = request.version === undefined ? record.headVersion : Math.floor(request.version);
      if (isDraft && version === record.headVersion) {
        return invalid<ArtifactSummary>(`"${record.name}" is a Draft now, and a Draft is not signed: publish it first.${inForce ? ` v${inForce} is still in force: to sign that one, name it.` : ""}`);
      }
      const signed = at && (isDraft ? at.inForce?.revision : at.head);
      if (!signed || version > inForce) {
        return fail<ArtifactSummary>({ code: "not_found", message: `Version ${version} of paper "${record.name}" does not exist (versions run 1..${inForce}).` });
      }
      if (version < inForce) {
        return invalid<ArtifactSummary>(`v${version} of "${record.name}" is an earlier version: v${inForce} took its place, so read and sign that one.`);
      }
      if ((request.versionEventId !== undefined && request.versionEventId !== signed.versionEventId) ||
          (request.contentHash !== undefined && request.contentHash !== signed.contentHash)) {
        return fail<ArtifactSummary>({ code: "stale_version", message: "The displayed paper version now refers to different content; read it again before signing." });
      }
      const existing = (await this.deps.store.listSignatures(record.id)).filter(({ versionEventId, contentHash }) => versionEventId === signed.versionEventId && contentHash === signed.contentHash);
      if (existing.some(({ signer }) => signer === actor)) {
        return artifactLookups.summaryResult(record.id);
      }
      const now = artifactMutations.now();
      // Signed by her where nobody was to sign (a program of before Signable): she wants it signed.
      const next = withSignature(signable ? at : withState(at, { signable: true, signableBy: actor }, { requiredSigners: signersWith(record) }), signed, actor, now);
      const approval = computeArtifactApproval(next.record.requiredSigners, [...existing.map(({ signer, signedAt }) => ({ signer, signedAt })), { signer: actor, signedAt: now }]);
      // The notes count those asked to sign: a signature of the User's nobody asked for says only that she signed.
      const { userSignedUnasked: _unasked, ...asked } = approval;
      const approvalSuffix = !asked.requiredSigners.length || asked.requiredSigners.includes(actor) ? ` (${artifactApprovalShortLabel(asked)})` : "";
      // One commit: a signature the User saw accepted is never left without what records it.
      await artifactMutations.store(next, {
        event: artifactEvent(record, actor, "signed", `${artifactMemberLabel(actor)} signed ${artifactReference(record.id, record.name)} v${version}${approvalSuffix}`, now),
        ...(isUser ? { tell: signedNews(at, concerned(record, signRequest?.by)) } : {})
      });
      return artifactLookups.summaryResult(record.id);
    });
  }

  async updateAccess(actorRaw: string, request: UpdateArtifactAccessRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return this.artifacts.artifactMutations.withMutation(request.conversationId, async () => {
      const context = await this.artifacts.artifactLookups.requireMember(actorRaw, request.conversationId);
      if (!context.ok) {
        return context;
      }
      const { actor, members } = context.value;
      const resolved = await this.artifacts.artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
      if (!resolved.ok) {
        return resolved;
      }
      const record = resolved.value;
      if (!canManageAccess(record, actor)) {
        return fail<ArtifactSummary>({
          code: "access_denied",
          message: `Only User or the owner (${artifactMemberLabel(record.owner)}) can manage owner, contributors, or required signers of "${record.name}".`
        });
      }
      const archivedError = archivedMutationError(record, "changing access");
      if (archivedError) {
        return fail<ArtifactSummary>(archivedError);
      }
      const nextOwner = request.owner === undefined ? record.owner : normalizeArtifactMember(request.owner);
      const nextContributors = request.contributors === undefined
        ? record.contributors
        : normalizeArtifactMemberList(request.contributors);
      const nextRequiredSigners = request.requiredSigners === undefined
        ? record.requiredSigners
        : normalizeArtifactMemberList(request.requiredSigners);
      if (!nextOwner) {
        return invalid<ArtifactSummary>("owner must be a chat member.");
      }
      const memberError = validateMemberSets(members, [nextOwner, ...nextContributors], nextRequiredSigners);
      if (memberError) {
        return invalid<ArtifactSummary>(memberError);
      }
      let nextLabels = record.labels;
      if (request.labels !== undefined) {
        const labelsResult = normalizeLabels(request.labels);
        if (typeof labelsResult === "string") {
          return invalid<ArtifactSummary>(labelsResult);
        }
        nextLabels = labelsResult;
      }
      // Whoever names signers wants it signed, unless the User said the paper is not there for that.
      const paper = standOf(record);
      const isSaid = request.requiredSigners !== undefined && record.lifecycle === "published" && (actor === ARTIFACT_USER_MEMBER || paper.signableBy !== ARTIFACT_USER_MEMBER);
      const signable = isSaid ? nextRequiredSigners.length > 0 : paper.signable;
      const access = {
        owner: nextOwner, contributors: nextContributors.filter(member => member !== nextOwner), requiredSigners: nextRequiredSigners, labels: nextLabels,
        paper: signable === paper.signable ? paper : { ...paper, signable, signableBy: actor, asked: undefined, takenDown: undefined, signRequest: undefined }
      };
      await this.artifacts.artifactMutations.commit({ conversationId: request.conversationId, artifactId: record.id }, "1",
        sql => this.deps.store.updateAccess(record.id, access, this.artifacts.artifactMutations.now(), sql)
      );
      this.artifacts.artifactMutations.notifyChanged(request.conversationId);
      return this.artifacts.artifactLookups.summaryResult(record.id);
    });
  }

  async setArchived(actorRaw: string, request: SetArtifactArchivedRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return this.artifacts.artifactMutations.withMutation(request.conversationId, async () => {
      const context = await this.artifacts.artifactLookups.requireMember(actorRaw, request.conversationId);
      if (!context.ok) {
        return context;
      }
      const { actor } = context.value;
      if (typeof request.archived !== "boolean") {
        return invalid<ArtifactSummary>("archived must be true or false.");
      }
      const resolved = await this.artifacts.artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
      if (!resolved.ok) {
        return resolved;
      }
      const record = resolved.value;
      if (!canManageAccess(record, actor)) {
        return fail<ArtifactSummary>({
          code: "access_denied",
          message: `Only User or the owner (${artifactMemberLabel(record.owner)}) can archive or restore "${record.name}".`
        });
      }
      const alreadyArchived = Boolean(record.archivedAt);
      if (request.archived === alreadyArchived) {
        return this.artifacts.artifactLookups.summaryResult(record.id);
      }
      const now = this.artifacts.artifactMutations.now();
      const event = artifactEvent(
        record,
        actor,
        request.archived ? "archived" : "restored",
        `${artifactMemberLabel(actor)} ${request.archived ? "archived" : "restored"} paper ${artifactReference(record.id, record.name)}`,
        now
      );
      await this.artifacts.artifactMutations.commit({ conversationId: request.conversationId, artifactId: record.id, event }, "1",
        sql => this.deps.store.updateArchived(record.id, request.archived ? now : undefined, now, event, sql)
      );
      this.artifacts.artifactMutations.notifyChanged(request.conversationId);
      await this.artifacts.artifactMutations.flushPendingArtifactEvents();
      return this.artifacts.artifactLookups.summaryResult(record.id);
    });
  }
}

/** Who signs a paper the User wants signed: she, its owner, and whoever was asked before. */
export const signersWith = ({ requiredSigners, owner }: Pick<ArtifactRecord, "requiredSigners" | "owner">): string[] => [...new Set([...requiredSigners, ARTIFACT_USER_MEMBER, owner])];

/** What the chat says of a new text: which one it is, what its member says of it, and the questions it took out that she had answered. */
export function revisedEvent(record: ArtifactRecord, actor: string, note: string | undefined, removed: readonly RemovedQuestion[], now: string): ReturnType<typeof artifactEvent> {
  const said = [note, sayRemoved(removed)].filter(Boolean).join(note && !/[.!?…]$/.test(note) ? ". " : " ");
  return artifactEvent(record, actor, "revised",
    `${artifactMemberLabel(actor)} revised ${artifactReference(record.id, record.name)} · ${versionName(record.headVersion, isDraftNow(record))}${said ? ` — ${said}` : ""}`, now);
}
