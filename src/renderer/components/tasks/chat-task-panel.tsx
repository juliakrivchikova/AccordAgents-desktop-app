import { useContext, useMemo } from "react";
import { ArrowLeftIcon, ArrowUpRightIcon, XIcon } from "@phosphor-icons/react";

import type { TaskBoard, TaskLive } from "../../../shared/tasks";
import type { ChatParticipant, Conversation } from "../../../shared/types";
import { useFocusChatMessage } from "../content/markdown-text";
import { ChatAppToolApprovalList } from "../chat/chat-app-tool-approvals";
import { ChatMessageItem } from "../chat/chat-message-item";
import { panelMessageProps, type ChatPanelMessageContext } from "../chat/chat-panel-message-props";
import { IconButton } from "../primitives";
import { ApprovalLinkContext } from "./task-card-links";
import { taskCardKey, taskCards } from "./task-cards-data";
import { TaskView } from "./task-view";
import { useTaskRecord } from "./use-tasks";

export interface ChatTaskPanelProps {
  taskId: string;
  board?: TaskBoard;
  live?: TaskLive;
  conversation: Conversation;
  participants: ChatParticipant[];
  messageContext: ChatPanelMessageContext;
  onBack: () => void;
  onClose: () => void;
  onOpenMember: (participantId: string) => void;
  /** The board, at this task. */
  onOpenOnBoard?: () => void;
}

/** A task of the open chat in its side panel (mockup v5, 02): the task with
 *  the cards its assignee waits on, the same cards as in the chat and
 *  answered the same way, each with "Open in chat". */
export const ChatTaskPanel = (props: ChatTaskPanelProps): JSX.Element => {
  const { value: task, error, update } = useTaskRecord(props.taskId);
  const board = props.board;
  const assigneeId = task?.conversationId === props.conversation.id ? task.assignee?.participantId : undefined;
  const assignees = useMemo(() => props.participants.map((member) => ({ id: member.id, handle: member.handle })), [props.participants]);
  const memberHere = assigneeId ? props.participants.some((member) => member.id === assigneeId) : false;
  return (
    <section className="chat-thread-panel chat-task-panel" aria-label="Task" data-testid="chat-task-panel">
      <header className="thread-panel-head chat-thread-head chat-member-session-head" data-titlebar>
        <div>
          <IconButton icon={ArrowLeftIcon} label="Back to tasks" tooltip="Back to tasks" data-testid="chat-task-back" onClick={props.onBack} />
          <h2 className="chat-task-panel-crumb">Tasks</h2>
        </div>
        <div className="thread-panel-actions">
          {props.onOpenOnBoard && (
            <button type="button" className="message-link chat-tasks-board-link" onClick={props.onOpenOnBoard}>
              Open on the board<ArrowUpRightIcon size={11} aria-hidden="true" />
            </button>
          )}
          <IconButton icon={XIcon} label="Close" tooltip="Close" onClick={props.onClose} />
        </div>
      </header>
      <div className="chat-thread-body chat-task-panel-body">
        {task && board ? (
          <TaskView
            task={task}
            board={board}
            live={props.live}
            update={update}
            assignees={task.conversationId === props.conversation.id ? assignees : undefined}
            cards={assigneeId ? <ChatTaskCards conversation={props.conversation} assigneeId={assigneeId} taskId={props.taskId} messageContext={props.messageContext} /> : undefined}
            {...(assigneeId && memberHere ? { onOpenSession: () => props.onOpenMember(assigneeId) } : {})}
          />
        ) : error ? (
          <p className="chat-members-empty" role="alert">{error}</p>
        ) : null}
      </div>
    </section>
  );
};

/** The assignee's cards that wait for the User, oldest first, stacked: its
 *  choices and mention questions (with the words they came with) and its
 *  pending requests (questions, permissions). Marked as copies, so a jump
 *  to a card marks the chat's own. */
const ChatTaskCards = (props: { conversation: Conversation; assigneeId: string; taskId: string; messageContext: ChatPanelMessageContext }): JSX.Element | null => {
  const focusMessage = useFocusChatMessage();
  const focusApproval = useContext(ApprovalLinkContext);
  const { conversation, assigneeId, taskId, messageContext } = props;
  const cards = useMemo(() => taskCards(conversation, assigneeId, taskId), [conversation, assigneeId, taskId]);
  if (cards.length === 0) return null;
  return (
    <div className="task-cards" data-card-copy data-testid="task-cards">
      {cards.map((card) => (
        <div className="task-card" key={taskCardKey(card)}>
          {card.kind === "message"
            ? <ChatMessageItem {...panelMessageProps(messageContext, card.message)} />
            : (
              <ChatAppToolApprovalList
                approvals={[card.approval]}
                participants={messageContext.participants}
                savedParticipants={messageContext.settings.chatParticipantConfigs}
                cliProviderHosts={messageContext.settings.cliProviderHosts}
                roles={messageContext.settings.chatRoleConfigs}
                submittingIds={messageContext.submittingApprovalIds}
                embedded
                onRespond={messageContext.onRespondToAppToolApproval}
              />
            )}
          <button
            type="button"
            className="message-link task-card-open"
            data-testid="task-card-open-in-chat"
            onClick={() => card.kind === "message" ? focusMessage(card.message.id) : focusApproval?.(card.approval.id)}
          >
            Open in chat
          </button>
        </div>
      ))}
    </div>
  );
};
