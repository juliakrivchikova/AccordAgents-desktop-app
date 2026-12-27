import { randomUUID } from "node:crypto";
import { type AgentsAfterRestart, type CutMember, normalizeAgentsAfterRestart } from "../../../../shared/cutMembers";
import { participantRequestVisibleRootId } from "../../../../shared/chatParticipantRequestThreads";
import { mainSessionParticipantId } from "../../../../shared/mainSession";
import { sessionsViewLabel, sessionsViewNamesOf } from "../../../../shared/sessionsViewText";
import { isTakeableMessage } from "../../../../shared/waitingMessages";
import type { ChatMessage, ChatParticipant, ChatParticipantRequestBatch, Conversation } from "../../../../shared/types";
import { repliesOfRun } from "../compaction/compactionText";
import { chatParticipants } from "../members/identity";
import { delegationTurnGroup } from "../requests/delegationGroups";
import { servedRequestId } from "../requests/requestAnswers";
import { participantRequestResumeDepth } from "../requests/requestRecords";
import { removeReply } from "../store/mergeStoredChat";
import { createChatMessage } from "../store/messages";
import { type MemberWakeTurn, runMemberWake } from "../turns/memberWakes";
import { emitChatRunFailure } from "../turns/replyMessages";
import { type CutTurn, cutTurnsOf, type CutWork, goOnAfterRestartText } from "./cutTurns";
import { INTERRUPTED_REPLY_TEXT } from "./interruptions";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** How many times in a row "Restart them" has a member go on with the same
 *  work by itself: work that ends the app each time asks the User instead. */
const MAX_TIMES_BY_ITSELF = 3;

/** How long turns a cancelled quit cut may take to end (their processes are
 *  closed; their ends come seconds later). */
const CUT_RUNS_END_MS = 15_000;

interface CutMemberWork {
  work: CutWork;
  conversation: Conversation;
  participant: ChatParticipant;
  turns: CutTurn[];
}

/**
 * Members whose work the app's last end cut (a quit, an update's restart, a
 * crash), and what becomes of them (the User, 2026-12-27): she is asked as the
 * app opens, or her remembered choice is done at once (Settings → General).
 * Only members of this computer: one on a machine works on while the app is
 * closed.
 */
export class CutMembers {
  /** The members' tools and the server's link are up, and what is not asked is done. */
  private ready: Promise<void>;
  private becomeReady!: () => void;
  /** One decision at a time. */
  private deciding: Promise<unknown> = Promise.resolve();
  /** The messages members had not been given, until the turns that give them
   *  now have ended: by run. */
  private readonly giving = new Map<string, { conversationId: string; participantId: string; messageId: string }>();

  constructor(
    private readonly chat: Pick<
      ChatModules,
      "activeRuns" | "appQuit" | "host" | "participantBatch" | "participantRequests" | "pendingReplies" | "promptContext" | "store" | "turnQueue" | "workingMembers"
    >,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "onReviewProgress" | "settings">
  ) {
    this.ready = new Promise((resolve) => { this.becomeReady = resolve; });
  }

  /** The app runs, or runs on after an end that did not happen: a remembered
   *  choice is done now. */
  async appRuns(): Promise<void> {
    this.chat.workingMembers.release();
    try {
      await this.cutRunsEnded();
      const choice = await this.choice();
      if (choice === "never") await this.decide(async () => []);
      // What nobody can go on with is not kept.
      if (choice === "ask") await this.decide(async () => [], true);
      if (choice === "always") await this.decide(async (members) => members.filter(goesOnByItself), true);
    } catch (error) {
      this.logError("start", error);
    } finally {
      this.becomeReady();
    }
  }

  /** Whom the User is asked about: once the app runs, until she answers. */
  async offered(): Promise<CutMember[]> {
    await this.ready;
    return (await this.members()).map(({ conversation, participant }) => cutMemberOf(conversation, participant));
  }

  /** Her answer for everyone offered. Returns the members that could not go
   *  on: asked about again at the next start. */
  async answer(restart: boolean): Promise<CutMember[]> {
    const failed = await this.decide(async (members) => restart ? members : []);
    return failed.map(({ conversation, participant }) => cutMemberOf(conversation, participant));
  }

  /** What a requester resumed with its members' answers reads about those
   *  the app's end cut: asked about, or going on already. The chat's members
   *  are looked up before its run is locked. */
  async notesFor(conversationId: string): Promise<(conversation: Conversation, group: ReadonlyArray<{ message: ChatMessage; batch: ChatParticipantRequestBatch }>) => string | undefined> {
    const cut = (await this.members(conversationId).catch(() => []));
    const choice = cut.length > 0 ? await this.choice() : "never";
    return (conversation, group) => {
      const interrupted = group.flatMap(({ message, batch }) => batch.items.flatMap((item) => item.status === "interrupted" ? [{ requestId: message.id, item }] : []));
      const goingOn = interrupted.filter(({ requestId, item: { targetParticipantId: id } }) => (choice === "always" && cut.some((member) => member.participant.id === id && goesOnByItself(member))) ||
        conversation.messages.some((message) => message.metadata?.goesOnAfterRestart?.participantId === id && servedRequestId(conversation, message, id) === requestId));
      const asked = choice === "never" ? [] : interrupted.filter((entry) => !goingOn.includes(entry) && cut.some((member) => member.participant.id === entry.item.targetParticipantId));
      const names = (entries: typeof interrupted) => [...new Set(entries.map(({ item }) => `@${item.targetHandle}`))].join(", ");
      const notes = [
        ...(goingOn.length > 0 ? [`A restart of the app cut ${names(goingOn)} short. The app has them go on by themselves, and their answers reach you: do not give them that work again.`] : []),
        ...(asked.length > 0 ? [`A restart of the app cut ${names(asked)} short, and the app asks User whether they go on. If she says yes, they do so by themselves and their answers reach you; if she leaves them stopped, nothing more comes and she tells you what she wants instead. Do not give that work again or do it yourself unless she asks.`] : [])
      ];
      return notes.length > 0 ? notes.join("\n") : undefined;
    };
  }

  /** Messages a turn of the member's own gives it now or next: no other turn
   *  gives them as chat it has not seen (messagesOfOwnTurns). */
  givenNext(conversationId: string, participantId: string): string[] {
    return [...this.giving.values()].filter((given) => given.conversationId === conversationId && given.participantId === participantId).map((given) => given.messageId);
  }

  private async choice(): Promise<AgentsAfterRestart> {
    return normalizeAgentsAfterRestart((await this.deps.settings.getPublicSettings()).agentsAfterRestart);
  }

  /** `keepRest`: those not chosen to go on are still asked about. */
  private decide(goingOn: (members: CutMemberWork[]) => Promise<CutMemberWork[]>, keepRest = false): Promise<CutMemberWork[]> {
    const decision = this.deciding.catch(() => undefined).then(async () => {
      const work = await this.chat.workingMembers.cutWork();
      const members = await this.members();
      const chosen = await goingOn(members);
      const failed: CutMemberWork[] = [];
      const placed: Array<Promise<void>> = [];
      for (const member of chosen) {
        const others = chosen.filter((other) => other !== member && other.conversation.id === member.conversation.id).map((other) => other.participant.handle);
        const starts: Array<() => Promise<void>> = [];
        for (const turn of member.turns) {
          const start = await this.goOn(member, turn, others);
          if (start) starts.push(start);
          else failed.push(member);
          if (!start) break;
        }
        placed.push(inOrder(starts));
      }
      // Kept until every turn is started: an end of the app before that
      // leaves the others to the next start.
      await Promise.all(placed);
      // One that could not go on is asked about again.
      const rest = new Set((keepRest ? members.filter((member) => !chosen.includes(member)) : []).concat(failed).map((member) => member.work));
      await this.chat.workingMembers.decided(work.filter((item) => !rest.has(item)));
      if (work.length > 0) {
        void this.deps.debugLogs.write("chat.cut-members.decided", { cut: work.length, offered: members.length, goingOn: chosen.length, failed: failed.length, asked: rest.size });
      }
      return failed;
    });
    this.deciding = decision;
    return decision;
  }

  private async members(conversationId?: string): Promise<CutMemberWork[]> {
    const members: CutMemberWork[] = [];
    for (const work of await this.chat.workingMembers.cutWork()) {
      if (conversationId && work.conversationId !== conversationId) continue;
      // Read as the app reads a chat first: replies the end left running are closed.
      const conversation = await this.chat.store.requireChat(work.conversationId).catch(() => undefined);
      const participant = conversation && chatParticipants(conversation).find((item) => item.id === work.participantId);
      if (!conversation || conversation.metadata.archived === true || !participant || !this.chat.host.runsHere(participant)) continue;
      const turns = cutTurnsOf(conversation, work);
      if (turns.length > 0) members.push({ work, conversation, participant, turns });
    }
    return members;
  }

  /** Says in the chat that the member goes on. Returns what starts its turn
   *  (resolved once the member works, so what it is given next waits as
   *  messages to a member at work do), or nothing when it could not be. */
  private async goOn({ work, participant }: CutMemberWork, turn: CutTurn, others: readonly string[]): Promise<(() => Promise<void>) | undefined> {
    const runId = randomUUID();
    try {
      const conversation = await this.chat.store.requireChat(work.conversationId);
      const { source } = turn;
      const requestId = servedRequestId(conversation, source, participant.id);
      const request = requestId ? conversation.messages.find((message) => message.id === requestId) : undefined;
      const batch = request?.metadata?.participantRequest;
      const chatThreadRootId = request ? participantRequestVisibleRootId(conversation.messages, request) : source?.metadata?.chatThreadRootId;
      // A message it had not been given goes to it as it would have.
      const given = turn.kind === "waiting" ? source : undefined;
      const asSent = given && isTakeableMessage(given, participant.id);
      const line = await this.chat.store.withChatMutation(conversation, async (): Promise<ChatMessage> => {
        // Its queue again, as it was: no word of a reply that never began.
        if (asSent) for (const id of repliesNeverBegun(conversation, participant.id, turn.runIds)) removeReply(conversation, id, "error");
        const added = createChatMessage("system", goOnAfterRestartText(participant.handle, turn.kind, others), undefined, {
          ...(source ? { threadId: source.metadata?.threadId ?? source.id, parentMessageId: source.id, chatThreadRootId, sourceMessageId: source.id } : {}),
          goesOnAfterRestart: { participantId: participant.id, runId, cutRunIds: turn.runIds, times: turn.times + 1 }
        });
        conversation.messages.push(added);
        conversation.updatedAt = new Date().toISOString();
        await this.chat.store.saveConversation(conversation);
        return added;
      });
      void this.deps.debugLogs.write("chat.cut-members.goes-on", { conversationId: work.conversationId, participantId: participant.id, runId, kind: turn.kind, cutRunIds: turn.runIds, times: turn.times + 1 });
      if (given) this.giving.set(runId, { conversationId: work.conversationId, participantId: participant.id, messageId: given.id });
      return async () => {
        // What is given next reaches a Claude Code member's live CLI after this.
        const writeGate = participant.kind === "claude-code" && !asSent ? this.chat.promptContext.openMessageWriteGate(work.conversationId, participant.id) : undefined;
        let ended = false;
        await new Promise<void>((placed) => {
          const run = asSent ? this.sendAgain(conversation, participant, given, runId, placed) : runMemberWake(this.chat, this.deps, conversation, participant,
            given ? { ...given, metadata: { ...given.metadata, chatThreadRootId } } : line, {
              runId,
              onPlaced: placed,
              ...(writeGate ? { writeGate } : {}),
              ...(given ? notGivenYet(conversation, participant, given) : {}),
              ...(batch ? { participantRequestDepth: participantRequestResumeDepth(batch, participant.id), participantRequestBatchId: batch.id, chainRootId: batch.chainRootId } : {})
            });
          void run.catch((error) => this.logError("turn", error, work)).finally(() => {
            ended = true;
            writeGate?.markWritten();
            this.giving.delete(runId);
            placed();
          });
        });
        while (!ended && this.chat.turnQueue.memberActivity(work.conversationId, participant.id).running === "none") await new Promise((resolve) => setTimeout(resolve, 20));
      };
    } catch (error) {
      this.logError("go-on", error, work);
      return undefined;
    }
  }

  /** The User's message (a scheduled task's, a notice) to the member, sent
   *  again as it was. */
  private async sendAgain(conversation: Conversation, participant: ChatParticipant, message: ChatMessage, runId: string, placed: () => void): Promise<void> {
    const warnings: string[] = [];
    try {
      await this.chat.participantBatch.runParticipantBatch(conversation, [participant], message, runId, undefined, this.deps.onReviewProgress, warnings, {
        targetRunIds: new Map([[participant.id, runId]]), onTurnPlaced: placed, ownServerTurn: true
      });
    } catch (error) {
      if (!this.chat.appQuit.quitting) emitChatRunFailure(runId, this.deps.onReviewProgress, error);
      throw error;
    } finally {
      if (warnings.length > 0) await this.chat.store.appendConversationWarnings(conversation, warnings).catch(() => undefined);
    }
  }

  private async cutRunsEnded(): Promise<void> {
    const runs = new Set((await this.chat.workingMembers.cutWork()).flatMap((work) => work.runs.map((run) => run.runId)));
    const deadline = Date.now() + CUT_RUNS_END_MS;
    while ([...runs].some((runId) => this.chat.activeRuns.chatRunMeta.has(runId)) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  }

  private logError(step: string, error: unknown, work?: CutWork): void {
    void this.deps.debugLogs.write("chat.cut-members.error", {
      step, ...(work ? { conversationId: work.conversationId, participantId: work.participantId } : {}), message: error instanceof Error ? error.message : String(error)
    });
  }
}

function goesOnByItself(member: CutMemberWork): boolean {
  return member.turns.every((turn) => turn.times < MAX_TIMES_BY_ITSELF);
}

/** One after another: a member gets its messages in the order they were sent. */
async function inOrder(starts: ReadonlyArray<() => Promise<void>>): Promise<void> {
  for (const start of starts) await start();
}

function repliesNeverBegun(conversation: Conversation, participantId: string, runIds: readonly string[]): string[] {
  return runIds.flatMap((runId) => repliesOfRun(conversation, participantId, runId)).filter((reply) => reply.content.trim() === INTERRUPTED_REPLY_TEXT).map((reply) => reply.id);
}

/** How a turn starts with the message itself: a turn of its own on the
 *  server, where the message's first one was ended, and, resumed with the
 *  answers to requests of its own, with those answers. */
function notGivenYet(conversation: Conversation, participant: ChatParticipant, trigger: ChatMessage): MemberWakeTurn {
  const asked = trigger.role === "system" ? conversation.messages.find((message) => message.id === trigger.metadata?.sourceMessageId) : undefined;
  const batch = asked?.metadata?.participantRequest;
  const answers = asked && batch?.requesterParticipantId === participant.id
    ? delegationTurnGroup(conversation, asked, batch).flatMap((entry) => entry.batch.items.flatMap((item) => [...item.earlierReplyMessageIds ?? [], ...(item.replyMessageId ? [item.replyMessageId] : [])]))
    : [];
  return { continuation: trigger.role === "system", ownServerTurn: true, ...(answers.length > 0 ? { extraPromptContextMessageIds: answers } : {}) };
}

function cutMemberOf(conversation: Conversation, participant: ChatParticipant): CutMember {
  const names = sessionsViewNamesOf(conversation);
  const main = participant.id === mainSessionParticipantId(conversation.metadata);
  const name = names ? (main ? undefined : sessionsViewLabel(participant.handle, names)) : `@${participant.handle}`;
  return { conversationId: conversation.id, participantId: participant.id, kind: participant.kind, ...(name ? { name } : {}), chatTitle: conversation.title };
}
