import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { taskProjectName, type TaskBoard, type TaskLive, type TaskRecord } from "../../../../shared/tasks";
import type {
  ChatAppToolApprovalRequest, ChatAppToolApprovalScope, ChatClaudePlanDecision, ChatParticipant, ChatUserQuestionAnswers, Conversation
} from "../../../../shared/types";
import { ChatAppToolApprovalList } from "../../chat/chat-app-tool-approvals";
import { ChatChoiceCard } from "../../chat/chat-choice-card";
import { chatMessageCards } from "../../chat/chat-server-card";
import { IconButton } from "../../primitives";
import { taskCardKey, taskCards, type TaskCard } from "../task-cards-data";
import { TaskView } from "../task-view";
import { useTaskRecord } from "../use-tasks";

function chatParticipants(conversation: Conversation | undefined): ChatParticipant[] {
  const value = conversation?.metadata.participants;
  return Array.isArray(value) ? value as ChatParticipant[] : [];
}

/** Messages of a chat the drawer reads its cards from: the newest. */
const CHAT_WINDOW = 60;

/** The task's chat as its cards need it (the newest messages and what waits
 *  for the User), read again when tasks change and after an answer. */
function useTaskChat(conversationId: string | undefined): { conversation?: Conversation; reload: () => void } {
  const [conversation, setConversation] = useState<Conversation>();
  const asked = useRef(0);
  const reload = useCallback(() => {
    if (!conversationId) return;
    const seq = ++asked.current;
    void window.consensus.openConversation(conversationId, CHAT_WINDOW).then((result) => {
      if (asked.current === seq && result?.conversation.id === conversationId) setConversation(result.conversation);
    }, () => undefined);
  }, [conversationId]);
  useEffect(() => {
    setConversation(undefined);
    reload();
    return window.consensus?.onTasksUpdated?.(reload);
  }, [reload]);
  return { ...(conversation && conversation.id === conversationId ? { conversation } : {}), reload };
}

/** A task opened on the board (mockup v5, 06): the same view as in the
 *  chat's side panel, its assignee's cards answered here as in the chat;
 *  Open in chat brings the main window forward on it; a task without a chat
 *  is started in a new one. */
export const BoardDrawer = (props: {
  taskId: string;
  board: TaskBoard;
  live?: TaskLive;
  chatTitle?: string;
  starting: boolean;
  onStart: (task: TaskRecord) => void;
  onClose: () => void;
}): JSX.Element => {
  const { value: task, error, update, reload } = useTaskRecord(props.taskId);
  const conversationId = task?.conversationId;
  const assigneeId = task?.assignee?.participantId;
  const chat = useTaskChat(assigneeId && props.live?.state === "waiting" ? conversationId : undefined);
  const cards = useMemo(() => chat.conversation && assigneeId ? taskCards(chat.conversation, assigneeId, props.taskId) : [], [chat.conversation, assigneeId, props.taskId]);
  const openInChat = (at?: { messageId?: string; approvalId?: string }): void => {
    if (conversationId) void window.consensus.openTaskChat({ conversationId, ...at });
  };
  return (
    <aside className="tasks-board-drawer" aria-label="Task" data-testid="tasks-board-drawer">
      {/* Its chat, or its column while it has none (mockup v5, 04 and 06). */}
      <header className="tasks-board-drawer-head">
        {conversationId
          ? (
            <>
              <span className="task-label">Chat</span>
              <button type="button" className="message-link tasks-board-chat-link" onClick={() => openInChat()} data-testid="tasks-board-open-in-chat">
                {props.chatTitle || "Open in chat"}
              </button>
            </>
          )
          : task && <span className="task-label">{task.labels.column}</span>}
        <span className="grow" />
        <IconButton icon={XIcon} label="Close" tooltip="Close" onClick={props.onClose} />
      </header>
      <div className="tasks-board-drawer-body">
        {task ? (
          <TaskView
            task={task}
            board={props.board}
            live={props.live}
            update={update}
            reload={reload}
            cards={cards.length > 0 && conversationId
              ? <BoardTaskCards conversationId={conversationId} participants={chatParticipants(chat.conversation)} cards={cards} onAnswered={chat.reload} onOpenInChat={openInChat} />
              : undefined}
            {...(conversationId && assigneeId ? { onOpenSession: () => openInChat() } : {})}
            start={!conversationId || props.live?.state === "archived"
              ? (
                // A task without a chat, or whose chat went to the archive, starts in a new one.
                <div className="task-start">
                  <Button size="sm" onClick={() => props.onStart(task)} disabled={props.starting} data-testid="tasks-board-start">Start</Button>
                  <p className="task-muted">Opens a new chat in {taskProjectName(task.project)}; its main session takes the task and picks who does it.</p>
                </div>
              )
              : undefined}
          />
        ) : error ? <p className="task-error" role="alert">{error}</p> : null}
      </div>
    </aside>
  );
};

/** The cards themselves, answered through the same calls the chat makes. */
const BoardTaskCards = (props: {
  conversationId: string;
  participants: ChatParticipant[];
  cards: TaskCard[];
  onAnswered: () => void;
  onOpenInChat: (at: { messageId?: string; approvalId?: string }) => void;
}): JSX.Element => {
  const [submitting, setSubmitting] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string>();
  const run = async (id: string, send: () => Promise<unknown>): Promise<void> => {
    setSubmitting((current) => new Set(current).add(id));
    setError(undefined);
    try {
      await send();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSubmitting((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      props.onAnswered();
    }
  };
  const respond = (approvalId: string, approve: boolean, scope?: ChatAppToolApprovalScope, draftOverride?: ChatAppToolApprovalRequest,
    codexDecisionId?: string, planDecision?: ChatClaudePlanDecision, questionAnswers?: ChatUserQuestionAnswers): Promise<void> =>
    run(approvalId, () => window.consensus.respondToChatAppToolApproval({
      conversationId: props.conversationId, approvalId, approve, scope, draftOverride, codexDecisionId, planDecision, questionAnswers
    }));
  return (
    <div className="task-cards" data-testid="task-cards">
      {props.cards.map((card) => (
        <div className="task-card" key={taskCardKey(card)}>
          {card.kind === "approval" ? (
            <ChatAppToolApprovalList approvals={[card.approval]} participants={props.participants} savedParticipants={[]} roles={[]}
              submittingIds={submitting} embedded onRespond={respond} />
          ) : (
            <BoardChoice card={card} participants={props.participants} submitting={submitting.has(card.message.id)}
              onConfirm={(choiceId, response) => void run(card.message.id, () => window.consensus.respondToChatChoice({
                conversationId: props.conversationId, sourceMessageId: card.message.id, choiceId, ...response
              }))} />
          )}
          <button type="button" className="message-link task-card-open" data-testid="task-card-open-in-chat"
            onClick={() => props.onOpenInChat(card.kind === "message" ? { messageId: card.message.id } : { approvalId: card.approval.id })}>
            Open in chat
          </button>
        </div>
      ))}
      {error && <p className="task-error" role="alert">{error}</p>}
    </div>
  );
};

/** A choice the assignee asked: the chat's card; a question about members it
 *  mentioned is answered in the chat. */
const BoardChoice = (props: {
  card: Extract<TaskCard, { kind: "message" }>;
  participants: ChatParticipant[];
  submitting: boolean;
  onConfirm: (choiceId: string, response: { cancel?: boolean; selectedOptionId?: string; customAnswer?: string; note?: string }) => void;
}): JSX.Element => {
  const { choice } = chatMessageCards(props.card.message);
  if (!choice || choice.status !== "pending") {
    return <p className="task-muted">It asks whether to bring in the members it mentioned.</p>;
  }
  return <ChatChoiceCard choice={choice} requesterLabel={`@${props.participants.find((member) => member.id === props.card.message.participantId)?.handle ?? "agent"}`} submitting={props.submitting}
    onConfirm={(response) => props.onConfirm(choice.id, response)} />;
};
