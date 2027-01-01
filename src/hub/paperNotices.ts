import { normalizeArtifactMember } from "../shared/artifacts";
import { APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_REQUEST_CHANGE_TOOL, APP_ARTIFACT_REVISE_TOOL } from "../shared/appMcpToolContracts/toolNames";
import type { HubFeedEntry } from "../shared/hubOps";
import { turnSourceIds } from "../shared/taskCards";
import { turnStartOf } from "../shared/timelineBottom";
import type { ChatMessage, ChatParticipant, Conversation, LockedChangeAsked } from "../shared/types";
import { isWaitingReply } from "../shared/waitingMessages";
import type { HubOpsStore } from "../main/services/hubOpsStore";
import { NOTICE_EXISTS, NOTICE_REMOVED } from "./hubOps/constants";
import type { HubOps } from "./hubOps";
import { seededId } from "./seededId";

/** How much of a wording the member asked for is repeated to it. */
const WORDING_SHOWN = 600;

/** Tells a member at once that the User unlocked text it asked to change, or changed it herself, and its
 *  request is gone with that (shared/paperNotices.ts), on whatever device it runs. */
export class PaperNotices {
  constructor(
    private readonly ops: Pick<HubOps, "chat" | "writeServerNotice" | "artifacts">,
    private readonly order: Pick<HubOpsStore, "endedRequests">,
    private readonly log: (event: string, payload: Record<string, unknown>) => void,
    private readonly now: () => Date = () => new Date()
  ) {}

  /** Once at the server's start: what a stop right after that left untold. A member is told once. */
  async reconcile(): Promise<void> {
    const entries = await this.order.endedRequests().catch((error: unknown) => {
      this.log("hub.papers.ended-requests-unread", { message: error instanceof Error ? error.message : String(error) });
      return [];
    });
    for (const entry of entries) await this.tell(entry, entries);
  }

  /** Follows what the server accepted. */
  async applied(entry: HubFeedEntry): Promise<void> {
    if (endedBy(entry).length) await this.tell(entry);
  }

  private async tell({ seq, conversationId, effect }: HubFeedEntry, ended?: readonly HubFeedEntry[]): Promise<void> {
    if (effect.kind !== "artifact.unlock" && effect.kind !== "artifact.revise") return;
    const { artifactId, unasked = [] } = effect;
    const isChanged = effect.kind === "artifact.revise";
    try {
      const earlier = (ended ?? await this.order.endedRequests()).filter((entry) => entry.seq < seq).map(endedBy);
      const [chat, paper] = [await this.ops.chat(conversationId), await this.ops.artifacts.store.getById(artifactId)];
      const members = (chat?.metadata?.participants ?? []) as ChatParticipant[];
      for (const by of new Set(unasked.map((asked) => asked.by))) {
        const participantId = members.find(({ handle }) => normalizeArtifactMember(handle) === by)?.id;
        if (!chat || !paper || !participantId) continue;
        const asked = unasked.filter((one) => one.by === by);
        const sourceMessageId = askedFor(chat, participantId, asked.at(-1)!.at);
        const ids = asked.map(({ id }) => id);
        // Locked again with ⌘Z, a request can go once more: that is told too.
        const times = earlier.filter((gone) => gone.some(({ id }) => ids.includes(id))).length;
        const message: ChatMessage = {
          id: seededId(["paper-request-gone", ...ids, ...(times ? [times] : [])].join("\n")), role: "system", content: requestGoneText(paper, asked, isChanged),
          createdAt: this.now().toISOString(), status: "done",
          metadata: { paperNotice: { kind: "request-gone", participantId, artifactId }, askedParticipantIds: [participantId], hiddenFromTimeline: true, ...(sourceMessageId ? { sourceMessageId } : {}) }
        };
        const outcome = await this.ops.writeServerNotice(conversationId, message, participantId);
        if ("refused" in outcome && outcome.refused !== NOTICE_EXISTS && outcome.refused !== NOTICE_REMOVED) this.notTold(artifactId, outcome.refused);
      }
    } catch (error) {
      this.notTold(artifactId, error instanceof Error ? error.message : String(error));
    }
  }

  private notTold(artifactId: string, reason: string): void {
    this.log("hub.papers.request-gone-not-told", { artifactId, reason: reason.slice(0, 200) });
  }
}

/** The requests that went with an unlocking, or with the words the User changed herself. */
const endedBy = ({ effect }: HubFeedEntry): readonly LockedChangeAsked[] => (effect.kind === "artifact.unlock" || effect.kind === "artifact.revise" ? effect.unasked ?? [] : []);

/** What the turn in which the member asked was answering: it goes on with that, so its reply answers the same request and its task is at work. */
function askedFor({ messages }: Conversation, participantId: string, at: string): string | undefined {
  const turns = messages.filter((message) => message.role === "participant" && message.participantId === participantId && !isWaitingReply(message) && turnStartOf(message) <= at && turnSourceIds(message).length > 0);
  return turns.length ? turnSourceIds(turns.reduce((last, turn) => (turnStartOf(turn) > turnStartOf(last) ? turn : last)))[0] : undefined;
}

const wording = (text: string): string => `"""\n${text.length > WORDING_SHOWN ? `${text.slice(0, WORDING_SHOWN)}...` : text}\n"""`;

/** It holds however late it is read: where the text stands now is in the paper. */
function requestGoneText(paper: { id: string; name: string }, asked: readonly LockedChangeAsked[], isChanged: boolean): string {
  const what = asked.some(({ from }) => from !== undefined) ? "change" : "wording";
  const went = `went with ${isChanged ? "the words she changed" : "the lock"}`;
  const gone = asked.length > 1 ? `Your requests ${went} and need no answer any more. They asked for these ${what}s:`
    : `Your request ${went} and needs no answer any more. It asked for this ${what}:`;
  return [
    `User ${isChanged ? "herself changed locked" : "unlocked"} text in the paper "${paper.name}" (artifactId ${paper.id}) that you had asked her to change with ${APP_ARTIFACT_REQUEST_CHANGE_TOOL}. ${gone}`,
    ...asked.map(({ from, to }) => (from === undefined ? wording(to) : `${wording(from)}\n${to ? `to become\n${wording(to)}` : "to be taken out"}`)),
    isChanged ? `Read the paper with ${APP_ARTIFACT_READ_TOOL} now: the text reads as she wrote it, and what she locked stays locked. If it still has to change, ask for that with ${APP_ARTIFACT_REQUEST_CHANGE_TOOL}.`
      : `Read the paper with ${APP_ARTIFACT_READ_TOOL} now: lockedText names what is still locked, and everything else is open. Make the changes you wanted in the open text yourself with ${APP_ARTIFACT_REVISE_TOOL}. ` +
      `If text that is still locked has to change too, ask for that text again with ${APP_ARTIFACT_REQUEST_CHANGE_TOOL}.`
  ].join("\n\n");
}
