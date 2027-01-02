import { randomUUID } from "node:crypto";
import type {
  AnswerDecisionRequest, ArtifactDecision, ArtifactError, ArtifactReadResult, ArtifactResult, ArtifactSummary, AskPaperSignatureRequest, DecidePaperChangeRequest,
  DecisionCard, DeclinePaperSignatureRequest, PaperNews, SetPaperSignableRequest
} from "../../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { artifactMemberLabel } from "../../../shared/artifacts";
import { answerText, decisionsPicked, type AnswerWords } from "../../../shared/decisionCards";
import { askedCards, askedDecisions, asksWhy } from "../../../shared/lockedChange";
import { withPicturesOf } from "../../../shared/paperFiles";
import type { ArtifactRecord } from "../artifactStore";
import { revisedEvent, signersWith } from "./artifactChanges";
import { carriedDecisions } from "./artifactDecisions";
import { archivedMutationError, canManageAccess } from "./artifactRules";
import { concerned, freed, keptFrom, notNow } from "./paperGate";
import { type PaperAt, standOf, versionInForce, withAnswers, withoutIdleDraft, withState } from "./paperMoves";
import { fail, invalid } from "./results";
import type { ArtifactModules } from "./modules";
import type { ArtifactServiceDeps } from "./dependencies";

/** Her own words in an answer, and what she says is wrong with a change. */
const WORDS_MAX = 20_000;

interface Acting { actor: string; record: ArtifactRecord; at: PaperAt; now: string }

/** What is done to where a paper stands (shared/types/papers.ts): the User's answers, a signature asked for, a change she decides about. */
export class PaperActs {
  constructor(
    private readonly artifacts: Pick<ArtifactModules, "artifactLocks" | "artifactLookups" | "artifactMutations" | "artifactReads" | "paperPublishing">,
    private readonly deps: Pick<ArtifactServiceDeps, "openComments" | "store">
  ) {}

  /** Her pick is in the paper at once, and its member is not told: that is her message's (hub/hubOps/paperAnswers.ts). */
  answerDecision(actorRaw: string, request: AnswerDecisionRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.act(actorRaw, request, "answering its questions", USERS, async ({ actor, record, at, now }) => {
      const card = askedCards(at.head.content, record.locks).find(({ id }) => id === request.decisionId);
      if (!card || card.question !== request.question) return fail({ code: "stale_version", message: `"${record.name}" does not ask this any more.`, currentVersion: record.headVersion });
      const pick = request.answer === null ? undefined : pickOf(card, request.answer);
      if (pick === "none") return invalid("Pick one of the options, or write an answer.");
      const before = askedDecisions(at.head.content, record.locks, record.decisions);
      const decisions = decisionsPicked(before, card.id, pick, now);
      if (isSame(before, decisions, card.id)) return undefined;
      await this.artifacts.artifactMutations.store(withoutIdleDraft(withAnswers(at, decisions, actor, now)));
      return undefined;
    });
  }

  /** Whether the paper is there to be signed. Off, its signatures are kept and come back with it. */
  async setSignable(actorRaw: string, request: SetPaperSignableRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return summaryOf(await this.act(actorRaw, request, "changing whether it is signed", undefined, async ({ actor, record, at }) => {
      const { signable, signableBy } = at.record.paper;
      if (typeof request.signable !== "boolean") return invalid("signable must be true or false.");
      if (!canManageAccess(record, actor)) {
        return fail({ code: "access_denied", message: `Only User or the owner (${artifactMemberLabel(record.owner)}) decides whether "${record.name}" is signed.` });
      }
      if (request.signable === signable) return undefined;
      const isUser = actor === ARTIFACT_USER_MEMBER;
      if (!isUser && signableBy === ARTIFACT_USER_MEMBER && request.askedByUser !== true) {
        return fail({ code: "access_denied", message: `User ${signable ? "wants" : "does not want"} "${record.name}" signed: she set that herself. Change it only when she asks you to, and say so with askedByUser: true.` });
      }
      const requiredSigners = !request.signable || (!isUser && record.requiredSigners.length > 0) ? record.requiredSigners : signersWith(record);
      await this.artifacts.artifactMutations.store(
        withState(at, { signable: request.signable, signableBy: isUser || request.askedByUser ? ARTIFACT_USER_MEMBER : actor, asked: undefined, takenDown: undefined, signRequest: undefined }, { requiredSigners }),
        isUser ? { tell: concerned(record).map((to) => ({ kind: "signable", to, signable: request.signable })) } : {});
      return undefined;
    }));
  }

  /** A card for the User: on a version that is out and that the member has signed itself, with nothing of hers left unanswered. */
  async askSignature(actorRaw: string, request: AskPaperSignatureRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return summaryOf(await this.act(actorRaw, request, "asking for a signature", undefined, async ({ actor, record, at, now }) => {
      if (actor === ARTIFACT_USER_MEMBER) return invalid("Members ask for User's signature; she signs the paper herself.");
      const version = versionInForce(record);
      const no = (why: string): ArtifactResult<never> => invalid(`User was not asked to sign "${record.name}": ${why}`);
      if (!at.record.paper.signable) return no("it is not there to be signed (signable is off).");
      if (record.owner !== actor && !record.contributors.includes(actor) && !record.requiredSigners.includes(actor)) return no(`only its owner (${artifactMemberLabel(record.owner)}), those who write it and its signers ask for that. Tell the owner that it is to be asked for.`);
      if (at.record.paper.head === "draft") return no(version ? `there is a Draft beside v${version}. Publish it first: she signs the text she will find there.` : "it is a Draft. Publish it first.");
      if (request.version !== undefined && Math.floor(request.version) !== version) return no(`v${version} is the version in force.`);
      const { versionEventId, contentHash } = at.head;
      const signed = new Set((await this.deps.store.listSignatures(record.id)).filter((one) => one.versionEventId === versionEventId && one.contentHash === contentHash).map(({ signer }) => signer));
      if (signed.has(ARTIFACT_USER_MEMBER)) return no(`she has signed v${version} already.`);
      // Who cannot sign asks once everyone else has.
      const unsigned = record.requiredSigners.includes(actor) ? (signed.has(actor) ? [] : [actor]) : record.requiredSigners.filter((one) => one !== ARTIFACT_USER_MEMBER && !signed.has(one));
      if (unsigned.length > 0) return no(`v${version} has no signature of ${unsigned.includes(actor) ? "yours" : unsigned.map(artifactMemberLabel).join(", ")} yet. Read it, and sign it first if you agree with all of it.`);
      const comments = await this.deps.openComments?.(record.conversationId, record.id) ?? 0;
      if (comments > 0) return no(`${comments === 1 ? "a comment she sent about it is" : `${comments} comments she sent about it are`} still open. Take each into account or answer it, mark it done, then ask again: for this same version, when its text did not have to change.`);
      if (at.record.paper.signRequest?.versionEventId === versionEventId) return undefined;
      await this.artifacts.artifactMutations.store(withState(at, { takenDown: undefined, signRequest: { id: randomUUID(), version, versionEventId, by: actor, at: now } }));
      return undefined;
    }));
  }

  async declineSignature(actorRaw: string, request: DeclinePaperSignatureRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return summaryOf(await this.act(actorRaw, request, "answering it", USERS, async ({ at, now }) => {
      const { signRequest } = at.record.paper;
      // Answered on another device, or gone with a change of the paper.
      if (signRequest?.id !== request.requestId) return undefined;
      await this.artifacts.artifactMutations.store(withState(at, { signRequest: undefined, notNow: { id: signRequest.id, at: now } }), { tell: notNow(signRequest) });
      return undefined;
    }));
  }

  /** Accepted, a member's change is the Draft's text, and a version when it was to be published; declined, nothing of it is. */
  decideChange(actorRaw: string, request: DecidePaperChangeRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return this.act(actorRaw, request, "deciding about its change", USERS, async ({ record, at, now }) => {
      const { change } = at.record.paper;
      // Decided on another device.
      if (change?.id !== request.changeId) return undefined;
      const { artifactLocks, artifactMutations, paperPublishing } = this.artifacts;
      const done = withState(at, { change: undefined, refused: undefined });
      const said = typeof request.words === "string" ? request.words.trim().slice(0, WORDS_MAX) : "";
      if (request.accept !== true) {
        await artifactMutations.store(done, { tell: [{ kind: "declined", to: change.by, askedAt: change.at, ...(said ? { words: said } : {}) }, ...freed(record, change.by)] });
        return undefined;
      }
      const text = await this.deps.store.getRevision(record.id, change.to);
      if (!text) return invalid("The change could not be read any more. Decline it: its member makes it again.");
      const locks = artifactLocks.carried(record, change.by, at.head.content, text.content, false);
      if (!locks.ok) return invalid("Text this change touches was locked since. Decline it, or unlock that text first.");
      const carried = carriedDecisions(record, change.by, at.head.content, text.content, locks.value.locks, now);
      if (!carried.ok) return carried;
      const { decisions, removed, out } = carried.value;
      const accepted: PaperAt = { ...withState(done, { removed: out }), head: text };
      accepted.record = { ...accepted.record, updatedAt: now, locks: locks.value.locks, decisions, ...(record.files ? { files: withPicturesOf(text.content, record.files) } : {}) };
      const kept = change.publish ? keptFrom(accepted, change.by) : undefined;
      const next = change.publish && !kept ? await paperPublishing.asNext(accepted, change.by, change.versionNote, now) : accepted;
      const news: PaperNews = { kind: "accepted", to: change.by, askedAt: change.at, ...(next.record.paper.head === "published" ? { version: next.record.headVersion } : {}), ...(kept ? { kept } : {}) };
      await artifactMutations.store(next, { event: revisedEvent(next.record, change.by, change.note, removed, now), tell: [news, ...freed(record, change.by)] });
      return undefined;
    });
  }

  /** One act on a paper, read again once it is done (`undefined`) or as `does` answers it. `only`: who alone may. */
  private async act(
    actorRaw: string, request: { conversationId: string; artifactId?: string; name?: string }, action: string, only: ArtifactError | undefined,
    does: (acting: Acting) => Promise<ArtifactResult<never> | undefined>
  ): Promise<ArtifactResult<ArtifactReadResult>> {
    const { artifactLookups, artifactMutations, artifactReads } = this.artifacts;
    return artifactMutations.withMutation(request.conversationId, async () => {
      const context = await artifactLookups.requireMember(actorRaw, request.conversationId);
      if (!context.ok) return context;
      const { actor } = context.value;
      if (only && actor !== ARTIFACT_USER_MEMBER) return fail(only);
      const resolved = await artifactLookups.resolveArtifact(request.conversationId, request.artifactId, request.name);
      if (!resolved.ok) return resolved;
      const record = resolved.value;
      const archived = archivedMutationError(record, action);
      if (archived) return fail(archived);
      const at = record.lifecycle === "published" ? await artifactLookups.paperNow(record) : undefined;
      if (!at) return invalid(`"${record.name}" has no text yet: its proposals are still collected.`);
      return await does({ actor, record: { ...record, paper: standOf(record) }, at, now: artifactMutations.now() })
        ?? artifactReads.read(actorRaw, { conversationId: request.conversationId, artifactId: record.id });
    });
  }
}

const USERS: ArtifactError = { code: "access_denied", message: "Only User does this." };

const summaryOf = (read: ArtifactResult<ArtifactReadResult>): ArtifactResult<ArtifactSummary> => (read.ok ? { ok: true, value: read.value.summary } : read);

/** Her answer as this card takes it: one of its options, with what she says is wrong where it asks for that, or her own words. */
function pickOf(card: DecisionCard, { option, words, why }: AnswerWords): AnswerWords | "none" {
  const text = (value: unknown): string => (typeof value === "string" ? value.trim().slice(0, WORDS_MAX) : "");
  if (option !== undefined) {
    if (!card.options.some(({ label }) => label === option)) return "none";
    return { option, ...(asksWhy(card, option) && text(why) ? { why: text(why) } : {}) };
  }
  return card.lock || !text(words) ? "none" : { words: text(words) };
}

function isSame(before: readonly ArtifactDecision[], after: readonly ArtifactDecision[], id: string): boolean {
  const [one, other] = [before, after].map((all) => all.find((decision) => decision.id === id)?.answer);
  return one?.unsent === other?.unsent && (one && answerText(one)) === (other && answerText(other));
}
