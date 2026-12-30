import { randomUUID } from "node:crypto";
import type {
  ArtifactLock, ArtifactReadResult, ArtifactResult, LockArtifactTextRequest, UnlockArtifactTextRequest
} from "../../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { decisionCards, decisionsOf } from "../../../shared/decisionCards";
import { type HubArtifactRestore, isArtifactLock, isArtifactRevision } from "../../../shared/hubOps";
import { lockablePlace, locksIn, withLock } from "../../../shared/lockedText";
import type { ArtifactRecord } from "../artifactStore";
import { archivedMutationError } from "./artifactRules";
import { fail, invalid, ok } from "./results";
import { isVersionNumber, validateContent } from "./validation";
import type { ArtifactModules } from "./modules";
import type { ArtifactServiceDeps } from "./dependencies";

/** How much of a locked text a refusal quotes. */
const QUOTED = 600;

const quoted = (text: string): string => `"${text.length > QUOTED ? `${text.slice(0, QUOTED)}...` : text}"`;

/** Text of the current version that only the User lets change. */
export class ArtifactLocks {
  constructor(
    private readonly artifacts: Pick<ArtifactModules, "artifactLookups" | "artifactMutations" | "artifactReads">,
    private readonly deps: Pick<ArtifactServiceDeps, "store">
  ) {}

  lock(actorRaw: string, request: LockArtifactTextRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.change(actorRaw, request, "locking its text", async (record) => {
      const head = await this.deps.store.getVersion(record.id, record.headVersion);
      if (!head || head.versionEventId !== request.versionEventId) {
        return fail({ code: "stale_version", message: `"${record.name}" has a newer version now. Select the text again to lock it.`, currentVersion: record.headVersion });
      }
      const place = Number.isFinite(request.from) && Number.isFinite(request.to) ? lockablePlace(head.content, request.from, request.to) : undefined;
      if (!place) return invalid("Select the text to lock.");
      const locks = record.locks ?? [];
      if (locks.some(({ passage }) => passage.from <= place.from && passage.to >= place.to)) return ok(undefined);
      return ok(withLock(head.content, locks, { id: randomUUID(), setAt: this.artifacts.artifactMutations.now(), passage: place }));
    });
  }

  unlock(actorRaw: string, request: UnlockArtifactTextRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.change(actorRaw, request, "unlocking its text", async (record) => {
      const locks = record.locks ?? [];
      return ok(locks.some(({ id }) => id === request.lockId) ? locks.filter(({ id }) => id !== request.lockId) : undefined);
    });
  }

  /** Takes the version the User agreed to as the current one again, whatever
   *  the database holds now: that is what is being undone. */
  async restore(actorRaw: string, request: HubArtifactRestore): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.artifacts.artifactMutations.withMutation(request.conversationId, async () => {
      const resolved = await this.usersDocument(actorRaw, request);
      if (!resolved.ok) return resolved;
      if (!isVersionNumber(request.version) || !isArtifactRevision(request.revision) || validateContent(request.revision.content) ||
          !Array.isArray(request.locks) || !request.locks.every(isArtifactLock)) return invalid("The version to put back is not valid.");
      const record = resolved.value;
      await this.artifacts.artifactMutations.commit({ conversationId: request.conversationId, artifactId: record.id }, "1", (sql) =>
        this.deps.store.restoreVersion({ ...request, artifactId: record.id, decisions: decisionsOf(decisionCards(request.revision.content), record.decisions) },
          this.artifacts.artifactMutations.now(), sql));
      this.artifacts.artifactMutations.notifyChanged(request.conversationId);
      return this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: record.id });
    });
  }

  /** Where the locked text stands in a new version, or why that version is not accepted. */
  carried(record: ArtifactRecord, actor: string, before: string, after: string): ArtifactResult<ArtifactLock[]> {
    const { kept, touched } = locksIn(before, record.locks ?? [], after);
    if (touched.length === 0) return ok(kept);
    const texts = touched.map((text) => `- ${quoted(text)}`).join("\n");
    const what = `Nothing was saved: this version of "${record.name}" changes, moves out or removes locked text:\n${texts}\n`;
    return fail({
      code: "text_locked",
      message: actor === ARTIFACT_USER_MEMBER
        ? `${what}Put it back as it was, or remove its lock first.`
        : `${what}Only the User can let locked text change. Put it back exactly as it was and revise again; everything outside it may change. If the locked text really has to change, ask the User.`
    });
  }

  private async usersDocument(actorRaw: string, request: { conversationId: string; artifactId?: string; name?: string }): Promise<ArtifactResult<ArtifactRecord>> {
    const context = await this.artifacts.artifactLookups.requireMember(actorRaw, request.conversationId);
    if (!context.ok) return context;
    if (context.value.actor !== ARTIFACT_USER_MEMBER) return fail({ code: "access_denied", message: "Only the User locks and unlocks text." });
    return this.artifacts.artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
  }

  /** `next` gives the document's locks after the change; nothing when it already is so. */
  private async change(
    actorRaw: string,
    request: LockArtifactTextRequest | UnlockArtifactTextRequest,
    action: string,
    next: (record: ArtifactRecord) => Promise<ArtifactResult<ArtifactLock[] | undefined>>
  ): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.artifacts.artifactMutations.withMutation(request.conversationId, async () => {
      const resolved = await this.usersDocument(actorRaw, request);
      if (!resolved.ok) return resolved;
      const record = resolved.value;
      if (record.lifecycle !== "published") return invalid("Publish the paper before locking its text.");
      const archived = archivedMutationError(record, action);
      if (archived) return fail(archived);
      const locks = await next(record);
      if (!locks.ok) return locks;
      if (locks.value) {
        const { value } = locks;
        await this.artifacts.artifactMutations.commit({ conversationId: request.conversationId, artifactId: record.id }, "1",
          (sql) => this.deps.store.updateLocks(record.id, value, sql));
        this.artifacts.artifactMutations.notifyChanged(request.conversationId);
      }
      return this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: record.id });
    });
  }
}
