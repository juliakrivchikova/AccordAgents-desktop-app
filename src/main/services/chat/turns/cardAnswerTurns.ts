import { mainSessionParticipantId } from "../../../../shared/mainSession";
import { RequestIndex } from "../../../../shared/taskLive";
import type { ChatMessage, ChatParticipant, Conversation } from "../../../../shared/types";
import { runIdBase } from "../compaction/selfCompactionMarks";
import { memberDeliveryWay, participantTurnMode, postJoinsRunningTurn } from "../members/roleRuntime";
import { taskCardAnswerTo } from "../requests/taskCardRequests";

/** Answers remembered (decided once each), at most. */
const DECIDED_MAX = 500;

/**
 * Where an answer to a card that blocks a member's task goes (the User,
 * 2026-12-26): into the member's running turn when that turn is on the task
 * or raised the card, as a message typed into its CLI mid-turn, whatever the
 * CLI; after the turn when the member is at something else, as the task waits
 * until the member takes it up. Nothing is ever cut for it.
 */
export class CardAnswerTurns {
  /** Decided as the message takes its place: the turn it joins may end before it begins. */
  private readonly decided = new Map<string, boolean>();

  constructor(private readonly runningRuns: (conversationId: string, participantId: string) => readonly string[]) {}

  /** Whether a message the server wrote for the member goes into its running turn at once. */
  joins(conversation: Conversation, participant: ChatParticipant, trigger: ChatMessage): boolean {
    return postJoinsRunningTurn(participant, trigger) || (memberDeliveryWay(participant) === "into-running-turn" && this.onItsTask(conversation, participant, trigger));
  }

  /** participantTurnMode, for such an answer too. */
  mode(conversation: Conversation, participant: ChatParticipant, trigger: ChatMessage): "exclusive" | "shared" {
    return participant.kind === "claude-code" && this.onItsTask(conversation, participant, trigger)
      ? "shared" : participantTurnMode(participant, trigger, mainSessionParticipantId(conversation.metadata) ?? "");
  }

  private onItsTask(conversation: Conversation, participant: ChatParticipant, trigger: ChatMessage): boolean {
    const answer = taskCardAnswerTo(trigger, participant.id);
    if (!answer) return false;
    const known = this.decided.get(trigger.id);
    if (known !== undefined) return known;
    const running = new Set(this.runningRuns(conversation.id, participant.id));
    const asking = answer.runId ? runIdBase(answer.runId) : undefined;
    const requests = new RequestIndex(conversation.messages);
    const onIt = conversation.messages.some((message) => {
      const runId = message.role === "participant" && message.participantId === participant.id ? message.metadata?.runId : undefined;
      return typeof runId === "string" && running.has(runId) && (runIdBase(runId) === asking || requests.ofReply(message).includes(answer.taskId));
    });
    this.decided.set(trigger.id, onIt);
    if (this.decided.size > DECIDED_MAX) this.decided.delete(this.decided.keys().next().value as string);
    return onIt;
  }
}
