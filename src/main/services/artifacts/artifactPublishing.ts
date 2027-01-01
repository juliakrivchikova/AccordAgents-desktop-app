import { randomUUID } from "node:crypto";
import type {
  ArtifactDecision, ArtifactReadResult, ArtifactResult, CreateArtifactRequest, PublishArtifactRequest, PublishedArtifactReadResult, ReviseArtifactRequest
} from "../../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { artifactContentHash, artifactRevision, artifactRevisionExistsSql } from "../artifactRevisions";
import {
  artifactMemberLabel, artifactNameKey, artifactReference, normalizeArtifactMemberList, normalizeArtifactName
} from "../../../shared/artifacts";
import { APP_ARTIFACT_SET_ACCESS_TOOL } from "../../../shared/appMcpToolContracts";
import { versionName } from "../../../shared/paperStatus";
import { type ArtifactDraftRecord, type ArtifactRecord, type ArtifactVersionSourceRecord, paperState } from "../artifactStore";
import { firstDecisions } from "./artifactDecisions";
import { archivedMutationError, artifactEvent, artifactOperation } from "./artifactRules";
import { summaryFromRecord } from "./artifactViews";
import { keptFrom } from "./paperGate";
import { asVersion, isDraftNow, paperAt, standOf } from "./paperMoves";
import { artifactCreateMixedFieldError, fail, invalid, ok } from "./results";
import {
  hashRequest, isOriginMessageId, normalizeDraftReaders, normalizeDraftRoster, normalizeLabels, normalizeNote, normalizeSubject, validateContent,
  validateMemberSets, validateName, validateOperationId
} from "./validation";
import type { ArtifactModules } from "./modules";
import type { ArtifactServiceDeps } from "./dependencies";

/** Creates a document and publishes its first version. */
export class ArtifactPublishing {
  constructor(
    private readonly artifacts: Pick<ArtifactModules, "artifactLookups" | "artifactMutations" | "artifactReads">,
    private readonly deps: Pick<ArtifactServiceDeps, "store">
  ) {}

  async create(actorRaw: string, request: CreateArtifactRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.artifacts.artifactMutations.withMutation(request.conversationId, async () => {
      const mixedField = artifactCreateMixedFieldError(request);
      if (mixedField) {
        return invalid(mixedField);
      }
      const context = await this.artifacts.artifactLookups.requireMember(actorRaw, request.conversationId);
      if (!context.ok) {
        return context;
      }
      const { actor, members } = context.value;
      const name = normalizeArtifactName(request.name);
      const nameError = validateName(name);
      if (nameError) {
        return invalid<ArtifactReadResult>(nameError);
      }
      const contributors = normalizeArtifactMemberList(request.contributors ?? []);
      const requiredSigners = normalizeArtifactMemberList(request.requiredSigners ?? []);
      const memberError = validateMemberSets(members, contributors, requiredSigners);
      if (memberError) {
        return invalid<ArtifactReadResult>(memberError);
      }
      const labelsResult = normalizeLabels(request.labels);
      if (typeof labelsResult === "string") {
        return invalid<ArtifactReadResult>(labelsResult);
      }
      const subject = normalizeSubject(request.subject);
      if (typeof subject === "string") {
        return invalid<ArtifactReadResult>(subject);
      }
      if (request.initialState === "collecting_drafts") {
        const operationIdError = validateOperationId(request.operationId);
        if (operationIdError) {
          return invalid(operationIdError);
        }
        const rosterResult = normalizeDraftRoster(
          members,
          request.allowedDraftAuthors,
          request.requiredDraftAuthors,
          request.audiencePolicyByAuthor
        );
        if (typeof rosterResult === "string") {
          return invalid(rosterResult);
        }
        const requestHash = hashRequest({
          name,
          contributors,
          labels: labelsResult,
          ...rosterResult,
          ...subject,
          ...(requiredSigners.length ? { requiredSigners } : {})
        });
        // The name is read first: the same request that won meanwhile is then found as the operation it is, not as a taken name.
        const existing = await this.deps.store.getByName(request.conversationId, artifactNameKey(name));
        const prior = await this.artifacts.artifactMutations.operationResult(
          request.conversationId,
          actor,
          "create_collecting",
          request.operationId,
          requestHash
        );
        if (prior) {
          return prior.ok
            ? this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: prior.value.artifactId })
            : prior;
        }
        if (existing) {
          return fail({
            code: "name_taken",
            message: `A paper named "${existing.name}" already exists in this chat.`
          });
        }
        const now = this.artifacts.artifactMutations.now();
        const record: ArtifactRecord = {
          id: randomUUID(),
          conversationId: request.conversationId,
          name,
          owner: actor,
          contributors: contributors.filter((member) => member !== actor),
          requiredSigners,
          labels: labelsResult,
          lifecycle: "collecting_drafts",
          paper: { head: "draft", signable: true, signableBy: actor },
          allowedDraftAuthors: rosterResult.allowedDraftAuthors,
          requiredDraftAuthors: rosterResult.requiredDraftAuthors,
          audiencePolicyByAuthor: rosterResult.audiencePolicyByAuthor,
          draftRosterRevision: 0,
          headVersion: 0,
          createdAt: now,
          updatedAt: now,
          ...(isOriginMessageId(request.originMessageId) ? { originMessageId: request.originMessageId } : {}),
          ...subject
        };
        const operation = artifactOperation(
          request.conversationId,
          actor,
          "create_collecting",
          request.operationId,
          requestHash,
          { artifactId: record.id },
          now,
          record.id
        );
        const event = artifactEvent(
          record,
          actor,
          "collection_created",
          `${artifactMemberLabel(actor)} created draft collection ${artifactReference(record.id, name)} · Drafts 0/${record.requiredDraftAuthors.length}`,
          now
        );
        const inserted = await this.artifacts.artifactMutations.commit(
          { conversationId: request.conversationId, artifactId: record.id, event },
          this.deps.store.operationCommittedSql(operation),
          sql => this.deps.store.insertCollectingArtifact(record, artifactNameKey(name), operation, event, sql)
        );
        if (!inserted) {
          const retry = await this.artifacts.artifactMutations.operationResult(
            request.conversationId,
            actor,
            "create_collecting",
            request.operationId,
            requestHash
          );
          if (retry?.ok) {
            return this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: retry.value.artifactId });
          }
          if (retry) {
            return retry;
          }
          const conflicting = await this.deps.store.getByName(request.conversationId, artifactNameKey(name));
          return conflicting
            ? fail({ code: "name_taken", message: `A paper named "${conflicting.name}" already exists in this chat.` })
            : invalid("The collecting paper could not be created.");
        }
        const durable = await this.artifacts.artifactMutations.operationResult(
          request.conversationId,
          actor,
          "create_collecting",
          request.operationId,
          requestHash
        );
        if (!durable?.ok) {
          return durable ?? invalid("Stored operation result is missing.");
        }
        this.artifacts.artifactMutations.notifyChanged(request.conversationId);
        await this.artifacts.artifactMutations.flushPendingArtifactEvents();
        return this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: durable.value.artifactId });
      }
      const contentError = validateContent(request.content);
      if (contentError) {
        return invalid<ArtifactReadResult>(contentError);
      }
      const decisions = firstDecisions(request.content);
      if (!decisions.ok) {
        return decisions;
      }
      const existing = await this.deps.store.getByName(request.conversationId, artifactNameKey(name));
      if (existing) {
        return fail<ArtifactReadResult>({
          code: "name_taken",
          message: `A paper named "${existing.name}" already exists in this chat. Names must be unique (case-insensitive); pick another name or revise the existing paper.`
        });
      }
      const now = this.artifacts.artifactMutations.now();
      const record: ArtifactRecord = {
        id: randomUUID(),
        conversationId: request.conversationId,
        name,
        owner: actor,
        contributors: contributors.filter((member) => member !== actor),
        requiredSigners: request.signable === true && requiredSigners.length === 0 ? [...new Set([ARTIFACT_USER_MEMBER, actor])] : requiredSigners,
        labels: labelsResult,
        lifecycle: "published",
        paper: { head: "draft", signable: request.signable ?? requiredSigners.length > 0, signableBy: actor },
        allowedDraftAuthors: [],
        requiredDraftAuthors: [],
        audiencePolicyByAuthor: {},
        draftRosterRevision: 0,
        headVersion: 1,
        createdAt: now,
        updatedAt: now,
        ...subject,
        decisions: decisions.value
      };
      const note = normalizeNote(request.note);
      const firstVersion = artifactRevision({ artifactId: record.id, version: 1, versionEventId: randomUUID(), content: request.content, author: actor, note, createdAt: now });
      const at = paperAt(record, firstVersion);
      const isToBePublished = (request.publish === true || request.draft !== true) && !keptFrom(at, actor);
      const first = isToBePublished ? asVersion(at, { by: actor, at: now, ...(note ? { note } : {}) }).record : record;
      const event = artifactEvent(
        record,
        actor,
        "created",
        `${artifactMemberLabel(actor)} created paper ${artifactReference(record.id, name)} · ${versionName(1, isDraftNow(first))}`,
        now
      );
      const inserted = await this.artifacts.artifactMutations.commit({ conversationId: request.conversationId, artifactId: record.id, event }, artifactRevisionExistsSql(record.id, firstVersion.versionEventId),
        sql => this.deps.store.insertArtifact(first, artifactNameKey(name), firstVersion, event, sql)
      );
      if (!inserted) {
        return invalid("The chat was deleted before the paper could be created.");
      }
      this.artifacts.artifactMutations.notifyChanged(request.conversationId);
      await this.artifacts.artifactMutations.flushPendingArtifactEvents();
      return this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: record.id });
    });
  }

  async publish(
    actorRaw: string,
    request: PublishArtifactRequest
  ): Promise<ArtifactResult<PublishedArtifactReadResult>> {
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
      const artifact = resolved.value;
      const contentError = validateContent(request.content);
      if (contentError) {
        return invalid(contentError);
      }
      const decisions = firstDecisions(request.content);
      if (!decisions.ok) {
        return decisions;
      }
      const operationIdError = validateOperationId(request.operationId);
      if (operationIdError) {
        return invalid(operationIdError);
      }
      const requiredSigners = normalizeArtifactMemberList(request.requiredSigners);
      const requestHash = hashRequest({
        artifactId: artifact.id,
        content: request.content,
        note: normalizeNote(request.note),
        requiredSigners,
        sources: request.sources
      });
      const prior = await this.artifacts.artifactMutations.operationResult<PublishedArtifactReadResult>(
        request.conversationId,
        actor,
        "publish_v1",
        request.operationId,
        requestHash
      );
      if (prior) {
        if (!prior.ok) {
          return prior as ArtifactResult<PublishedArtifactReadResult>;
        }
        if (prior.value.value) {
          return ok(prior.value.value);
        }
        const priorRead = await this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: prior.value.artifactId });
        return priorRead.ok && priorRead.value.lifecycle === "published"
          ? priorRead as ArtifactResult<PublishedArtifactReadResult>
          : invalid("Published paper could not be read.");
      }
      const ready = await this.firstTextReady(actor, members, artifact, requiredSigners);
      if (!ready.ok) {
        return ready;
      }
      const { drafts, currentSubmitted } = ready.value;
      if (!Array.isArray(request.sources) || request.sources.length === 0) {
        return invalid("sources must include every required submitted draft.");
      }
      const sourceIds = new Set<string>();
      const sources: ArtifactVersionSourceRecord[] = [];
      for (const source of request.sources) {
        if (sourceIds.has(source.draftId)) {
          return invalid(`Duplicate source draft: ${source.draftId}.`);
        }
        sourceIds.add(source.draftId);
        const draft = drafts.find((candidate) => candidate.id === source.draftId);
        if (!draft || draft.state === "editing") {
          return invalid(`Source draft ${source.draftId} is not a frozen draft of this paper.`);
        }
        if (source.disposition !== "considered" && source.disposition !== "excluded") {
          return invalid(`Invalid source disposition for ${source.draftId}.`);
        }
        const rationale = normalizeNote(source.exclusionRationale);
        if (source.disposition === "excluded" && !rationale) {
          return invalid(`Excluded source ${source.draftId} requires an exclusion rationale.`);
        }
        sources.push({
          artifactId: artifact.id,
          version: 1,
          draftId: draft.id,
          author: draft.author,
          submittedAt: draft.submittedAt ?? draft.updatedAt,
          contentHash: artifactContentHash(draft.content),
          disposition: source.disposition,
          exclusionRationale: rationale
        });
      }
      for (const author of artifact.requiredDraftAuthors) {
        const draft = currentSubmitted.get(author)!;
        const source = sources.find((candidate) => candidate.draftId === draft.id);
        if (!source || source.disposition !== "considered") {
          return invalid(`The current required draft from ${artifactMemberLabel(author)} must be a considered source.`);
        }
      }
      return this.writeFirst(actor, artifact, { content: request.content, note: normalizeNote(request.note), requiredSigners, decisions: decisions.value, sources, publish: true },
        request.operationId, requestHash);
    });
  }

  /**
   * The text an Accord's facilitator writes from the proposals: the Draft of
   * v1, which the facilitator publishes once it stands (paperPublishing.ts).
   * Each proposal that is in was read for it.
   */
  async writeFirstDraft(actorRaw: string, actor: string, members: string[], artifact: ArtifactRecord, request: ReviseArtifactRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    const decisions = firstDecisions(request.content);
    if (!decisions.ok) {
      return decisions;
    }
    if (artifact.requiredSigners.length === 0) {
      return invalid(`Nothing was saved: "${artifact.name}" says nobody who signs it. Name them with requiredSigners in ${APP_ARTIFACT_SET_ACCESS_TOOL}, then write its text again.`);
    }
    const ready = await this.firstTextReady(actor, members, artifact, artifact.requiredSigners);
    if (!ready.ok) {
      return ready;
    }
    const sources = [...ready.value.currentSubmitted.values()].map((draft): ArtifactVersionSourceRecord => ({
      artifactId: artifact.id, version: 1, draftId: draft.id, author: draft.author, submittedAt: draft.submittedAt ?? draft.updatedAt,
      contentHash: artifactContentHash(draft.content), disposition: "considered"
    }));
    const written = await this.writeFirst(actor, artifact, {
      content: request.content, note: normalizeNote(request.note), requiredSigners: artifact.requiredSigners, decisions: decisions.value, sources, publish: request.publish === true
    }, randomUUID(), hashRequest(request));
    return written.ok ? this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: artifact.id }) : written;
  }

  /** The proposals a first text is written from, or why it cannot be written yet. */
  private async firstTextReady(
    actor: string, members: string[], artifact: ArtifactRecord, requiredSigners: string[]
  ): Promise<ArtifactResult<{ drafts: ArtifactDraftRecord[]; currentSubmitted: Map<string, ArtifactDraftRecord> }>> {
    const archivedError = archivedMutationError(artifact, "publishing it");
    if (archivedError) {
      return fail(archivedError);
    }
    if (artifact.lifecycle !== "collecting_drafts") {
      return invalid("Only a collecting paper can publish its first version.");
    }
    if (artifact.owner !== actor) {
      return fail({ code: "access_denied", message: "Only the paper owner can publish v1." });
    }
    const signerError = validateMemberSets(members, [], requiredSigners);
    if (signerError) {
      return invalid(signerError);
    }
    const rosterResult = normalizeDraftRoster(
      members,
      artifact.allowedDraftAuthors,
      artifact.requiredDraftAuthors,
      artifact.audiencePolicyByAuthor
    );
    if (typeof rosterResult === "string") {
      return invalid(`Draft roster is no longer valid: ${rosterResult}`);
    }
    const drafts = await this.deps.store.listDrafts(artifact.id);
    const currentSubmitted = new Map(
      drafts.filter((draft) => draft.state === "submitted").map((draft) => [draft.author, draft])
    );
    const missing = artifact.requiredDraftAuthors.filter((author) => !currentSubmitted.has(author));
    if (missing.length > 0) {
      return invalid(`Cannot publish until required drafts are submitted: ${missing.map(artifactMemberLabel).join(", ")}.`);
    }
    for (const draft of currentSubmitted.values()) {
      const readersResult = normalizeDraftReaders(
        members,
        draft.author,
        draft.readers,
        artifact.audiencePolicyByAuthor[draft.author]
      );
      if (typeof readersResult === "string") {
        return invalid(`Draft audience for ${artifactMemberLabel(draft.author)} is no longer valid: ${readersResult}`);
      }
    }
    return ok({ drafts, currentSubmitted });
  }

  private async writeFirst(
    actor: string, artifact: ArtifactRecord, first: { content: string; note?: string; requiredSigners: string[]; decisions: ArtifactDecision[]; sources: ArtifactVersionSourceRecord[]; publish: boolean },
    operationId: string, requestHash: string
  ): Promise<ArtifactResult<PublishedArtifactReadResult>> {
    const { content, note, requiredSigners, decisions, sources } = first;
    const { conversationId } = artifact;
    const now = this.artifacts.artifactMutations.now();
    const revision = artifactRevision({ artifactId: artifact.id, version: 1, versionEventId: randomUUID(), content, author: actor, note, createdAt: now });
    const draft: ArtifactRecord = {
      ...artifact,
      lifecycle: "published",
      headVersion: 1,
      requiredSigners,
      updatedAt: now,
      decisions,
      paper: { ...standOf(artifact), signable: requiredSigners.length > 0 }
    };
    const at = paperAt(draft, revision);
    const written = first.publish && !keptFrom(at, actor) ? asVersion(at, { by: actor, at: now, ...(note ? { note } : {}) }).record : draft;
    const event = artifactEvent(
      artifact,
      actor,
      "published",
      `${artifactMemberLabel(actor)} ${isDraftNow(written) ? "revised" : "published"} ${artifactReference(artifact.id, artifact.name)} · ${versionName(1, isDraftNow(written))}${note ? ` — ${note}` : ""}`,
      now
    );
    const storedValue: PublishedArtifactReadResult = {
      lifecycle: "published",
      summary: summaryFromRecord({ ...written, paper: paperState(standOf(written)) }, isDraftNow(written) ? undefined : { inForce: { version: 1, versionEventId: revision.versionEventId }, signatures: [] }),
      version: {
        version: 1,
        versionEventId: revision.versionEventId,
        contentHash: revision.contentHash,
        author: actor,
        note,
        createdAt: now,
        signatures: [],
        content,
        ...(isDraftNow(written) ? { draft: true } : {})
      },
      ...(decisions.length ? { decisions } : {}),
      sources
    };
    const operation = artifactOperation(
      conversationId,
      actor,
      "publish_v1",
      operationId,
      requestHash,
      { artifactId: artifact.id, value: storedValue },
      now,
      artifact.id
    );
    const accepted = await this.artifacts.artifactMutations.commit({ conversationId: conversationId, artifactId: artifact.id, event }, this.deps.store.operationCommittedSql(operation),
      sql => this.deps.store.publishFirstVersion(artifact, written, revision, sources, operation, event, sql)
    );
    if (!accepted) {
      return invalid("Publication readiness changed before v1 could be committed.");
    }
    const durable = await this.artifacts.artifactMutations.operationResult<PublishedArtifactReadResult>(
      conversationId,
      actor,
      "publish_v1",
      operationId,
      requestHash
    );
    if (!durable?.ok || !durable.value.value) {
      return durable?.ok ? invalid("Stored operation result is invalid.") : durable ?? invalid("Stored operation result is missing.");
    }
    this.artifacts.artifactMutations.notifyChanged(conversationId);
    await this.artifacts.artifactMutations.flushPendingArtifactEvents();
    return ok(durable.value.value);
  }
}
