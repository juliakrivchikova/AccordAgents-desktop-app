import { useContext, useMemo } from "react";
import { KanbanIcon, XIcon } from "@phosphor-icons/react";

import { mainSessionParticipantId } from "../../../shared/mainSession";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { TaskBoard, TaskLive } from "../../../shared/tasks";
import type { ChatParticipant, Conversation } from "../../../shared/types";
import { PaperLinks } from "../artifacts/open-paper";
import { useFocusChatMessage } from "../content/markdown-text";
import type { ChatPanelMessageContext } from "../chat/chat-panel-message-props";
import { IconButton, PanelBackButton } from "../primitives";
import { ApprovalLinkContext } from "./task-card-links";
import { cardsUnder, taskCardMember, taskCards, taskWaits, type TaskWaits } from "./task-cards-data";
import { TaskView } from "./task-view";
import { usePapersNow } from "./task-papers";
import { TaskWaitCards } from "./task-wait-cards";
import { useTaskRecord } from "./use-tasks";

export interface ChatTaskPanelProps {
  taskId: string;
  board?: TaskBoard;
  live?: TaskLive;
  /** A member's state on the task, when its work is split. */
  memberLive?: (participantId: string) => TaskLive | undefined;
  conversation: Conversation;
  participants: ChatParticipant[];
  messageContext: ChatPanelMessageContext;
  onBack?: () => void;
  onClose: () => void;
  onOpenMember: (participantId: string) => void;
  /** The board, at this task. */
  onOpenOnBoard?: () => void;
}

/** A task of the open chat in its side panel (mockup v5, 02): the task with
 *  the cards its assignee waits on, or under each member of a split task its
 *  own, answered here as in the chat, each with "Open in chat"; its fields with no value are left out. */
export const ChatTaskPanel = (props: ChatTaskPanelProps): JSX.Element => {
  useLocale();
  const { value: task, error, update, rewrite, reload } = useTaskRecord(props.taskId);
  const board = props.board;
  const assigneeId = task?.conversationId === props.conversation.id ? task.assignee?.participantId : undefined;
  const assignees = useMemo(() => props.participants.map((member) => ({ id: member.id, handle: member.handle })), [props.participants]);
  const memberHere = assigneeId ? props.participants.some((member) => member.id === assigneeId) : false;
  // The main session's session is this chat: no way into it from here.
  const mainId = mainSessionParticipantId(props.conversation.metadata);
  // A split task waits on its members' cards; the main session leading it
  // asks the User in the chat itself.
  const members = task?.conversationId === props.conversation.id ? task.members : undefined;
  const waitingOn = useMemo(() => members?.length ? members.map((member) => member.participantId) : assigneeId ? [assigneeId] : [],
    [members, assigneeId]);
  const papersNow = usePapersNow(task?.papers);
  const cards = useMemo(() => taskCards(props.conversation, waitingOn, props.taskId), [props.conversation, waitingOn, props.taskId]);
  /** What waits for the User under one who works on the task; nothing when nothing does. */
  const held = (participantId: string): JSX.Element | undefined => {
    const own = cardsUnder(cards, members, participantId);
    const waits = taskWaits(own, props.conversation, task?.papers, papersNow, cards.filter((card) => !own.includes(card)));
    return waits.papers.length + waits.cards.length > 0 ? <ChatTaskCards waits={waits} mainSessionId={mainId} messageContext={props.messageContext} /> : undefined;
  };
  const here = useMemo(() => new Map(props.participants.map((member) => [member.id, member.kind])), [props.participants]);
  return (
    <section className="chat-thread-panel chat-task-panel" aria-label={t("Task")} data-testid="chat-task-panel">
      <header className="thread-panel-head chat-thread-head chat-member-session-head" data-titlebar>
        <div>
          <PanelBackButton onBack={props.onBack} />
          <span className="chat-task-panel-crumb">{t("Tasks")}</span>
        </div>
        <div className="thread-panel-actions">
          {/* The board's icon, as in the Tasks heading (the User, 2026-12-03: no blue link). */}
          {props.onOpenOnBoard && (
            <IconButton icon={KanbanIcon} label={t("Open on the board")} tooltip={t("Open on the board")} onClick={props.onOpenOnBoard} data-testid="chat-task-open-on-board" />
          )}
          <IconButton icon={XIcon} label={t("Close")} tooltip={t("Close")} onClick={props.onClose} />
        </div>
      </header>
      <div className="chat-thread-body chat-task-panel-body">
        {task && board ? (
          <PaperLinks>
            <TaskView
              task={task}
              board={board}
              live={props.live}
              update={update}
              rewrite={rewrite}
              reload={reload}
              shownChatId={props.conversation.id}
              assignees={task.conversationId === props.conversation.id ? assignees : undefined}
              cards={assigneeId ? held(assigneeId) : undefined}
              papersNow={papersNow}
              {...(assigneeId && memberHere && assigneeId !== mainId ? { onOpenSession: () => props.onOpenMember(assigneeId) } : {})}
              members={{
                liveOf: (participantId) => props.memberLive?.(participantId),
                kindOf: (participantId) => here.get(participantId),
                onOpenMember: (participantId) => { if (here.has(participantId)) props.onOpenMember(participantId); },
                held
              }}
            />
          </PaperLinks>
        ) : error ? (
          <p className="chat-members-empty" role="alert">{tMessage(error)}</p>
        ) : null}
      </div>
    </section>
  );
};

/** Cards that wait for the User, oldest first, answered
 *  through the chat's own handlers; Open in chat marks the chat's card. */
const ChatTaskCards = (props: { waits: TaskWaits; mainSessionId: string | undefined; messageContext: ChatPanelMessageContext }): JSX.Element => {
  const focusMessage = useFocusChatMessage();
  const focusApproval = useContext(ApprovalLinkContext);
  const { messageContext: context } = props;
  const submitting = useMemo(() => new Set([...context.submittingApprovalIds, ...context.submittingChoiceIds]),
    [context.submittingApprovalIds, context.submittingChoiceIds]);
  return (
    <TaskWaitCards
      waits={props.waits}
      participants={context.participants}
      savedParticipants={context.settings.chatParticipantConfigs}
      roles={context.settings.chatRoleConfigs}
      cliProviderHosts={context.settings.cliProviderHosts}
      submitting={submitting}
      onRespondApproval={context.onRespondToAppToolApproval}
      onRespondChoice={(messageId, choiceId, response) => void context.onRespondToChoice(messageId, choiceId, response)}
      mentions={{ approve: context.onApproveMentions, reject: context.onRejectMentions }}
      onOpenInChat={(card) => card.kind === "message" ? focusMessage(card.message.id) : focusApproval?.(card.approval.id, taskCardMember(card, props.mainSessionId))}
    />
  );
};
