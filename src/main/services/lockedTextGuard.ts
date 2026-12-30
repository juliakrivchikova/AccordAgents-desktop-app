import { documentWords } from "../../shared/documentWords";
import type { HubArtifactHead, HubArtifactImportRows, HubArtifactRestore, HubOp } from "../../shared/hubOps";
import { lockedTextChange, lockedTextKept } from "../../shared/lockedText";
import type { ArtifactLock, ArtifactResult, RestoredLockedText, UndoneChange } from "../../shared/types";
import type { ArtifactServerLink } from "./artifactClient";
import { artifactContentHash } from "./artifactRevisions";
import type { ArtifactStore } from "./artifactStore";
import { newOpId } from "./chatServerOps";

/** Where the guard keeps the agreed text: sealed, out of reach of what writes to the databases. */
export interface AgreedTextFile {
  load(): Promise<string | undefined>;
  save(text: string): Promise<void>;
}

export interface LockedTextGuardDeps {
  file: AgreedTextFile;
  store: Pick<ArtifactStore, "heldHeads" | "restoreVersion" | "exportConversation">;
  link(): ArtifactServerLink | undefined;
  hasChat(conversationId: string): Promise<boolean>;
  /** Replaces this computer's copy of a document with the server's. */
  refresh(conversationId: string, artifactId: string): Promise<void>;
  /** Asks the server to take the agreed version as the current one again. */
  restore(request: HubArtifactRestore): Promise<ArtifactResult<unknown>>;
  changed(conversationId: string): void;
  log(event: string, payload: Record<string, unknown>): void;
}

const IMPORT_WAIT_MS = 45_000;
/** One request to the server; a longer history goes back as its agreed version alone. */
const IMPORT_MAX_BYTES = 3_000_000;

const locksOf = (head: HubArtifactHead | undefined): readonly ArtifactLock[] => head?.record.locks ?? [];

const restoreOf = (agreed: HubArtifactHead): HubArtifactRestore => ({
  conversationId: agreed.record.conversationId, artifactId: agreed.record.id, version: agreed.record.headVersion, revision: agreed.revision, locks: [...locksOf(agreed)]
});

/** A body written over in place no longer is what its hash says. */
const isWhole = ({ revision }: HubArtifactHead): boolean => artifactContentHash(revision.content) === revision.contentHash;

const isSame = (agreed: HubArtifactHead, now: HubArtifactHead): boolean =>
  agreed.revision.versionEventId === now.revision.versionEventId && agreed.revision.contentHash === now.revision.contentHash &&
  agreed.record.headVersion === now.record.headVersion && JSON.stringify(locksOf(agreed)) === JSON.stringify(locksOf(now));

/** The agreed locks whose text `now` does not hold under a lock. */
function lostLocks(agreed: HubArtifactHead, now: HubArtifactHead): ArtifactLock[] {
  const [before, after] = [documentWords(agreed.revision.content), documentWords(now.revision.content)];
  const held = locksOf(now).map(({ passage }) => passage);
  return locksOf(agreed).filter(({ passage }) => !lockedTextKept(before, passage, after, held));
}

const isKept = (agreed: HubArtifactHead, now: HubArtifactHead | undefined): now is HubArtifactHead =>
  now !== undefined && isWhole(now) && (isSame(agreed, now) || lostLocks(agreed, now).length === 0);

/**
 * Watches the text the User locked, on her computer. The rules refuse a
 * version that touches it, but a program with a terminal can still write to
 * the databases around them: to this computer's copy, and to the server's own
 * when it runs here too. So the agreed version of every document with a lock
 * is kept in a sealed file. When a copy no longer holds a locked text or its
 * lock, and the User did not take the lock off here, the agreed version is put
 * back and she is shown what was undone. What wrote it is not known.
 */
export class LockedTextGuard {
  private readonly agreed = new Map<string, HubArtifactHead>();
  private readonly undoneIn = new Map<string, RestoredLockedText>();
  private loading?: Promise<void>;
  /** Locks the User is taking off: still in a copy, they are not new ones. */
  private readonly released = new Set<string>();
  /** Documents put back here by the guard: their copy is read again from the server. */
  private readonly unread = new Set<string>();
  private work: Promise<unknown> = Promise.resolve();
  private asking?: Promise<void>;
  private askAgain = false;

  constructor(private readonly deps: LockedTextGuardDeps) {}

  /** What was undone in a document, until the User says OK. */
  undone(artifactId: string): RestoredLockedText | undefined {
    return this.undoneIn.get(artifactId);
  }

  seen(conversationId: string, artifactId: string): Promise<void> {
    return this.serially(async () => {
      if (!this.undoneIn.delete(artifactId)) return;
      await this.save();
      this.deps.changed(conversationId);
    });
  }

  /** The User takes a lock off (before it is written), or that was refused. */
  release(lockId: string, artifactId: string): Promise<void> {
    this.released.add(lockId);
    return this.serially(async () => {
      const agreed = this.agreed.get(artifactId);
      if (!agreed) return;
      this.keep(agreed);
      await this.save();
    });
  }

  hold(lockId: string, conversationId: string): Promise<void> {
    this.released.delete(lockId);
    return this.settle(conversationId);
  }

  /** A chat deleted here takes its documents with it. */
  forget(conversationId: string): Promise<void> {
    return this.serially(async () => {
      const gone = [...this.agreed.values()].filter(({ record }) => record.conversationId === conversationId);
      for (const { record } of gone) this.drop(record.id);
      if (gone.length) await this.save();
    });
  }

  /** Checks this computer's copy (of one chat, or of all) and puts back what it
   *  no longer holds. A version that keeps every lock is the agreed one from now on. */
  settle(conversationId?: string): Promise<void> {
    return this.serially(async () => {
      const known = [...this.agreed.values()].flatMap(({ record }) => (!conversationId || record.conversationId === conversationId ? [record.id] : []));
      const held = new Map((await this.deps.store.heldHeads(known, conversationId)).map((head) => [head.record.id, head]));
      let changed = false;
      for (const artifactId of new Set([...known, ...held.keys()])) {
        if (await this.settleOne(this.agreed.get(artifactId), held.get(artifactId))) changed = true;
      }
      if (changed) await this.save();
    });
  }

  private async settleOne(agreed: HubArtifactHead | undefined, now: HubArtifactHead | undefined): Promise<boolean> {
    if (!agreed) return Boolean(now && isWhole(now) && this.keep(now));
    if (isKept(agreed, now)) return !isSame(agreed, now) && this.keep(now);
    const { conversationId, id } = agreed.record;
    if (!now && !await this.deps.hasChat(conversationId)) return this.drop(id);
    // Nothing to write into: it comes back from the server.
    if (!now && this.unread.has(id)) return false;
    this.note(agreed, now, "copy");
    this.unread.add(id);
    await this.deps.store.restoreVersion(restoreOf(agreed), new Date().toISOString());
    this.deps.changed(conversationId);
    void this.checkServer();
    return true;
  }

  /** Checks what the server holds. Nothing waits for its answers; a server not
   *  reached now is asked again after the next turn or at the next link. */
  checkServer(): Promise<void> {
    if (this.asking) {
      this.askAgain = true;
      return this.asking;
    }
    this.asking = (async () => {
      do {
        this.askAgain = false;
        await this.serially(async () => undefined);
        for (const agreed of [...this.agreed.values()]) await this.checkOne(agreed);
      } while (this.askAgain);
    })().catch((error: unknown) => this.deps.log("artifact.locks.server-unread", { message: messageOf(error) })).finally(() => { this.asking = undefined; });
    return this.asking;
  }

  private async checkOne(agreed: HubArtifactHead): Promise<void> {
    const link = this.deps.link();
    if (!link) return;
    const { conversationId, id: artifactId } = agreed.record;
    const state = await link.artifact(artifactId);
    const eventId = state?.projection.find(({ version }) => version === state.record.headVersion)?.versionEventId;
    const revision = eventId ? await link.revision(artifactId, eventId) : undefined;
    const now = state && revision ? { record: state.record, revision } : undefined;
    // The agreed text moved on while the server was answering.
    if (this.agreed.get(artifactId) !== agreed) {
      this.askAgain = true;
      return;
    }
    if (isKept(agreed, now)) {
      if (this.unread.delete(artifactId)) await this.deps.refresh(conversationId, artifactId);
      return;
    }
    if (!await this.deps.hasChat(conversationId)) return;
    this.note(agreed, now, "server");
    const answer = state ? await this.deps.restore(restoreOf(agreed)) : await this.importAgain(link, agreed);
    this.deps.log("artifact.locks.server-restored", { artifactId, version: agreed.record.headVersion, answer: answer.ok ? "accepted" : answer.error.message });
    this.unread.delete(artifactId);
    await this.serially(() => this.save());
    this.deps.changed(conversationId);
  }

  /** A document the server lost whole goes back as this computer holds it. */
  private async importAgain(link: ArtifactServerLink, agreed: HubArtifactHead): Promise<ArtifactResult<unknown>> {
    const { conversationId, id } = agreed.record;
    const held = await this.deps.store.exportConversation(conversationId);
    const own = <Row extends { artifactId?: string }>(rows: readonly Row[]): Row[] => rows.filter((row) => row.artifactId === id);
    const all: HubArtifactImportRows = {
      artifacts: held.artifacts.filter((record) => record.id === id), revisions: own(held.revisions), projection: own(held.projection),
      signatures: own(held.signatures), sources: own(held.sources), drafts: own(held.drafts)
    };
    const alone: HubArtifactImportRows = {
      artifacts: [{ ...agreed.record, headVersion: 1 }], revisions: [agreed.revision], projection: [{ artifactId: id, version: 1, versionEventId: agreed.revision.versionEventId }]
    };
    const rows = all.artifacts?.length && Buffer.byteLength(JSON.stringify(all)) < IMPORT_MAX_BYTES ? all : alone;
    const outcome = await link.write({ opId: newOpId(), kind: "artifact.import", conversationId, rows } satisfies HubOp, IMPORT_WAIT_MS);
    return outcome.status === "rejected" || outcome.status === "unconfirmed"
      ? { ok: false, error: { code: "server_unavailable", message: outcome.reason } } : { ok: true, value: undefined };
  }

  /** What the User is shown. The same change in both copies is one. */
  private note(agreed: HubArtifactHead, now: HubArtifactHead | undefined, where: "copy" | "server"): void {
    const lost = now ? lostLocks(agreed, now) : locksOf(agreed);
    const { id: artifactId, headVersion: version } = agreed.record;
    this.deps.log("artifact.locks.changed-outside", { artifactId, version, where, locks: lost.length });
    if (lost.length === 0) return;
    const [before, after] = [documentWords(agreed.revision.content), documentWords(now?.revision.content ?? "")];
    const undone = lost.map(({ id: lockId, passage }): UndoneChange => {
      const pieces = lockedTextChange(before, passage, after);
      return { lockId, pieces: pieces.some(({ kind }) => kind) ? pieces : [] };
    });
    const all = new Map([...this.undoneIn.get(artifactId)?.changes ?? [], ...undone].map((change) => [JSON.stringify(change), change]));
    const reworded = new Set([...all.values()].flatMap(({ lockId, pieces }) => (pieces.length ? [lockId] : [])));
    const changes = [...all.values()].filter(({ lockId, pieces }) => pieces.length || !reworded.has(lockId));
    this.undoneIn.set(artifactId, { at: new Date().toISOString(), version, changes });
  }

  private keep(head: HubArtifactHead): true {
    const locks = locksOf(head).filter(({ id }) => !this.released.has(id));
    if (locks.length) this.agreed.set(head.record.id, { ...head, record: { ...head.record, locks } });
    else this.agreed.delete(head.record.id);
    return true;
  }

  private drop(artifactId: string): true {
    this.agreed.delete(artifactId);
    this.undoneIn.delete(artifactId);
    this.unread.delete(artifactId);
    return true;
  }

  private load(): Promise<void> {
    this.loading ??= this.deps.file.load().then((text) => {
      if (!text) return;
      const { agreed, undone } = JSON.parse(text) as { agreed: HubArtifactHead[]; undone: [string, RestoredLockedText][] };
      for (const head of agreed) this.agreed.set(head.record.id, head);
      for (const [artifactId, shown] of undone) this.undoneIn.set(artifactId, shown);
    }).catch((error: unknown) => this.deps.log("artifact.locks.file-unread", { message: messageOf(error) }));
    return this.loading;
  }

  private save(): Promise<void> {
    return this.deps.file.save(JSON.stringify({ agreed: [...this.agreed.values()], undone: [...this.undoneIn] }))
      .catch((error: unknown) => this.deps.log("artifact.locks.file-unwritten", { message: messageOf(error) }));
  }

  private serially(work: () => Promise<void>): Promise<void> {
    const run = this.work.then(() => this.load()).then(work);
    this.work = run.catch(() => undefined);
    return run;
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
