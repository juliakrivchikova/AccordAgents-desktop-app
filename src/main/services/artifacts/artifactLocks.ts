import { randomUUID } from "node:crypto";
import type {
  ArtifactLock, ArtifactReadResult, ArtifactReferenceRequest, ArtifactResult, AskLockedChangeRequest, LockArtifactTextRequest, LockedChangeAsked, LocksBefore, UnlockArtifactTextRequest
} from "../../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { APP_ARTIFACT_REQUEST_CHANGE_TOOL } from "../../../shared/appMcpToolContracts";
import { documentText } from "../../../shared/documentText";
import { documentWords } from "../../../shared/documentWords";
import { type HubArtifactRestore, isArtifactLock, isArtifactRevision } from "../../../shared/hubOps";
import { allowedWordings, askedDecisions, askedLocks, isUnsettled, lockedChangeAnswer, lockToPutBack } from "../../../shared/lockedChange";
import { ALLOW_LOCKED_CHANGE } from "../../../shared/lockedChangeWords";
import { locksReworded, withLock, withoutLockOn } from "../../../shared/lockedPieces";
import { lockablePlace, locksIn, locksInPlace } from "../../../shared/lockedText";
import { touchedWords } from "../../../shared/touchedWords";
import type { ArtifactRecord } from "../artifactStore";
import { archivedMutationError, requireContributor } from "./artifactRules";
import { locksAsked, meets, standingAgain } from "./lockedRequests";
import { inDraft, standOf, withLocks, withoutIdleDraft } from "./paperMoves";
import { fail, invalid, ok } from "./results";
import { isVersionNumber, validateContent } from "./validation";
import type { ArtifactModules } from "./modules";
import type { ArtifactServiceDeps } from "./dependencies";

/** The id her app gave it, by which the app knows it again; never that of a lock that stands. */
const newLockId = (given: unknown, locks: readonly ArtifactLock[]): string =>
  typeof given === "string" && /^[0-9a-f-]{36}$/.test(given) && !locks.some(({ id }) => id === given) ? given : randomUUID();

/** Text of the current version that only the User lets change. */
export class ArtifactLocks {
  constructor(
    private readonly artifacts: Pick<ArtifactModules, "artifactLookups" | "artifactMutations" | "artifactReads" | "paperGate">,
    private readonly deps: Pick<ArtifactServiceDeps, "store">
  ) {}

  lock(actorRaw: string, request: LockArtifactTextRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.change(actorRaw, true, request, "locking its text", async (record, content, versionEventId) => {
      const locks = record.locks ?? [];
      if (request.back) return this.putBack(record, content, request.back);
      if (!(await this.isTextOf(record, request.versionEventId, { versionEventId, content }))) return selectAgain(record, "lock");
      const place = Number.isFinite(request.from) && Number.isFinite(request.to) ? lockablePlace(content, request.from, request.to) : undefined;
      if (!place) return invalid("Select the text to lock.");
      if (locks.some(({ passage }) => passage.from <= place.from && passage.to >= place.to)) return ok(undefined);
      // What it meets becomes one lock with it: a question about the words of one of them would be lost.
      const asking = askedLocks(locks.filter(({ passage }) => meets(passage, place))).find((lock) => isUnsettled(lock, record.decisions));
      if (asking) return invalid(`@${asking.asked.by} asks to change a part of this text. Answer that first, then lock the rest.`);
      return ok(withLock(content, locks, { id: newLockId(request.lockId, locks), setAt: this.artifacts.artifactMutations.now(), passage: place }, (lock) => askedStill([lock], record).length > 0));
    });
  }

  /** What was asked about the words that are unlocked, or about the whole of a lock that loses a part, is asked no more:
   *  its member is told (ArtifactCommittedChange.unasked). A request about a piece that stays locked stays with it. */
  unlock(actorRaw: string, request: UnlockArtifactTextRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.change(actorRaw, true, request, "unlocking its text", async (record, content, versionEventId) => {
      const locks = record.locks ?? [];
      if ("lockId" in request) {
        const goes = locks.find(({ id }) => id === request.lockId);
        if (!goes) return ok(undefined);
        // Undone, a lock opens nothing that was locked before it.
        const back = request.back ? await this.stoodBefore(record, content, request.back) : [];
        if (!back) return invalid("The locks that stood there before could not be put back, so nothing was unlocked.");
        return ok([...locks.filter((lock) => lock !== goes), ...back.map((lock) => standingAgain(lock, [goes]))]);
      }
      if (!(await this.isTextOf(record, request.versionEventId, { versionEventId, content }))) return selectAgain(record, "unlock");
      if (!Number.isFinite(request.from) || !Number.isFinite(request.to)) return invalid("Select the text to unlock.");
      const left = withoutLockOn(content, locks, request.from, request.to, randomUUID);
      return ok(left.length !== locks.length || left.some((lock, index) => lock !== locks[index]) ? left : undefined);
    });
  }

  /** Whether her selection is in the text as it stands: a Draft that began with a request or an answer has the words of the version before it. */
  private async isTextOf(record: ArtifactRecord, selectedIn: string, now: { versionEventId: string; content: string }): Promise<boolean> {
    return selectedIn === now.versionEventId || (await this.deps.store.getRevision(record.id, String(selectedIn)))?.content === now.content;
  }

  /** The locks with those she took off or unlocked a part of: what was left of these stands in them again. */
  private async putBack(record: ArtifactRecord, content: string, before: LocksBefore): Promise<ArtifactResult<ArtifactLock[] | undefined>> {
    const locks = record.locks ?? [];
    const off = (await this.stoodBefore(record, content, before))?.filter(({ id }) => !locks.some((one) => one.id === id));
    const left = locks.filter(({ passage }) => off?.some((one) => one.passage.from <= passage.from && one.passage.to >= passage.to));
    const apart = locks.filter((lock) => !left.includes(lock));
    if (!off || off.some(({ passage }) => apart.some((lock) => meets(passage, lock.passage)))) return invalid("The text under this lock has changed since, so it was not locked again.");
    // A request about a piece stays with the piece; one about all of a part would be lost.
    const [asking] = askedStill(left.filter(({ asked }) => asked), record);
    if (asking) return fail({ code: "text_locked", message: `@${asking.by} asks to change a part of this text. Answer that first, then lock the rest.` });
    return ok(off.length ? [...apart, ...off.map((lock) => standingAgain(lock, left))] : undefined);
  }

  /** Where locks of an earlier version stand now; undefined when the text of one is not there any more. */
  private async stoodBefore(record: ArtifactRecord, content: string, { version, versionEventId, locks }: LocksBefore): Promise<ArtifactLock[] | undefined> {
    if (!isVersionNumber(version) || !Array.isArray(locks) || !locks.every(isArtifactLock)) return undefined;
    const then = await (versionEventId ? this.deps.store.getRevision(record.id, String(versionEventId)) : this.deps.store.getVersion(record.id, version));
    const found = then && locksIn(then.content, locks, content);
    return found?.touched.length === 0 ? found.kept : undefined;
  }

  /** A member asks the User to let locked text change (lockedRequests.ts). */
  ask(actorRaw: string, request: AskLockedChangeRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.change(actorRaw, false, request, "asking to change its text", async (record, content, _versionEventId, actor) =>
      locksAsked(record, content, request, { by: actor, at: this.artifacts.artifactMutations.now() }));
  }

  /** Takes the version the User agreed to as the current one again, whatever
   *  the database holds now: that is what is being undone. */
  async restore(actorRaw: string, request: HubArtifactRestore): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.artifacts.artifactMutations.withMutation(request.conversationId, async () => {
      const resolved = await this.resolved(actorRaw, request, true);
      if (!resolved.ok) return resolved;
      if (!isVersionNumber(request.version) || !isArtifactRevision(request.revision) || validateContent(request.revision.content) ||
          !Array.isArray(request.locks) || !request.locks.every(isArtifactLock)) return invalid("The version to put back is not valid.");
      const { record } = resolved.value;
      const { asked: _setAside, takenDown: _takenDown, signRequest: _asked, change: _change, published: _published, ...stands } = standOf(record);
      await this.artifacts.artifactMutations.commit({ conversationId: request.conversationId, artifactId: record.id }, "1", (sql) =>
        this.deps.store.restoreVersion({
          ...request, artifactId: record.id, decisions: askedDecisions(request.revision.content, request.locks, record.decisions),
          paper: { ...stands, head: request.draft ? "draft" : "published", edit: randomUUID() }
        }, this.artifacts.artifactMutations.now(), sql));
      this.artifacts.artifactMutations.notifyChanged(request.conversationId);
      return this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: record.id });
    });
  }

  /** Where the locked text stands in a new version, or why that version is
   *  not accepted. A change the User allowed is let through once. `isConfirmed`:
   *  she changes it herself and her computer made sure that it is she; what was
   *  asked about the words she changed is asked no more (`unasked`). */
  carried(record: ArtifactRecord, actor: string, before: string, after: string, isConfirmed: boolean): ArtifactResult<{ locks: ArtifactLock[]; unasked?: LockedChangeAsked[] }> {
    const allowed = allowedWordings(record.locks, record.decisions);
    const { kept, changed } = locksIn(before, record.locks ?? [], after, allowed);
    const touched = (record.locks ?? []).filter(({ id }) => !kept.some((lock) => lock.id === id));
    if (touched.length === 0) return ok({ locks: kept.map((lock) => (changed.includes(lock.id) ? changedLock(lock, record) : lock)) });
    if (isConfirmed && actor === ARTIFACT_USER_MEMBER) {
      const locks = locksReworded(before, record.locks ?? [], after);
      return ok({ locks, ...unaskedBy(record, locks) });
    }
    const [old, next] = [documentWords(before), documentWords(after)];
    const words = touched.flatMap(({ passage }) => touchedWords(old, passage, next));
    const what = `Nothing was saved: this version of "${record.name}" changes locked words:\n${words.map((change) => `- ${change}`).join("\n")}\n`;
    return fail({
      code: "text_locked",
      message: actor === ARTIFACT_USER_MEMBER
        ? `${what}Put them back as they were, or remove the lock first.`
        : `${what}Only User lets locked words change. Put exactly these words back as they were and revise again: the rest of your change is then published. If they really have to change, ask her for these words alone with ${APP_ARTIFACT_REQUEST_CHANGE_TOOL} (oldText: the locked words as they are written; newText: what comes in their place).` +
          (allowed.size > 0 ? " Of the locked text she let change, a version may hold exactly the wording she allowed." : "")
    });
  }

  private async resolved(actorRaw: string, request: ArtifactReferenceRequest, usersOnly: boolean): Promise<ArtifactResult<{ record: ArtifactRecord; actor: string }>> {
    const context = await this.artifacts.artifactLookups.requireMember(actorRaw, request.conversationId);
    if (!context.ok) return context;
    const { actor } = context.value;
    if (usersOnly && actor !== ARTIFACT_USER_MEMBER) return fail({ code: "access_denied", message: "Only the User locks and unlocks text." });
    const resolved = await this.artifacts.artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
    if (!resolved.ok) return resolved;
    const refusal = usersOnly ? undefined : requireContributor(resolved.value, actor, "revise");
    return refusal ? fail(refusal) : ok({ record: resolved.value, actor });
  }

  /** `next` gives the document's locks after the change; nothing when it already is so. */
  private async change(
    actorRaw: string,
    usersOnly: boolean,
    request: LockArtifactTextRequest | UnlockArtifactTextRequest | AskLockedChangeRequest,
    action: string,
    next: (record: ArtifactRecord, content: string, versionEventId: string, actor: string) => Promise<ArtifactResult<ArtifactLock[] | undefined>>
  ): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.artifacts.artifactMutations.withMutation(request.conversationId, async () => {
      const resolved = await this.resolved(actorRaw, request, usersOnly);
      if (!resolved.ok) return resolved;
      const { record, actor } = resolved.value;
      if (record.lifecycle !== "published") return invalid("Publish the paper before locking its text.");
      const archived = archivedMutationError(record, action);
      if (archived) return fail(archived);
      const held = await this.artifacts.paperGate.refusal(record, actor);
      if (held) return fail(held);
      const at = await this.artifacts.artifactLookups.paperNow(record);
      if (!at) return invalid("The current version of the paper could not be read.");
      const { head } = at;
      const now = { ...record, ...(record.locks ? { locks: locksInPlace(documentText(head.content), record.locks) } : {}) };
      const locks = await next(now, head.content, head.versionEventId, actor);
      if (!locks.ok) return locks;
      if (locks.value) {
        const { value } = locks;
        const open = askedLocks(value).find((lock) => isUnsettled(lock, record.decisions));
        // A request stands in a Draft: the version in force goes on without it, signed as it was.
        const stands = open ? inDraft(at, open.asked.by, this.artifacts.artifactMutations.now()) : at;
        await this.artifacts.artifactMutations.store(withoutIdleDraft(withLocks(stands, value, askedDecisions(head.content, value, record.decisions))), usersOnly ? unaskedBy(record, value) : {});
      }
      const read = await this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: record.id });
      if (!usersOnly || !read.ok || read.value.lifecycle !== "published") return read;
      const gone = (record.locks ?? []).filter(({ id }) => locks.value?.every((lock) => lock.id !== id));
      return ok({ ...read.value, replaced: { version: head.version, versionEventId: head.versionEventId, locks: gone.map((lock) => lockToPutBack(lock, record.decisions)) } });
    });
  }
}

/** A selection in a version that is no longer the current one. */
export const selectAgain = (record: Pick<ArtifactRecord, "name" | "headVersion">, action: "lock" | "unlock"): ArtifactResult<never> =>
  fail({ code: "stale_version", message: `"${record.name}" has a newer version now. Select the text again to ${action} it.`, currentVersion: record.headVersion });

/** The changes of these locks' words that wait: for the User's answer or, once she allowed it, for the version that makes it. */
const askedStill = (locks: readonly ArtifactLock[] | undefined, { decisions }: ArtifactRecord): LockedChangeAsked[] => askedLocks(locks).filter((lock) => {
  const answer = lockedChangeAnswer(lock, decisions);
  return !answer || answer.unsent || answer.option === ALLOW_LOCKED_CHANGE;
}).map(({ asked }) => asked);

/** The requests that waited and that the User's own change of the locks or their text leaves no place for. */
function unaskedBy(record: ArtifactRecord, locks: readonly ArtifactLock[]): { unasked?: LockedChangeAsked[] } {
  const waiting = new Set(askedLocks(locks).map(({ asked }) => asked.id));
  const unasked = askedStill(record.locks, record).filter(({ id }) => !waiting.has(id));
  return unasked.length ? { unasked } : {};
}

/** A lock on the text the User allowed it to become: nothing is asked any more.
 *  What her phone confirmed stays with it, for her computer to check. */
function changedLock({ asked, allowed: _before, ...lock }: ArtifactLock, record: ArtifactRecord): ArtifactLock {
  const confirmation = asked && lockedChangeAnswer({ ...lock, asked }, record.decisions)?.confirmation;
  return { ...lock, ...(confirmation ? { allowed: { id: asked.id, to: asked.to, confirmation } } : {}) };
}
