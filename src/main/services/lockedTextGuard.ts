import { randomUUID } from "node:crypto";
import { documentWords } from "../../shared/documentWords";
import type { HubArtifactHead, HubArtifactImportRows, HubArtifactRestore, HubArtifactState, HubOp } from "../../shared/hubOps";
import { madeIn, withPiecesMade } from "../../shared/askedPiece";
import { askedLocks } from "../../shared/lockedChange";
import { locksReworded, withoutLockOn } from "../../shared/lockedPieces";
import { lockedTextChange, lockedTextKept, placeOf, rangeOf, wordingKept } from "../../shared/lockedText";
import type { ArtifactLock, ArtifactResult, LockedChangeAsked, LockedPieceMade, Passage, RestoredLockedText, UndoneChange, UnlockArtifactTextRequest } from "../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../shared/types";
import type { ArtifactServerLink } from "./artifactClient";
import { artifactContentHash } from "./artifactRevisions";
import type { ArtifactStore } from "./artifactStore";
import { newOpId } from "./chatServerOps";
import { HubTransientError } from "./hubClient";
import { isConfirmedOnPhone } from "./phoneConfirmation";

/** Where the guard keeps the agreed text: sealed, out of reach of what writes to the databases. */
export interface AgreedTextFile {
  /** Undefined: there is none, or none this app wrote. Throws while it cannot be read. */
  load(): Promise<string | undefined>;
  save(text: string): Promise<void>;
}

export interface LockedTextGuardDeps {
  file: AgreedTextFile;
  store: Pick<ArtifactStore, "heldHeads" | "getRevision" | "getVersion" | "writtenAs" | "restoreVersion" | "exportConversation">;
  link(): ArtifactServerLink | undefined;
  hasChat(conversationId: string): Promise<boolean>;
  /** The key of a phone of the User's, as this computer paired it. */
  phoneKey(deviceId: string): Promise<string | undefined>;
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
  conversationId: agreed.record.conversationId, artifactId: agreed.record.id, version: agreed.record.headVersion, revision: agreed.revision, locks: [...locksOf(agreed)],
  ...(agreed.record.paper?.head === "draft" ? { draft: true } : {})
});

/** Locks as they stand in this content, found by their words when they were set in another version. */
function placedIn(content: string, locks: readonly ArtifactLock[]): ArtifactLock[] {
  const document = documentWords(content);
  const placed = <Held extends { passage: Passage }>(all: readonly Held[]): Held[] => all.flatMap((one) => {
    const range = rangeOf(document, one.passage);
    const passage = range && placeOf(document, range);
    return passage ? [{ ...one, passage }] : [];
  });
  return placed(locks).map((lock) => (lock.asks ? { ...lock, asks: placed(lock.asks) } : lock));
}

const hasLock = (head: HubArtifactHead | undefined, lockId: string): boolean => locksOf(head).some(({ id }) => id === lockId);

/** A body written over in place no longer is what its hash says. */
const isWhole = ({ revision }: HubArtifactHead): boolean => artifactContentHash(revision.content) === revision.contentHash;

const isSame = (agreed: HubArtifactHead, now: HubArtifactHead): boolean =>
  agreed.revision.versionEventId === now.revision.versionEventId && agreed.revision.contentHash === now.revision.contentHash &&
  agreed.record.headVersion === now.record.headVersion && JSON.stringify(locksOf(agreed)) === JSON.stringify(locksOf(now));

/** What locked texts may read as instead, as the User allowed it: all of a text, by its lock, and pieces of it, by their requests. */
interface Allowed {
  whole: ReadonlyMap<string, string>;
  pieces: ReadonlyMap<string, Pick<LockedChangeAsked, "from" | "to">>;
  /** The texts such pieces were changed in (madeIn). */
  written?: ReadonlyMap<string, string>;
  /** As she changed them herself. */
  own: readonly OwnChange[];
  /** Those of her own texts that are there, the current one or one before it. */
  there?: ReadonlySet<OwnChange>;
}

/** The changes of pieces of a locked text that the server made since, when the User allowed them word for word.
 *  What she left of a lock has other ids on the server: then they may be changes of any lock (lostLocks). */
function madeSince(lock: ArtifactLock, agreed: HubArtifactHead, now: HubArtifactHead, { pieces }: Allowed): LockedPieceMade[] {
  const known = new Set(locksOf(agreed).flatMap(({ made }) => made ?? []).map(({ id }) => id));
  const since = (hasLock(now, lock.id) ? locksOf(now).filter(({ id }) => id === lock.id) : locksOf(now)).flatMap(({ made }) => made ?? []);
  return [...new Map(since.map((made) => [made.id, made])).values()].filter(({ id, from, to }) => {
    const allowed = pieces.get(id);
    return allowed?.from === from && allowed.to === to && !known.has(id);
  });
}

/** The agreed locks whose text, or the one it was allowed to become, `now` does not hold under a lock. */
function lostLocks(agreed: HubArtifactHead, now: HubArtifactHead, allowed: Allowed): ArtifactLock[] {
  const after = documentWords(now.revision.content);
  const held = locksOf(now).map(({ passage }) => passage);
  return locksOf(agreed).filter((lock) => {
    const pieces = madeSince(lock, agreed, now, allowed);
    const own = allowed.own.flatMap((one) => one.places.flatMap(([lockId, passage]) => (lockId === lock.id ? [{ one, content: one.content, passage }] : [])));
    // She took out all of it, in that very text.
    if (own.some(({ one, passage }) => passage === null && allowed.there?.has(one))) return false;
    // As it was agreed, or as she wrote it since.
    for (const { content, passage } of [{ content: agreed.revision.content, passage: lock.passage }, ...own]) {
      if (!passage) continue;
      const changed = pieces.length ? withPiecesMade(content, passage, pieces, allowed.written) : undefined;
      if (changed && lockedTextKept(documentWords(changed.content), changed.passage, after, held)) return false;
      // Changes of another lock that begins with the same words say nothing of this one.
      if ((!changed || !hasLock(now, lock.id)) && lockedTextKept(documentWords(content), passage, after, held)) return false;
    }
    const whole = allowed.whole.get(lock.id);
    return whole === undefined || !wordingKept(whole, now.revision.content, held);
  });
}

const isKept = (agreed: HubArtifactHead, now: HubArtifactHead | undefined, allowed: Allowed): now is HubArtifactHead =>
  now !== undefined && isWhole(now) && (isSame(agreed, now) || lostLocks(agreed, now, allowed).length === 0);

/** What a copy of the paper, or the server, holds of its earlier texts. */
interface EarlierTexts {
  textOf: (made: Pick<LockedPieceMade, "base" | "version">) => Promise<string | undefined>;
  /** The User's edits there that have this text, by their ids. */
  writtenAs: (contentHash: string) => Promise<string[]>;
}

/** A change of locked text the User allowed at this computer. */
interface AllowedHere { artifactId: string; lockId: string; asked: Pick<LockedChangeAsked, "id" | "from" | "to"> }

/** A text in which the User herself changed words she locked, confirmed at this computer and on its way to the server. */
export interface OwnChange {
  artifactId: string;
  /** The text it was made in, by its hash: the edits of a Draft have one number, and a Draft may begin under her hands with the same words. */
  base: string;
  content: string;
  /** Where each lock whose text she changed stands in it; null, nothing is left of it. */
  places: [lockId: string, passage: Passage | null][];
  /** The edits of hers that had these very words before: none of them is this one. */
  earlier?: string[];
  /** No answer came, so the server's copy tells. */
  unsure?: boolean;
}

/** A lock the User is taking off. */
interface Released {
  artifactId: string;
  /** What she leaves locked of it, as locks of their own. */
  rest: ArtifactLock[];
  /** No answer came, so the server's copy tells. */
  unsure?: boolean;
  /** What she had left of it the time before, when that was not seen in the copy yet: it may show that first. */
  before?: Released;
}

/** The locks that go by one unlocking, each with what was released of it before. */
export type Releasing = ReadonlyMap<string, Released | undefined>;

/** What the file holds. */
interface Agreed {
  agreed: HubArtifactHead[];
  undone: [artifactId: string, RestoredLockedText][];
  allowed: AllowedHere[];
  released: [lockId: string, artifactId: string, rest?: ArtifactLock[]][];
  /** Absent in the file of an older program. */
  own?: OwnChange[];
  lost: [artifactId: string, conversationId: string][];
}

function agreedIn(text: string | undefined): Agreed | undefined {
  try {
    const kept = JSON.parse(text ?? "null") as Agreed | null;
    return kept && [kept.agreed, kept.undone, kept.allowed, kept.released, kept.lost].every(Array.isArray) ? kept : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Watches the text the User locked, on her computer. The rules refuse a
 * version that touches it, but a program with a terminal can still write to
 * the databases around them: to this computer's copy, and to the server's own
 * when it runs here too. So the agreed version of every document with a lock
 * is kept in a sealed file. When a copy no longer holds a locked text or its
 * lock, and the User did not take the lock off here or allow the change (here,
 * or on her phone, which signs it), the agreed version is put back and she is
 * shown what was undone. What wrote it is not known. Without the file (removed
 * or replaced around the app too, or an older one put in its place) the
 * server's word is taken for the agreed text, and she is told to look at it.
 */
export class LockedTextGuard {
  private readonly agreed = new Map<string, HubArtifactHead>();
  private readonly undoneIn = new Map<string, RestoredLockedText>();
  private loaded = false;
  private unreadBecause?: string;
  /** By the request; until the change is made or is asked no more. */
  private readonly allowedHere = new Map<string, AllowedHere>();
  /** Until the copy has the version, or one after it; or the server refused it. */
  private own: readonly OwnChange[] = [];
  /** By the lock, until the copy is without it. */
  private readonly released = new Map<string, Released>();
  /** Documents with a lock whose agreed text is not known, by their chats: the server is asked for it. */
  private readonly lost = new Map<string, string>();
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

  /** The User takes a lock off, or unlocks a part of locked text: before it is written. */
  async release(request: UnlockArtifactTextRequest & { artifactId: string }): Promise<Releasing> {
    const { artifactId, conversationId } = request;
    const going = new Map<string, Released | undefined>();
    const release = (lockId: string, rest: ArtifactLock[]): void => {
      const before = this.released.get(lockId);
      going.set(lockId, before);
      this.released.set(lockId, { artifactId, rest, before });
    };
    const head = "lockId" in request && !request.back ? undefined : await this.standsHere(conversationId, artifactId);
    if ("lockId" in request) release(request.lockId, head && request.back ? placedIn(head.revision.content, request.back.locks) : []);
    else {
      // Selected in another version: the server refuses that.
      for (const lock of head?.revision.versionEventId === request.versionEventId ? locksOf(head) : []) {
        // This copy may not show yet what she unlocked of it a moment ago.
        const left = this.released.get(lock.id)?.rest ?? [lock];
        const rest = withoutLockOn(head!.revision.content, left, request.from, request.to, randomUUID);
        if (rest.length !== left.length || rest.some((one, index) => one !== left[index])) release(lock.id, rest);
      }
    }
    await this.serially(() => this.save());
    return going;
  }

  /** The agreed version; while the file cannot be read, this computer's copy, which is what she selected in. */
  private async standsHere(conversationId: string, artifactId: string): Promise<HubArtifactHead | undefined> {
    await this.settle(conversationId, artifactId);
    return this.loaded ? this.agreed.get(artifactId) : (await this.deps.store.heldHeads([artifactId], conversationId)).find(({ record }) => record.id === artifactId);
  }

  /** That was refused: they stay on. */
  async hold(going: Releasing, conversationId: string): Promise<void> {
    for (const [lockId, before] of going) {
      if (before) this.released.set(lockId, before);
      else this.released.delete(lockId);
    }
    await this.serially(() => this.save());
    await this.settle(conversationId);
  }

  /** No answer came to that: what the server holds tells whether it was done. */
  async unsure(going: Releasing): Promise<void> {
    for (const lockId of going.keys()) {
      const released = this.released.get(lockId);
      if (released) released.unsure = true;
    }
    void this.checkServer();
  }

  /** The User changes text she locked herself, at this computer: before that is sent. Undefined when it is not the agreed version she changes: the server refuses that. */
  async rewording({ conversationId, artifactId, baseContentHash, content }: { conversationId: string; artifactId: string; baseContentHash?: string; content: string }): Promise<OwnChange | undefined> {
    const head = await this.standsHere(conversationId, artifactId);
    if (!head || head.revision.contentHash !== baseContentHash) return undefined;
    const before = locksOf(head);
    const after = locksReworded(head.revision.content, before, content);
    const own: OwnChange = {
      artifactId, base: baseContentHash, content, places: before.map(({ id }) => [id, after.find((lock) => lock.id === id)?.passage ?? null]),
      earlier: await this.deps.store.writtenAs(artifactId, ARTIFACT_USER_MEMBER, artifactContentHash(content))
    };
    // Known at once: while the sealed file cannot be read, nothing is saved.
    this.own = [...this.own, own];
    await this.serially(() => this.save());
    return own;
  }

  /** That version was refused; or no answer came (`unsure`): what the server holds tells whether it was made. */
  async notReworded(own: OwnChange, unsure = false): Promise<void> {
    if (unsure) own.unsure = true;
    else this.own = this.own.filter((one) => one !== own);
    await this.serially(() => this.save());
    if (unsure) void this.checkServer();
  }

  /** The User answers, at this computer, whether a locked text may change: before that is sent. */
  answered(artifactId: string, lockId: string, { id, from, to }: AllowedHere["asked"], allows: boolean): Promise<void> {
    if (allows) this.allowedHere.set(id, { artifactId, lockId, asked: { id, to, ...(from === undefined ? {} : { from }) } });
    return this.serially(async () => {
      if (!allows && !this.allowedHere.delete(id)) return;
      await this.save();
    });
  }

  /** The changes of its locked texts the User allowed: at this computer, or on a phone of hers. */
  private async allowedIn(artifactId: string, now: HubArtifactHead | undefined): Promise<Allowed> {
    const here = [...this.allowedHere.values()].filter((one) => one.artifactId === artifactId);
    const whole = new Map(here.flatMap(({ lockId, asked }) => (asked.from === undefined ? [[lockId, asked.to] as const] : [])));
    const pieces = new Map<string, AllowedHere["asked"]>(here.map(({ asked }) => [asked.id, asked]));
    const isConfirmed = async ({ confirmation, ...asked }: AllowedHere["asked"] & Pick<LockedPieceMade, "confirmation">): Promise<boolean> => {
      const key = confirmation && await this.deps.phoneKey(confirmation.deviceId);
      return Boolean(key) && isConfirmedOnPhone(confirmation!, key!, artifactId, asked);
    };
    for (const { id, allowed, made = [] } of locksOf(now)) {
      if (allowed && await isConfirmed(allowed)) whole.set(id, allowed.to);
      for (const piece of made) if (!pieces.has(piece.id) && await isConfirmed(piece)) pieces.set(piece.id, piece);
    }
    return { whole, pieces, own: this.own.filter((one) => one.artifactId === artifactId) };
  }

  /** The same, with the texts its pieces were changed in when they are not written that way in the agreed one (withPiecesMade), and with those of her own texts that are there. */
  private async following(agreed: HubArtifactHead, now: HubArtifactHead | undefined, allowed: Allowed, { textOf, writtenAs }: EarlierTexts): Promise<Allowed> {
    if (!now || isKept(agreed, now, allowed)) return allowed;
    const written = new Map<string, string>();
    for (const made of locksOf(agreed).flatMap((lock) => madeSince(lock, agreed, now, allowed))) {
      const text = written.has(madeIn(made)) ? undefined : await textOf(made);
      if (text !== undefined) written.set(madeIn(made), text);
    }
    const there = new Set<OwnChange>();
    for (const one of allowed.own) if ((await writtenAs(artifactContentHash(one.content))).some((id) => !one.earlier?.includes(id))) there.add(one);
    return { ...allowed, written, there };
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
   *  no longer holds. A version that keeps every lock is the agreed one from now on.
   *  Throws when `needed` cannot be checked: what she reads of it may be another text. */
  settle(conversationId?: string, needed?: string): Promise<void> {
    return this.serially(async () => {
      const known = [...this.agreed.values()].flatMap(({ record }) => (!conversationId || record.conversationId === conversationId ? [record.id] : []));
      const held = new Map((await this.deps.store.heldHeads(known, conversationId)).map((head) => [head.record.id, head]));
      let changed = false;
      for (const artifactId of new Set([...known, ...held.keys()])) {
        const check = (): Promise<boolean> => this.settleOne(this.agreed.get(artifactId), held.get(artifactId));
        if (await (artifactId === needed ? check() : this.alone(artifactId, check))) changed = true;
      }
      if (changed) await this.save();
    });
  }

  private async settleOne(held: HubArtifactHead | undefined, now: HubArtifactHead | undefined): Promise<boolean> {
    if (!held) return Boolean(now && isWhole(now) && !this.lost.has(now.record.id) && this.keep(now));
    if (now && isWhole(now) && isSame(held, now)) return false;
    const { conversationId, id } = held.record;
    // Another program may have taken that lock off the copy: the server was not heard yet.
    if (now && locksOf(held).some((lock) => this.released.get(lock.id)?.unsure && !hasLock(now, lock.id))) {
      void this.checkServer();
      return false;
    }
    // She unlocked more of it since: that comes next.
    if (now && locksOf(held).some((lock) => this.isBehind(lock.id, now))) return false;
    const agreed = this.standing(held, now);
    const allowed = await this.following(agreed, now, await this.allowedIn(id, now), {
      textOf: async ({ base, version }) => (await (base ? this.deps.store.getRevision(id, base) : this.deps.store.getVersion(id, version - 1)))?.content,
      writtenAs: (hash) => this.deps.store.writtenAs(id, ARTIFACT_USER_MEMBER, hash)
    });
    if (isKept(agreed, now, allowed)) return this.keep(now);
    if (locksOf(agreed).length === 0) return false;
    if (!now && !await this.deps.hasChat(conversationId)) return this.drop(id);
    // Nothing to write into: it comes back from the server.
    if (!now && this.unread.has(id)) return false;
    this.note(agreed, now, "copy", allowed);
    this.unread.add(id);
    await this.deps.store.restoreVersion({ ...restoreOf(agreed), paper: agreed.record.paper }, new Date().toISOString());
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
        for (const [artifactId, conversationId] of [...this.lost]) await this.alone(artifactId, () => this.learn(artifactId, conversationId));
        for (const agreed of [...this.agreed.values()]) await this.alone(agreed.record.id, () => this.checkOne(agreed));
      } while (this.askAgain);
    })().catch((error: unknown) => this.deps.log("artifact.locks.server-unread", { message: messageOf(error) })).finally(() => { this.asking = undefined; });
    return this.asking;
  }

  /** One paper that cannot be checked holds up no other; a server that does not answer is asked about none of them now. */
  private async alone<Done>(artifactId: string, check: () => Promise<Done>): Promise<Done | undefined> {
    try {
      return await check();
    } catch (error) {
      if (error instanceof HubTransientError) throw error;
      this.deps.log("artifact.locks.one-unchecked", { artifactId, message: messageOf(error) });
      return undefined;
    }
  }

  private async onServer(link: ArtifactServerLink, artifactId: string): Promise<{ state?: HubArtifactState; now?: HubArtifactHead }> {
    const state = await link.artifact(artifactId);
    const eventId = state?.projection.find(({ version }) => version === state.record.headVersion)?.versionEventId;
    const revision = eventId ? await link.revision(artifactId, eventId) : undefined;
    return { state, ...(state && revision ? { now: { record: state.record, revision } } : {}) };
  }

  /** What the User locked is not known here any more: what the server holds is taken for it, and this copy follows. */
  private async learn(artifactId: string, conversationId: string): Promise<void> {
    const link = this.deps.link();
    if (!link) return;
    const { state, now } = await this.onServer(link, artifactId);
    // A server this computer has just linked to gets the papers chat by chat: until it has this one, the copy here is the only one.
    if (!state) return;
    await this.deps.refresh(conversationId, artifactId);
    await this.serially(async () => {
      this.lost.delete(artifactId);
      if (now && isWhole(now)) this.keep(now);
      await this.save();
    });
    await this.settle(conversationId);
  }

  private async checkOne(held: HubArtifactHead): Promise<void> {
    const link = this.deps.link();
    if (!link) return;
    const { conversationId, id: artifactId } = held.record;
    const unsure = locksOf(held).filter(({ id }) => this.released.get(id)?.unsure);
    if (unsure.length && await link.isSending("artifact.unlock", conversationId)) return;
    const isUnsure = (one: OwnChange): boolean => one.artifactId === artifactId && Boolean(one.unsure);
    if (this.own.some(isUnsure) && await link.isSending("artifact.revise", conversationId)) return;
    const { state, now } = await this.onServer(link, artifactId);
    const allowed = await this.following(held, now, await this.allowedIn(artifactId, now), {
      textOf: async ({ base, version }) => {
        const eventId = base ?? state?.projection.find((row) => row.version === version - 1)?.versionEventId;
        return eventId ? (await link.revision(artifactId, eventId))?.content : undefined;
      },
      writtenAs: async (hash) => (state?.revisions ?? []).flatMap(({ author, contentHash, versionEventId }) => (author === ARTIFACT_USER_MEMBER && contentHash === hash ? [versionEventId] : []))
    });
    // The agreed text moved on while the server was answering.
    if (this.agreed.get(artifactId) !== held) {
      this.askAgain = true;
      return;
    }
    // Still the text she changed: hers never reached the server.
    const unmade = this.own.filter((one) => isUnsure(one) && one.base === now?.revision.contentHash);
    if (unmade.length) {
      this.own = this.own.filter((one) => !unmade.includes(one));
      await this.serially(() => this.save());
      await this.settle(conversationId);
      this.askAgain = true;
      return;
    }
    // Still there: taking it off never reached the server.
    for (const { id } of unsure) {
      const released = this.released.get(id)!;
      if (hasLock(now, id)) this.released.delete(id);
      else if (this.isBehind(id, now)) this.released.set(id, released.before!);
      else released.unsure = false;
    }
    if (unsure.length) {
      await this.serially(() => this.save());
      await this.settle(conversationId);
      this.askAgain = true;
      return;
    }
    // What she unlocked last is on its way there.
    if (locksOf(held).some(({ id }) => this.isBehind(id, now))) return;
    const agreed = this.standing(held, now);
    if (locksOf(agreed).length === 0 || isKept(agreed, now, allowed)) {
      if (this.unread.delete(artifactId)) await this.deps.refresh(conversationId, artifactId);
      return;
    }
    if (!await this.deps.hasChat(conversationId)) return;
    this.note(agreed, now, "server", allowed);
    const answer = state ? await this.deps.restore(restoreOf(this.standing(held))) : await this.importAgain(link, agreed);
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
  private note(agreed: HubArtifactHead, now: HubArtifactHead | undefined, where: "copy" | "server", allowed: Allowed): void {
    const lost = now ? lostLocks(agreed, now, allowed) : locksOf(agreed);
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
    const unverified = this.undoneIn.get(artifactId)?.unverified;
    this.undoneIn.set(artifactId, { at: new Date().toISOString(), version, changes, ...(unverified ? { unverified } : {}) });
  }

  /** The agreed version with what stays of the locks the User is taking off, but for those `now` still has. */
  private standing(agreed: HubArtifactHead, now?: HubArtifactHead): HubArtifactHead {
    const isGoing = ({ id }: ArtifactLock): boolean => this.released.has(id) && !hasLock(now, id);
    if (!locksOf(agreed).some(isGoing)) return agreed;
    const locks = locksOf(agreed).flatMap((lock) => (isGoing(lock) ? this.released.get(lock.id)!.rest : [lock]));
    return { ...agreed, record: { ...agreed.record, locks } };
  }

  /** Whether `now` still has under a lock what she left of this one the time before, and unlocked since. */
  private isBehind(lockId: string, now: HubArtifactHead | undefined): boolean {
    const { rest = [], before } = this.released.get(lockId) ?? {};
    const earlier: ArtifactLock[] = [];
    for (let one = before; one; one = one.before) earlier.push(...one.rest);
    const placed = ({ passage: { quote, before: left, after } }: ArtifactLock): string => JSON.stringify([quote, left, after]);
    const held = new Set(locksOf(now).map(placed));
    return earlier.some((lock) => !rest.includes(lock) && held.has(placed(lock)));
  }

  private keep(head: HubArtifactHead): true {
    const locks = locksOf(head);
    if (locks.length) this.agreed.set(head.record.id, head);
    else this.agreed.delete(head.record.id);
    for (const [lockId, { artifactId }] of [...this.released]) if (artifactId === head.record.id && !locks.some(({ id }) => id === lockId)) this.released.delete(lockId);
    // Made, or refused: one text follows another.
    this.own = this.own.filter(({ artifactId, base }) => artifactId !== head.record.id || base === head.revision.contentHash);
    // A change that was made, or is asked no more, is allowed no more.
    const waiting = new Set(askedLocks(locks).map(({ asked }) => asked.id));
    for (const { artifactId, asked } of [...this.allowedHere.values()]) if (artifactId === head.record.id && !waiting.has(asked.id)) this.allowedHere.delete(asked.id);
    return true;
  }

  private drop(artifactId: string): true {
    this.agreed.delete(artifactId);
    this.undoneIn.delete(artifactId);
    this.unread.delete(artifactId);
    this.lost.delete(artifactId);
    this.own = this.own.filter((one) => one.artifactId !== artifactId);
    for (const { asked, artifactId: of } of [...this.allowedHere.values()]) if (of === artifactId) this.allowedHere.delete(asked.id);
    for (const [lockId, { artifactId: of }] of [...this.released]) if (of === artifactId) this.released.delete(lockId);
    return true;
  }

  /** False while the file cannot be read: what the User agreed to is not known
   *  then, so nothing is checked, taken for agreed or written over it. */
  private async load(): Promise<boolean> {
    if (this.loaded) return true;
    try {
      const kept = agreedIn(await this.deps.file.load());
      if (kept) this.take(kept);
      await this.loseUnknown();
      this.loaded = true;
    } catch (error) {
      const message = messageOf(error);
      if (this.unreadBecause !== message) this.deps.log("artifact.locks.file-unread", { message });
      this.unreadBecause = message;
    }
    return this.loaded;
  }

  private take({ agreed, undone, allowed, released, lost, own = [] }: Agreed): void {
    // What came of these the app did not see.
    this.own = [...own.flatMap((one) => {
      // A program of before Drafts named the version by its number.
      const base = typeof one.base === "string" ? one.base : agreed.find(({ record }) => record.id === one.artifactId && record.headVersion === Number(one.base))?.revision.contentHash;
      return base === undefined ? [] : [{ ...one, base, unsure: true }];
    }), ...this.own];
    for (const head of agreed) this.agreed.set(head.record.id, head);
    for (const [artifactId, shown] of undone) this.undoneIn.set(artifactId, shown);
    for (const one of allowed) if (!this.allowedHere.has(one.asked.id)) this.allowedHere.set(one.asked.id, one);
    // What came of these the app did not see.
    for (const [lockId, artifactId, rest = []] of released) if (!this.released.has(lockId)) this.released.set(lockId, { artifactId, rest, unsure: true });
    for (const [artifactId, conversationId] of lost) this.lost.set(artifactId, conversationId);
  }

  /** Every lock is in the file from the moment it is set. A copy that holds
   *  another one as the app starts: the file was taken away or replaced around it. */
  private async loseUnknown(): Promise<void> {
    const heads = (await this.deps.store.heldHeads([])).filter(({ record: { id } }) => !this.agreed.has(id) && !this.lost.has(id));
    if (heads.length === 0) return;
    this.deps.log("artifact.locks.file-lost", { artifacts: heads.length });
    for (const { record: { id, conversationId, headVersion: version } } of heads) {
      this.lost.set(id, conversationId);
      this.undoneIn.set(id, { at: new Date().toISOString(), version, changes: [], unverified: true });
    }
    await this.save();
  }

  private save(): Promise<void> {
    const kept: Agreed = {
      agreed: [...this.agreed.values()], undone: [...this.undoneIn], allowed: [...this.allowedHere.values()],
      released: [...this.released].map(([lockId, { artifactId, rest }]) => [lockId, artifactId, rest]), lost: [...this.lost], own: [...this.own]
    };
    return this.deps.file.save(JSON.stringify(kept)).catch((error: unknown) => this.deps.log("artifact.locks.file-unwritten", { message: messageOf(error) }));
  }

  private serially(work: () => Promise<void>): Promise<void> {
    const run = this.work.then(() => this.load()).then((loaded) => (loaded ? work() : undefined));
    this.work = run.catch(() => undefined);
    return run;
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
