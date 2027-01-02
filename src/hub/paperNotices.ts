import { artifactMemberLabel, normalizeArtifactMember } from "../shared/artifacts";
import type { HubFeedEntry } from "../shared/hubOps";
import type { PaperNotice } from "../shared/paperNotices";
import { turnSourceIds } from "../shared/taskCards";
import { turnStartOf } from "../shared/timelineBottom";
import type { ChatMessage, ChatParticipant, Conversation, LockedChangeAsked, PaperNews } from "../shared/types";
import { isWaitingReply } from "../shared/waitingMessages";
import type { ArtifactRecord } from "../main/services/artifactStore";
import type { HubOpsStore } from "../main/services/hubOpsStore";
import { NOTICE_EXISTS, NOTICE_REMOVED } from "./hubOps/constants";
import type { HubOps } from "./hubOps";
import { paperNewsText, requestGoneText } from "./paperNoticeTexts";
import { seededId } from "./seededId";

/** What a member is told, and what its message is known by when it is told again. */
interface Told { to: string; kind: PaperNotice["kind"]; seed: readonly unknown[]; content: string; askedAt?: string }

/** Tells members at once what the User did to a paper that they have to know
 *  (shared/paperNotices.ts), on whatever device they run: the change that is
 *  in the server's order names whom it concerns (HubOpEffect). */
export class PaperNotices {
  constructor(
    private readonly ops: Pick<HubOps, "chat" | "writeServerNotice" | "artifacts" | "takeRefused">,
    private readonly order: Pick<HubOpsStore, "endedRequests" | "lastNews">,
    private readonly log: (event: string, payload: Record<string, unknown>) => void,
    private readonly now: () => Date = () => new Date()
  ) {}

  /** Once at the server's start: what a stop right after a change left untold. A member is told once. */
  async reconcile(): Promise<void> {
    try {
      const entries = await this.order.endedRequests();
      for (const entry of entries) await this.requestsGone(entry, entries);
      for (const entry of await this.order.lastNews()) await this.news(entry);
    } catch (error) {
      this.log("hub.papers.ended-requests-unread", { message: messageOf(error) });
    }
  }

  /** Follows what the server accepted. */
  async applied(entry: HubFeedEntry): Promise<void> {
    if (endedBy(entry).length) await this.requestsGone(entry);
    await this.news(entry);
  }

  /** The User is done editing a paper: those who could not change it meanwhile hear so, unless a change waits for her there. */
  async edited(artifactId: string): Promise<void> {
    try {
      const paper = await this.ops.artifacts.store.getById(artifactId);
      const refused = paper?.paper?.change ? [] : paper?.paper?.refused ?? [];
      if (!paper || refused.length === 0) return;
      const at = this.now().toISOString();
      for (const to of refused) await this.write(paper, { to, kind: "free", seed: ["paper-free", artifactId, to, at], content: paperNewsText({ ...paper, signs: false }, { kind: "free", to }) });
      await this.ops.takeRefused(artifactId, refused);
    } catch (error) {
      this.notTold(artifactId, messageOf(error));
    }
  }

  /** After the server's start: nobody says any more that she is editing, or her device has said it again by now. */
  async editedBefore(): Promise<void> {
    for (const { id } of await this.ops.artifacts.store.withRefused().catch(() => [])) if (this.ops.artifacts.viewOf(id) !== "editing") await this.edited(id);
  }

  private async news({ opId, effect }: HubFeedEntry): Promise<void> {
    if (!effect.kind.startsWith("artifact.") || !("tell" in effect) || !effect.tell) return;
    for (const [index, news] of effect.tell.entries()) {
      const artifactId = "artifactId" in effect ? effect.artifactId : (news as PaperNews & { artifactId: string }).artifactId;
      try {
        const paper = await this.ops.artifacts.store.getById(artifactId);
        if (!paper) continue;
        const version = "version" in news ? news.version : undefined;
        const content = paperNewsText({
          id: artifactId, name: paper.name, signs: await this.signs(paper, news.to, version), ...(version && version > 1 ? { before: version - 1 } : {}),
          ...(news.kind === "signable" && paper.paper?.head === "published" ? { before: paper.headVersion } : {})
        }, news);
        await this.write(paper, { to: news.to, kind: news.kind, seed: ["paper-news", opId, index], content, ...(news.askedAt ? { askedAt: news.askedAt } : {}) });
      } catch (error) {
        this.notTold(artifactId, messageOf(error));
      }
    }
  }

  /** Whether this member signs the paper and has not signed this version, or the one in force. */
  private async signs(paper: ArtifactRecord, member: string, version: number | undefined): Promise<boolean> {
    if (!paper.paper?.signable || !paper.requiredSigners.includes(member)) return false;
    const { signatures, inForce } = (await this.ops.artifacts.store.standings({ artifactId: paper.id })).get(paper.id) ?? { signatures: [] };
    return inForce !== undefined && (version === undefined || inForce.version === version) && !signatures.some(({ signer, versionEventId }) => signer === member && versionEventId === inForce.versionEventId);
  }

  private async requestsGone({ seq, effect }: HubFeedEntry, ended?: readonly HubFeedEntry[]): Promise<void> {
    if (effect.kind !== "artifact.unlock" && effect.kind !== "artifact.revise") return;
    const { artifactId, unasked = [] } = effect;
    const isChanged = effect.kind === "artifact.revise";
    try {
      const earlier = (ended ?? await this.order.endedRequests()).filter((entry) => entry.seq < seq).map(endedBy);
      const paper = await this.ops.artifacts.store.getById(artifactId);
      for (const to of paper ? new Set(unasked.map((asked) => asked.by)) : []) {
        const asked = unasked.filter((one) => one.by === to);
        const ids = asked.map(({ id }) => id);
        // Locked again with ⌘Z, a request can go once more: that is told too.
        const times = earlier.filter((gone) => gone.some(({ id }) => ids.includes(id))).length;
        await this.write(paper!, { to, kind: "request-gone", seed: ["paper-request-gone", ...ids, ...(times ? [times] : [])], content: requestGoneText(paper!, asked, isChanged), askedAt: asked.at(-1)!.at });
      }
    } catch (error) {
      this.notTold(artifactId, messageOf(error));
    }
  }

  private async write({ id: artifactId, conversationId }: Pick<ArtifactRecord, "id" | "conversationId">, { to, kind, seed, content, askedAt }: Told): Promise<void> {
    const chat = await this.ops.chat(conversationId);
    const participantId = ((chat?.metadata?.participants ?? []) as ChatParticipant[]).find(({ handle }) => normalizeArtifactMember(handle) === to)?.id;
    if (!chat || !participantId) return;
    const sourceMessageId = askedAt && askedFor(chat, participantId, askedAt);
    const message: ChatMessage = {
      id: seededId(seed.join("\n")), role: "system", content, createdAt: this.now().toISOString(), status: "done",
      metadata: { paperNotice: { kind, participantId, artifactId }, askedParticipantIds: [participantId], hiddenFromTimeline: true, ...(sourceMessageId ? { sourceMessageId } : {}) }
    };
    const outcome = await this.ops.writeServerNotice(conversationId, message, participantId);
    if ("refused" in outcome && outcome.refused !== NOTICE_EXISTS && outcome.refused !== NOTICE_REMOVED) this.notTold(artifactId, `${artifactMemberLabel(to)}, ${kind}: ${outcome.refused}`);
  }

  private notTold(artifactId: string, reason: string): void {
    this.log("hub.papers.not-told", { artifactId, reason: reason.slice(0, 200) });
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The requests that went with an unlocking, or with the words the User changed herself. */
const endedBy = ({ effect }: HubFeedEntry): readonly LockedChangeAsked[] => (effect.kind === "artifact.unlock" || effect.kind === "artifact.revise" ? effect.unasked ?? [] : []);

/** What the turn in which the member asked was answering: it goes on with that, so its reply answers the same request and its task is at work. */
function askedFor({ messages }: Conversation, participantId: string, at: string): string | undefined {
  const turns = messages.filter((message) => message.role === "participant" && message.participantId === participantId && !isWaitingReply(message) && turnStartOf(message) <= at && turnSourceIds(message).length > 0);
  return turns.length ? turnSourceIds(turns.reduce((last, turn) => (turnStartOf(turn) > turnStartOf(last) ? turn : last)))[0] : undefined;
}
