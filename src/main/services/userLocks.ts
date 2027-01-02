import { randomUUID } from "node:crypto";
import { documentText, locatePassage } from "../../shared/documentText";
import { lockToPutBack } from "../../shared/lockedChange";
import type { ArtifactReadResult, ArtifactResult, LockArtifactTextRequest, LocksBefore, PublishedArtifactReadResult, UndoArtifactLockRequest, UnlockArtifactTextRequest } from "../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../shared/types";
import type { ArtifactOperations } from "./artifactClient";
import { selectAgain } from "./artifacts/artifactLocks";

/** For this long ⌘Z takes off a lock the User has just set without asking for
 *  her finger; after it, and for any other lock, it asks (the User, 2027-01-01). */
const JUST_SET_MS = 60_000;

type Answer = Promise<ArtifactResult<ArtifactReadResult>>;
type PaperAt = Pick<UndoArtifactLockRequest, "conversationId" | "artifactId">;

/** A lock she set since this app started. */
interface SetLock {
  artifactId: string;
  setAt: number;
  /** Taken off only with her finger: it was let through once or asked to be, or the server did not tell what it joined. */
  asksFinger: boolean;
  /** The locks it became one with. */
  joined: LocksBefore;
}

/** The locks that went by a change, as the server tells. One of an older
 *  program does not: then as this computer's copy shows, which may be behind. */
const goneBy = (after: PublishedArtifactReadResult, { version: { version, versionEventId }, locks = [], decisions }: PublishedArtifactReadResult): LocksBefore =>
  after.replaced ?? { version, versionEventId, locks: locks.filter(({ id }) => !after.locks?.some((lock) => lock.id === id)).map((lock) => lockToPutBack(lock, decisions)) };

export interface UserLocksDeps {
  artifacts(): Pick<ArtifactOperations, "read" | "lock" | "unlock">;
  /** Whether it is the User at the computer, who takes a lock off or, `isPart`, unlocks text; `refused`: why the system could not ask. */
  confirm(paperName: string, isPart: boolean): Promise<{ confirmed: boolean; refused?: string }>;
  now?(): number;
}

/**
 * The locks as the User sets and takes them off in the app's window. Which
 * ones she has just set is known here alone, in memory: the window only names
 * a lock, and neither a file, nor the server, nor a tool of a member can say
 * that one is fresh.
 */
export class UserLocks {
  private readonly set = new Map<string, SetLock>();
  /** Locks she took off or unlocked a part of, as they stood: those of one press are together, by the id of each. */
  private readonly takenOff = new Map<string, { artifactId: string; before: LocksBefore }>();
  private turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: UserLocksDeps) {}

  lock(request: LockArtifactTextRequest): Answer {
    return this.inTurn(() => this.setOne(request));
  }

  /** The lock on the text pressed, or a piece of locked text: always her finger. */
  unlock(request: UnlockArtifactTextRequest): Answer {
    return this.inTurn(() => this.takeOff(request));
  }

  /** ⌘Z on a lock: one she took off or unlocked a part of stands again whole, one she set is taken off, and the locks it had joined stand again. */
  undo({ conversationId, artifactId, lockId }: UndoArtifactLockRequest): Answer {
    return this.inTurn(() => {
      const takenOff = this.takenOff.get(lockId);
      return takenOff && takenOff.artifactId === artifactId
        ? this.putBack({ conversationId, artifactId }, takenOff.before)
        : this.takeBack({ conversationId, artifactId, lockId });
    });
  }

  /** One after another: each is told from the locks that the one before it left. */
  private inTurn(act: () => Answer): Answer {
    const done = this.turn.then(act);
    this.turn = done.catch(() => undefined);
    return done;
  }

  private async takeOff(request: UnlockArtifactTextRequest): Answer {
    const at = { conversationId: request.conversationId, artifactId: request.artifactId };
    const what = "lockId" in request ? { lockId: request.lockId } : { versionEventId: request.versionEventId, from: request.from, to: request.to };
    const read = await this.read(at);
    if (!read.ok) return read;
    const isPart = "from" in what;
    if (isPart && read.value.lifecycle === "published" && read.value.version.versionEventId !== what.versionEventId) {
      // The words may be the same still: a Draft can begin with a request or an answer alone.
      const selected = await this.deps.artifacts().read(ARTIFACT_USER_MEMBER, { ...at, versionEventId: what.versionEventId });
      if (!selected.ok || selected.value.lifecycle !== "published" || selected.value.version.content !== read.value.version.content) return selectAgain(read.value.summary, "unlock");
    }
    const refused = await this.refusal(read.value, isPart);
    if (refused) return refused;
    const answer = await this.deps.artifacts().unlock(ARTIFACT_USER_MEMBER, { ...at, ...what });
    if (!answer.ok || answer.value.lifecycle !== "published" || read.value.lifecycle !== "published") return answer;
    const replaced = goneBy(answer.value, read.value);
    for (const { id } of replaced.locks) this.takenOff.set(id, { artifactId: answer.value.summary.id, before: replaced });
    // The window names what it undoes by these.
    return { ok: true, value: { ...answer.value, replaced } };
  }

  private read({ conversationId, artifactId, name }: Pick<LockArtifactTextRequest, "conversationId" | "artifactId" | "name">): Answer {
    return this.deps.artifacts().read(ARTIFACT_USER_MEMBER, { conversationId, artifactId, name });
  }

  private async refusal({ summary: { name } }: ArtifactReadResult, isPart: boolean): Promise<Awaited<Answer> | undefined> {
    const { confirmed, refused } = await this.deps.confirm(name, isPart);
    return confirmed ? undefined : { ok: false, error: { code: "not_confirmed", message: refused ?? "" } };
  }

  private async setOne({ conversationId, artifactId, name, versionEventId, from, to }: LockArtifactTextRequest): Answer {
    const setAt = (this.deps.now ?? Date.now)();
    const lockId = randomUUID();
    const before = await this.read({ conversationId, artifactId, name });
    const answer = await this.deps.artifacts().lock(ARTIFACT_USER_MEMBER, { conversationId, artifactId, name, versionEventId, from, to, lockId });
    if (before.ok && before.value.lifecycle === "published" && answer.ok && answer.value.lifecycle === "published") {
      // The new one stands last. A server of an older program gives it an id of its own.
      const id = answer.value.locks?.at(-1)?.id;
      if (id && !before.value.locks?.some((lock) => lock.id === id)) {
        this.set.set(id, { artifactId: answer.value.summary.id, setAt, asksFinger: id !== lockId || !answer.value.replaced, joined: goneBy(answer.value, before.value) });
      }
    }
    return answer;
  }

  private async takeBack({ conversationId, artifactId, lockId }: UndoArtifactLockRequest): Answer {
    const named = this.set.get(lockId);
    const set = named?.artifactId === artifactId ? named : undefined;
    const age = set && !set.asksFinger ? (this.deps.now ?? Date.now)() - set.setAt : Infinity;
    if (set) set.asksFinger = true;
    if (age < 0 || age > JUST_SET_MS) {
      const read = await this.read({ conversationId, artifactId });
      const refused = read.ok ? await this.refusal(read.value, false) : read;
      if (refused) return refused;
    }
    const answer = await this.deps.artifacts().unlock(ARTIFACT_USER_MEMBER, { conversationId, artifactId, lockId, ...(set?.joined.locks.length ? { back: set.joined } : {}) });
    if (!answer.ok) return answer;
    this.set.delete(lockId);
    return set ? this.standing({ conversationId, artifactId }, set.joined, answer) : answer;
  }

  private async putBack(at: PaperAt, before: LocksBefore): Answer {
    const answer = await this.standing(at, before, await this.read(at));
    if (answer.ok) for (const { id } of before.locks) this.takenOff.delete(id);
    return answer;
  }

  /** The paper, `now` as it was read last, once these locks stand in it again. */
  private async standing(at: PaperAt, before: LocksBefore, now: Awaited<Answer>): Answer {
    let answer = now;
    for (const { id, passage } of before.locks) {
      if (!answer.ok || answer.value.lifecycle !== "published") return answer;
      const { locks, version: { content, versionEventId } } = answer.value;
      if (locks?.some((one) => one.id === id)) continue;
      // They all stand again at once. Its place now is for a server of an older program, which sets each of them as a new one.
      const { from, to, found } = locatePassage(documentText(content).text, passage);
      if (!found) return { ok: false, error: { code: "invalid_request", message: "The text under this lock has changed since, so it was not locked again." } };
      answer = await this.deps.artifacts().lock(ARTIFACT_USER_MEMBER, { ...at, versionEventId, from, to, back: before });
    }
    return answer;
  }
}
