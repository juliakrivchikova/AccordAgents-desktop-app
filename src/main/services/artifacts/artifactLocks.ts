import { randomUUID } from "node:crypto";
import type {
  ArtifactLock, ArtifactReadResult, ArtifactReferenceRequest, ArtifactResult, AskLockedChangeRequest, LockArtifactTextRequest, LocksBefore, Passage, UnlockArtifactTextRequest
} from "../../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { APP_ARTIFACT_REQUEST_CHANGE_TOOL } from "../../../shared/appMcpToolContracts";
import { decisionCardsProblem, decisionCards } from "../../../shared/decisionCards";
import { type HubArtifactRestore, isArtifactLock, isArtifactRevision } from "../../../shared/hubOps";
import { ALLOW_LOCKED_CHANGE, allowedWordings, askedDecisions, askedWording, lockedChangeAnswer, lockToPutBack } from "../../../shared/lockedChange";
import { withLock, withoutLockOn } from "../../../shared/lockedPieces";
import { lockablePlace, locksIn, wordingChange } from "../../../shared/lockedText";
import type { ArtifactRecord } from "../artifactStore";
import { archivedMutationError, requireContributor } from "./artifactRules";
import { fail, invalid, ok } from "./results";
import { isVersionNumber, validateContent } from "./validation";
import type { ArtifactModules } from "./modules";
import type { ArtifactServiceDeps } from "./dependencies";

/** How much of a locked text a refusal quotes. */
const QUOTED = 600;
/** What a member may ask for: the User reads it on a card. */
const [WORDING_MAX, WHY_MAX] = [8_000, 1_000];

const quoted = (text: string): string => `"${text.length > QUOTED ? `${text.slice(0, QUOTED)}...` : text}"`;

const meets = (one: Pick<Passage, "from" | "to">, other: Pick<Passage, "from" | "to">): boolean => one.from < other.to && one.to > other.from;

/** The id her app gave it, by which the app knows it again; never that of a lock that stands. */
const newLockId = (given: unknown, locks: readonly ArtifactLock[]): string =>
  typeof given === "string" && /^[0-9a-f-]{36}$/.test(given) && !locks.some(({ id }) => id === given) ? given : randomUUID();

/** Text of the current version that only the User lets change. */
export class ArtifactLocks {
  constructor(
    private readonly artifacts: Pick<ArtifactModules, "artifactLookups" | "artifactMutations" | "artifactReads">,
    private readonly deps: Pick<ArtifactServiceDeps, "store">
  ) {}

  lock(actorRaw: string, request: LockArtifactTextRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.change(actorRaw, true, request, "locking its text", async (record, content, versionEventId) => {
      const locks = record.locks ?? [];
      if (request.back) return this.putBack(record, content, request.back);
      if (versionEventId !== request.versionEventId) return selectAgain(record, "lock");
      const place = Number.isFinite(request.from) && Number.isFinite(request.to) ? lockablePlace(content, request.from, request.to) : undefined;
      if (!place) return invalid("Select the text to lock.");
      if (locks.some(({ passage }) => passage.from <= place.from && passage.to >= place.to)) return ok(undefined);
      // What it meets becomes one lock with it: a question about the words of one of them would be lost.
      const asking = locks.find((lock) => lock.asked && !lockedChangeAnswer(lock, record.decisions) && meets(lock.passage, place));
      if (asking) return invalid(`@${asking.asked!.by} asks to change a part of this text. Answer that first, then lock the rest.`);
      return ok(withLock(content, locks, { id: newLockId(request.lockId, locks), setAt: this.artifacts.artifactMutations.now(), passage: place }, (lock) => isAskedStill(lock, record)));
    });
  }

  /** What was asked about the words of a lock that goes, or that loses a part, is asked no more: its member is told (ArtifactCommittedChange.unasked). */
  unlock(actorRaw: string, request: UnlockArtifactTextRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.change(actorRaw, true, request, "unlocking its text", async (record, content, versionEventId) => {
      const locks = record.locks ?? [];
      if ("lockId" in request) {
        if (!locks.some(({ id }) => id === request.lockId)) return ok(undefined);
        // Undone, a lock opens nothing that was locked before it.
        const back = request.back ? await this.stoodBefore(record, content, request.back) : [];
        if (!back) return invalid("The locks that stood there before could not be put back, so nothing was unlocked.");
        return ok([...locks.filter(({ id }) => id !== request.lockId), ...back]);
      }
      if (versionEventId !== request.versionEventId) return selectAgain(record, "unlock");
      if (!Number.isFinite(request.from) || !Number.isFinite(request.to)) return invalid("Select the text to unlock.");
      const left = withoutLockOn(content, locks, request.from, request.to, randomUUID);
      return ok(left.length !== locks.length || left.some((lock, index) => lock !== locks[index]) ? left : undefined);
    });
  }

  /** The locks with those she took off or unlocked a part of: what was left of these stands in them again. */
  private async putBack(record: ArtifactRecord, content: string, before: LocksBefore): Promise<ArtifactResult<ArtifactLock[] | undefined>> {
    const locks = record.locks ?? [];
    const off = (await this.stoodBefore(record, content, before))?.filter(({ id }) => !locks.some((one) => one.id === id));
    const left = locks.filter(({ passage }) => off?.some((one) => one.passage.from <= passage.from && one.passage.to >= passage.to));
    const apart = locks.filter((lock) => !left.includes(lock));
    if (!off || off.some(({ passage }) => apart.some((lock) => meets(passage, lock.passage)))) return invalid("The text under this lock has changed since, so it was not locked again.");
    const asking = left.find((lock) => isAskedStill(lock, record));
    if (asking) return fail({ code: "text_locked", message: `@${asking.asked!.by} asks to change a part of this text. Answer that first, then lock the rest.` });
    // Its member was told that the request went with the lock (paperNotices.ts): it stands again as one of its own, which can go again.
    const back = off.map((lock) => (lock.asked ? { ...lock, asked: { ...lock.asked, id: randomUUID() } } : lock));
    return ok(back.length ? [...apart, ...back] : undefined);
  }

  /** Where locks of an earlier version stand now; undefined when the text of one is not there any more. */
  private async stoodBefore(record: ArtifactRecord, content: string, { version, locks }: LocksBefore): Promise<ArtifactLock[] | undefined> {
    const isValid = isVersionNumber(version) && Array.isArray(locks) && locks.every(isArtifactLock);
    const then = isValid ? await this.deps.store.getVersion(record.id, version) : undefined;
    const found = then && locksIn(then.content, locks, content);
    return found?.touched.length === 0 ? found.kept : undefined;
  }

  /** A member asks the User to let one locked text change; asked again, the new wording stands instead of the old one. */
  ask(actorRaw: string, request: AskLockedChangeRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.change(actorRaw, false, request, "asking to change its text", async (record, content, _versionEventId, actor) => {
      const locks = record.locks ?? [];
      const lock = locks.find(({ id }) => id === request.lockId);
      if (!lock) {
        return invalid(locks.length === 0 ? `"${record.name}" has no locked text now: change it with a new version.`
          : `"${record.name}" has no locked text with the id "${String(request.lockId)}". Read it again: lockedText names each with its id.`);
      }
      const withAsked = (asked: ArtifactLock["asked"]): ArtifactLock[] => locks.map((one) => {
        if (one !== lock) return one;
        const { asked: _before, ...rest } = one;
        return { ...rest, ...(asked ? { asked } : {}) };
      });
      if (request.withdraw === true) {
        if (lockedChangeAnswer(lock, record.decisions)) return fail({ code: "decision_made", message: "The User has answered this request: her decision stays." });
        return ok(lock.asked ? withAsked(undefined) : undefined);
      }
      const [to, why] = [request.to, request.why].map((text) => (typeof text === "string" ? text.trim() : ""));
      if (!to) return invalid("Pass newText: the whole locked text as it would read after the change. To ask no more, pass withdraw: true.");
      if (to.length > WORDING_MAX || why!.length > WHY_MAX) return invalid(`Keep newText within ${WORDING_MAX} characters and reason within ${WHY_MAX}.`);
      if (decisionCardsProblem(to) || decisionCards(to).length > 0) return invalid("A question to the User cannot stand in locked text: leave it out of newText.");
      const wording = askedWording(content, lock, to);
      if (!wordingChange(content, lock.passage, wording).some(({ kind }) => kind)) return invalid("newText reads the same as the locked text: there is nothing to ask for.");
      return ok(withAsked({ id: randomUUID(), to: wording, ...(why ? { why } : {}), by: actor, at: this.artifacts.artifactMutations.now() }));
    });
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
      await this.artifacts.artifactMutations.commit({ conversationId: request.conversationId, artifactId: record.id }, "1", (sql) =>
        this.deps.store.restoreVersion({ ...request, artifactId: record.id, decisions: askedDecisions(request.revision.content, request.locks, record.decisions) },
          this.artifacts.artifactMutations.now(), sql));
      this.artifacts.artifactMutations.notifyChanged(request.conversationId);
      return this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: record.id });
    });
  }

  /** Where the locked text stands in a new version, or why that version is
   *  not accepted. A change the User allowed is let through once. */
  carried(record: ArtifactRecord, actor: string, before: string, after: string): ArtifactResult<ArtifactLock[]> {
    const { kept, changed, touched } = locksIn(before, record.locks ?? [], after, allowedWordings(record.locks, record.decisions));
    if (touched.length === 0) return ok(kept.map((lock) => (changed.includes(lock.id) ? changedLock(lock, record) : lock)));
    const texts = touched.map((text) => `- ${quoted(text)}`).join("\n");
    const what = `Nothing was saved: this version of "${record.name}" changes, moves out or removes locked text:\n${texts}\n`;
    return fail({
      code: "text_locked",
      message: actor === ARTIFACT_USER_MEMBER
        ? `${what}Put it back as it was, or remove its lock first.`
        : `${what}Only the User can let locked text change. Put it back exactly as it was and revise again; everything outside it may change. If the locked text really has to change, ask her with ${APP_ARTIFACT_REQUEST_CHANGE_TOOL}. ` +
          "Once she allows a change, the new version holds exactly the wording she allowed in that place."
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
      const head = await this.deps.store.getVersion(record.id, record.headVersion);
      if (!head?.versionEventId) return invalid("The current version of the paper could not be read.");
      const locks = await next(record, head.content, head.versionEventId, actor);
      if (!locks.ok) return locks;
      if (locks.value) {
        const { value } = locks;
        const unasked = (record.locks ?? []).filter((lock) => isAskedStill(lock, record) && !value.some(({ id }) => id === lock.id)).map(({ asked }) => asked!);
        await this.artifacts.artifactMutations.commit({ conversationId: request.conversationId, artifactId: record.id, ...(unasked.length ? { unasked } : {}) }, "1",
          (sql) => this.deps.store.updateLocks(record.id, value, askedDecisions(head.content, value, record.decisions), sql));
        this.artifacts.artifactMutations.notifyChanged(request.conversationId);
      }
      const read = await this.artifacts.artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: record.id });
      if (!usersOnly || !read.ok || read.value.lifecycle !== "published") return read;
      const gone = (record.locks ?? []).filter(({ id }) => locks.value?.every((lock) => lock.id !== id));
      return ok({ ...read.value, replaced: { version: head.version, locks: gone.map((lock) => lockToPutBack(lock, record.decisions)) } });
    });
  }
}

/** A selection in a version that is no longer the current one. */
export const selectAgain = (record: Pick<ArtifactRecord, "name" | "headVersion">, action: "lock" | "unlock"): ArtifactResult<never> =>
  fail({ code: "stale_version", message: `"${record.name}" has a newer version now. Select the text again to ${action} it.`, currentVersion: record.headVersion });

/** A change of the lock's words waits: for the User's answer or, once she allowed it, for the version that makes it. */
function isAskedStill(lock: ArtifactLock, { decisions }: ArtifactRecord): boolean {
  const answer = lockedChangeAnswer(lock, decisions);
  return lock.asked !== undefined && (!answer || answer.option === ALLOW_LOCKED_CHANGE);
}

/** A lock on the text the User allowed it to become: nothing is asked any more.
 *  What her phone confirmed stays with it, for her computer to check. */
function changedLock({ asked, allowed: _before, ...lock }: ArtifactLock, record: ArtifactRecord): ArtifactLock {
  const confirmation = asked && lockedChangeAnswer({ ...lock, asked }, record.decisions)?.confirmation;
  return { ...lock, ...(confirmation ? { allowed: { id: asked.id, to: asked.to, confirmation } } : {}) };
}
