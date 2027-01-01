import type {
  ArtifactDraftContent, ArtifactDraftView, ArtifactDiffResult, ArtifactReadResult, ArtifactResult, ArtifactSummary,
  ArtifactVersionContent, DiffArtifactRequest, ListArtifactDraftsRequest, PublishedArtifactReadResult, ReadArtifactDraftRequest,
  ReadArtifactRequest
} from "../../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { withAccords } from "../../../shared/accordProgress";
import { unifiedLineDiff } from "../../../shared/artifactDiff";
import { versionName } from "../../../shared/paperStatus";
import { versionMeta } from "../../../shared/paperSummary";
import { canReadDraft, draftContent, draftViews, mustSubmitOwnDraftFirst, summaryFromRecord } from "./artifactViews";
import { versionInForce } from "./paperMoves";
import { fail, invalid, ok, SUBMIT_OWN_DRAFT_FIRST_MESSAGE } from "./results";
import { isVersionNumber } from "./validation";
import type { ArtifactModules } from "./modules";
import type { ArtifactServiceDeps } from "./dependencies";

/** Reads documents, their versions and drafts. */
export class ArtifactReads {
  constructor(
    private readonly artifacts: Pick<ArtifactModules, "artifactLookups">,
    private readonly deps: Pick<ArtifactServiceDeps, "store">
  ) {}

  async list(actorRaw: string, conversationId: string): Promise<ArtifactResult<ArtifactSummary[]>> {
    const context = await this.artifacts.artifactLookups.requireMember(actorRaw, conversationId);
    if (!context.ok) {
      return context;
    }
    const records = await this.deps.store.listByConversation(conversationId);
    const standings = await this.deps.store.standings({ conversationId });
    const summaries = await Promise.all(records.map(async (record) => {
      const drafts = record.lifecycle === "collecting_drafts" ? await this.deps.store.listDrafts(record.id) : [];
      return summaryFromRecord(record, standings.get(record.id), drafts);
    }));
    // Her screens show where Accords stand; a member reads their documents.
    return ok(context.value.actor === ARTIFACT_USER_MEMBER && records.some((record) => record.originMessageId)
      ? withAccords(summaries, await this.deps.store.accordRecords(conversationId)) : summaries);
  }

  async read(actorRaw: string, request: ReadArtifactRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    const context = await this.artifacts.artifactLookups.requireMember(actorRaw, request.conversationId);
    if (!context.ok) {
      return context;
    }
    const resolved = await this.artifacts.artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
    if (!resolved.ok) {
      return resolved;
    }
    const record = resolved.value;
    if (record.lifecycle === "collecting_drafts") {
      if (request.version !== undefined) {
        return invalid("A collecting paper has no published version yet.");
      }
      return this.artifacts.artifactLookups.collectingRead(context.value.actor, record);
    }
    if (request.version !== undefined && !isVersionNumber(request.version)) {
      return invalid("version must be a positive integer.");
    }
    const version = request.version === undefined ? record.headVersion : Math.floor(request.version);
    const revision = request.versionEventId === undefined ? undefined : await this.deps.store.getRevision(record.id, request.versionEventId);
    const versionRecord = request.versionEventId === undefined ? await this.deps.store.getVersion(record.id, version) : revision;
    if (!versionRecord) {
      return fail({
        code: "not_found",
        message: request.versionEventId === undefined
          ? `Version ${version} of paper "${record.name}" does not exist (versions run 1..${versionInForce(record)}).`
          : `That text of "${record.name}" is not kept any more.`
      });
    }
    const isHead = versionRecord.version === record.headVersion && !revision?.superseded;
    const [standing, signatures, marks] = [
      (await this.deps.store.standings({ artifactId: record.id })).get(record.id), await this.deps.store.listSignatures(record.id),
      isHead ? undefined : await this.deps.store.marksOf(versionRecord.versionEventId)
    ];
    const summary = summaryFromRecord(record, standing);
    const { content, baseVersionEventId: _base, ...meta } = versionRecord;
    // A text that shows no number: a Draft as it stood before, or as a member would have it.
    const listed = versionMeta(record, { ...meta, ...(marks?.published ? { published: marks.published } : {}) }, signatures);
    const versionContent: ArtifactVersionContent = { ...listed, ...(revision?.superseded ? { note: meta.note, createdAt: meta.createdAt, signatures: [], draft: true } : {}), content };
    const sources = revision?.superseded ? [] : await this.deps.store.listVersionSources(record.id, versionRecord.version);
    const { locks, decisions } = isHead ? record : { locks: undefined, decisions: marks?.decisions };
    const files = (isHead ? undefined : marks?.files) ?? record.files;
    const value: PublishedArtifactReadResult = {
      lifecycle: "published", summary, version: versionContent, ...(record.subject ? { subject: record.subject } : {}), ...(record.rationale ? { rationale: record.rationale } : {}),
      ...(locks ? { locks } : {}), ...(decisions ? { decisions } : {}), ...(files ? { files } : {}), sources
    };
    return ok(request.includeHistory ? { ...value, history: (await this.deps.store.listVersionMetas(record.id)).map((one) => versionMeta(record, one, signatures)) } : value);
  }

  async diff(actorRaw: string, request: DiffArtifactRequest): Promise<ArtifactResult<ArtifactDiffResult>> {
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
      return invalid("A collecting paper has no published versions to compare.");
    }
    if (!isVersionNumber(request.fromVersion) || !isVersionNumber(request.toVersion)) {
      return invalid("fromVersion and toVersion must be positive integers.");
    }
    const fromVersion = Math.floor(request.fromVersion);
    const toVersion = Math.floor(request.toVersion);
    const [from, to] = await Promise.all([
      this.deps.store.getVersion(record.id, fromVersion),
      this.deps.store.getVersion(record.id, toVersion)
    ]);
    if (!from || !to) {
      const missing = !from ? fromVersion : toVersion;
      return fail({
        code: "not_found",
        message: `Version ${missing} of paper "${record.name}" does not exist (versions run 1..${versionInForce(record)}).`
      });
    }
    const isDraft = (version: number): boolean => version > versionInForce(record);
    return ok({
      summary: summaryFromRecord(record, (await this.deps.store.standings({ artifactId: record.id })).get(record.id)),
      fromVersion,
      toVersion,
      diff: unifiedLineDiff(from.content, to.content, {
        fromLabel: `${record.name} ${versionName(fromVersion, isDraft(fromVersion))}`,
        toLabel: `${record.name} ${versionName(toVersion, isDraft(toVersion))}`
      })
    });
  }

  async listDrafts(
    actorRaw: string,
    request: ListArtifactDraftsRequest
  ): Promise<ArtifactResult<ArtifactDraftView[]>> {
    const context = await this.artifacts.artifactLookups.requireMember(actorRaw, request.conversationId);
    if (!context.ok) {
      return context;
    }
    const resolved = await this.artifacts.artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
    if (!resolved.ok) {
      return resolved;
    }
    const drafts = await this.deps.store.listDrafts(resolved.value.id);
    return ok(draftViews(context.value.actor, resolved.value, drafts));
  }

  async readDraft(
    actorRaw: string,
    request: ReadArtifactDraftRequest
  ): Promise<ArtifactResult<ArtifactDraftContent>> {
    const context = await this.artifacts.artifactLookups.requireMember(actorRaw, request.conversationId);
    if (!context.ok) {
      return context;
    }
    const resolved = await this.artifacts.artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
    if (!resolved.ok) {
      return resolved;
    }
    const draft = await this.deps.store.getDraft(request.draftId);
    if (!draft || draft.artifactId !== resolved.value.id) {
      return fail({ code: "not_found", message: "Proposal not found." });
    }
    if (!canReadDraft(context.value.actor, draft)) {
      return draft.state === "editing"
        ? fail({ code: "not_found", message: "Proposal not found." })
        : fail({ code: "access_denied", message: "This proposal was not shared with you." });
    }
    const { actor } = context.value;
    if (draft.author !== actor
      && mustSubmitOwnDraftFirst(actor, resolved.value, await this.deps.store.listDrafts(resolved.value.id))) {
      return fail({ code: "access_denied", message: SUBMIT_OWN_DRAFT_FIRST_MESSAGE });
    }
    return ok(draftContent(draft));
  }
}
