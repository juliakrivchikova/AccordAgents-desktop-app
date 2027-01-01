import { randomUUID } from "node:crypto";
import { documentText, locatePassage } from "../../shared/documentText";
import { lockedChangeAnswer } from "../../shared/lockedChange";
import type { ArtifactDecision, ArtifactLock, ArtifactReadResult, ArtifactResult, LockArtifactTextRequest, LocksBefore, UnlockArtifactTextRequest } from "../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../shared/types";
import type { ArtifactOperations } from "./artifactClient";

/** For this long ⌘Z takes off a lock the User has just set without asking for
 *  her finger; after it, and for any other lock, it asks (the User, 2027-01-01). */
const JUST_SET_MS = 60_000;

type Answer = Promise<ArtifactResult<ArtifactReadResult>>;
type LockNamed = Omit<UnlockArtifactTextRequest, "back">;

/** A lock she set since this app started. */
interface SetLock {
  artifactId: string;
  setAt: number;
  /** It was let through once, or asked to be. */
  isUsed?: boolean;
  /** The locks it became one with. */
  joined?: LocksBefore;
}

/** What she answered to a change of its text went with the lock: it stands
 *  again with nothing allowed in it, and its member has to ask anew. */
const withoutAnswered = (lock: ArtifactLock, decisions: readonly ArtifactDecision[] | undefined): ArtifactLock => {
  if (!lockedChangeAnswer(lock, decisions)) return lock;
  const { asked: _answered, ...rest } = lock;
  return rest;
};

export interface UserLocksDeps {
  artifacts(): Pick<ArtifactOperations, "read" | "lock" | "unlock">;
  /** Whether it is the User at the computer; `refused`: why the system could not ask. */
  confirm(paperName: string): Promise<{ confirmed: boolean; refused?: string }>;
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
  /** Locks she pressed to take them off, as they stood. */
  private readonly takenOff = new Map<string, { artifactId: string; before: LocksBefore }>();
  private turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: UserLocksDeps) {}

  lock(request: LockArtifactTextRequest): Answer {
    return this.inTurn(() => this.setOne(request));
  }

  /** The lock on the text pressed: always her finger. */
  unlock(named: LockNamed): Answer {
    return this.inTurn(() => this.takeOff(named));
  }

  /** ⌘Z on a lock: one she took off stands again, one she set is taken off, and the locks it had joined stand again. */
  undo({ conversationId, artifactId, lockId }: LockNamed): Answer {
    return this.inTurn(() => {
      const takenOff = this.takenOff.get(lockId);
      return takenOff && takenOff.artifactId === artifactId
        ? this.putBack({ conversationId, artifactId, lockId }, takenOff.before)
        : this.takeBack({ conversationId, artifactId, lockId });
    });
  }

  /** One after another: each is told from the locks that the one before it left. */
  private inTurn(act: () => Answer): Answer {
    const done = this.turn.then(act);
    this.turn = done.catch(() => undefined);
    return done;
  }

  private async takeOff({ conversationId, artifactId, lockId }: LockNamed): Answer {
    const read = await this.read({ conversationId, artifactId });
    if (!read.ok) return read;
    const refused = await this.refusal(read.value);
    if (refused) return refused;
    const answer = await this.deps.artifacts().unlock(ARTIFACT_USER_MEMBER, { conversationId, artifactId, lockId });
    const lock = read.value.lifecycle === "published" ? read.value.locks?.find(({ id }) => id === lockId) : undefined;
    if (answer.ok && lock && read.value.lifecycle === "published") {
      const { summary, version, decisions } = read.value;
      this.takenOff.set(lockId, { artifactId: summary.id, before: { version: version.version, locks: [withoutAnswered(lock, decisions)] } });
    }
    return answer;
  }

  private read({ conversationId, artifactId, name }: Pick<LockArtifactTextRequest, "conversationId" | "artifactId" | "name">): Answer {
    return this.deps.artifacts().read(ARTIFACT_USER_MEMBER, { conversationId, artifactId, name });
  }

  private async refusal({ summary: { name } }: ArtifactReadResult): Promise<Awaited<Answer> | undefined> {
    const { confirmed, refused } = await this.deps.confirm(name);
    return confirmed ? undefined : { ok: false, error: { code: "not_confirmed", message: refused ?? "" } };
  }

  private async setOne({ conversationId, artifactId, name, versionEventId, from, to }: LockArtifactTextRequest): Answer {
    const setAt = (this.deps.now ?? Date.now)();
    const lockId = randomUUID();
    const before = await this.read({ conversationId, artifactId, name });
    const answer = await this.deps.artifacts().lock(ARTIFACT_USER_MEMBER, { conversationId, artifactId, name, versionEventId, from, to, lockId });
    if (before.ok && before.value.lifecycle === "published" && answer.ok && answer.value.lifecycle === "published") {
      const { locks: are = [], summary } = answer.value;
      const { locks: were = [], decisions, version } = before.value;
      const joined = were.filter(({ id }) => !are.some((one) => one.id === id)).map((lock) => withoutAnswered(lock, decisions));
      // A server of an older program names it itself: such a lock asks for her finger.
      if (are.some(({ id }) => id === lockId)) {
        this.set.set(lockId, { artifactId: summary.id, setAt, ...(joined.length ? { joined: { version: version.version, locks: joined } } : {}) });
      }
    }
    return answer;
  }

  private async takeBack({ conversationId, artifactId, lockId }: LockNamed): Answer {
    const named = this.set.get(lockId);
    const set = named?.artifactId === artifactId ? named : undefined;
    const age = set && !set.isUsed ? (this.deps.now ?? Date.now)() - set.setAt : Infinity;
    if (set) set.isUsed = true;
    if (age < 0 || age > JUST_SET_MS) {
      const read = await this.read({ conversationId, artifactId });
      const refused = read.ok ? await this.refusal(read.value) : read;
      if (refused) return refused;
    }
    const answer = await this.deps.artifacts().unlock(ARTIFACT_USER_MEMBER, { conversationId, artifactId, lockId, ...(set?.joined ? { back: set.joined } : {}) });
    if (answer.ok) this.set.delete(lockId);
    return answer;
  }

  private async putBack({ conversationId, artifactId, lockId }: LockNamed, before: LocksBefore): Answer {
    const read = await this.read({ conversationId, artifactId });
    if (!read.ok || read.value.lifecycle !== "published") return read;
    const { content, versionEventId } = read.value.version;
    // Its place now is for a server of an older program, which sets it as a new one.
    const { from, to, found } = locatePassage(documentText(content).text, before.locks[0]!.passage);
    if (!found) return { ok: false, error: { code: "invalid_request", message: "The text under this lock has changed since, so it was not locked again." } };
    const answer = await this.deps.artifacts().lock(ARTIFACT_USER_MEMBER, { conversationId, artifactId, versionEventId, from, to, back: before });
    if (answer.ok) this.takenOff.delete(lockId);
    return answer;
  }
}
