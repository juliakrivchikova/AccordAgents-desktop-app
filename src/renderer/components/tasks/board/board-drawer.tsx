import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRightIcon, XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { taskProjectName, type TaskBoard, type TaskLive, type TaskRecord, type TaskSummary } from "../../../../shared/tasks";
import type {
  ChatAppToolApprovalRequest, ChatAppToolApprovalScope, ChatClaudePlanDecision, ChatParticipant, ChatProviderKind, ChatUserQuestionAnswers, Conversation
} from "../../../../shared/types";
import { IconButton } from "../../primitives";
import { taskCards, type TaskCard } from "../task-cards-data";
import { TaskView } from "../task-view";
import { TaskWaitCards } from "../task-wait-cards";
import { useTaskRecord } from "../use-tasks";
import { chatViewFor, mainSessionParticipantId } from "../../../../shared/mainSession";
import { ChatSessionsPresentationContext } from "../../chat/chat-member-mark";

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

/** The providers of a chat's members, read once (the assignee and a split
 *  task's member rows show each one's mark, as in the chat's side panel). */
function useChatKinds(conversationId: string | undefined): ReadonlyMap<string, ChatProviderKind> {
  const [kinds, setKinds] = useState<{ id: string; kinds: ReadonlyMap<string, ChatProviderKind> }>();
  useEffect(() => {
    if (!conversationId) return;
    let live = true;
    void window.consensus.openConversation(conversationId, 1).then((result) => {
      if (live && result?.conversation.id === conversationId) {
        setKinds({ id: conversationId, kinds: new Map(chatParticipants(result.conversation).map((member) => [member.id, member.kind])) });
      }
    }, () => undefined);
    return () => { live = false; };
  }, [conversationId]);
  return kinds && kinds.id === conversationId ? kinds.kinds : NO_KINDS;
}

const NO_KINDS: ReadonlyMap<string, ChatProviderKind> = new Map();

/** A task opened on the board (mockup v5, 06): the same view as in the
 *  chat's side panel, its assignee's cards answered here as in the chat;
 *  Open in chat brings the main window forward on it; a task without a chat
 *  is started in a new one. */
export const BoardDrawer = (props: {
  taskId: string;
  /** A project's own board: the task's columns, types and fields are its project's. */
  boardOf: (project: string) => TaskBoard | undefined;
  /** The task's state, its member's on it when its work is split, and its
   *  chat's title, read off the task as the drawer has it (one the board's
   *  filters leave out included). */
  live: (task: TaskSummary) => TaskLive | undefined;
  memberLive: (task: TaskSummary, participantId: string) => TaskLive | undefined;
  chatTitle: (task: TaskSummary) => string | undefined;
  starting: boolean;
  onStart: (task: TaskRecord) => void;
  onClose: () => void;
}): JSX.Element => {
  const { value: task, error, update, reload } = useTaskRecord(props.taskId);
  const live = task ? props.live(task) : undefined;
  const board = task ? props.boardOf(task.project) : undefined;
  const conversationId = task?.conversationId;
  const assigneeId = task?.assignee?.participantId;
  const chat = useTaskChat(assigneeId && live?.state === "waiting" ? conversationId : undefined);
  // A split task waits on its members' cards.
  const members = task?.members;
  const kinds = useChatKinds(conversationId);
  const cards = useMemo(() => {
    const conversation = chat.conversation;
    if (!conversation || !assigneeId) return [];
    const ids = members?.length ? members.map((member) => member.participantId) : [assigneeId];
    return taskCards(conversation, ids, props.taskId);
  }, [chat.conversation, assigneeId, members, props.taskId]);
  const openInChat = (at?: { messageId?: string; approvalId?: string; participantId?: string }): void => {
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
              {/* Its name in plain text and a grey arrow, as a member's session
                  opens (no blue link; the User, 2026-12-03). */}
              <button type="button" className="task-member-handle tasks-board-chat-link" onClick={() => openInChat()} data-testid="tasks-board-open-in-chat">
                {(task && props.chatTitle(task)) || "Open in chat"}
              </button>
            </>
          )
          : task && <span className="task-label">{task.labels.column}</span>}
        <span className="grow" />
        {conversationId && <IconButton icon={ArrowUpRightIcon} label="Open in chat" tooltip="Open in chat" onClick={() => openInChat()} />}
        <IconButton icon={XIcon} label="Close" tooltip="Close" onClick={props.onClose} />
      </header>
      <div className="tasks-board-drawer-body">
        {task && board ? (
          <TaskView
            task={task}
            board={board}
            live={live}
            update={update}
            reload={reload}
            cards={cards.length > 0 && conversationId
              ? <BoardTaskCards conversationId={conversationId} participants={chatParticipants(chat.conversation)} sessions={shownInSessionsView(chat.conversation)}
                cards={cards} onAnswered={chat.reload} onOpenInChat={openInChat} />
              : undefined}
            {...(conversationId && assigneeId ? { onOpenSession: () => openInChat({ participantId: assigneeId }) } : {})}
            members={{
              liveOf: (participantId) => props.memberLive(task, participantId),
              kindOf: (participantId) => kinds.get(participantId),
              ...(conversationId ? { onOpenMember: (participantId: string) => openInChat({ participantId }) } : {})
            }}
            start={!conversationId || live?.state === "archived"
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

/** The cards themselves, answered through the same calls the chat makes;
 *  a question about members it mentioned is answered in the chat. */
const BoardTaskCards = (props: {
  conversationId: string;
  participants: ChatParticipant[];
  /** Its chat is shown in the sessions view: its cards look as they do there (no handles, no roles). */
  sessions: boolean;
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
    codexDecisionId?: string, planDecision?: ChatClaudePlanDecision, questionAnswers?: ChatUserQuestionAnswers,
    signInCallbackUrl?: string): Promise<void> =>
    run(approvalId, () => window.consensus.respondToChatAppToolApproval({
      conversationId: props.conversationId, approvalId, approve, scope, draftOverride, codexDecisionId, planDecision, questionAnswers, signInCallbackUrl
    }));
  return (
    <ChatSessionsPresentationContext.Provider value={props.sessions}>
      <TaskWaitCards
        cards={props.cards}
        participants={props.participants}
        savedParticipants={[]}
        roles={[]}
        submitting={submitting}
        onRespondApproval={respond}
        onRespondChoice={(messageId, choiceId, response) => void run(choiceId, () => window.consensus.respondToChatChoice({
          conversationId: props.conversationId, sourceMessageId: messageId, choiceId, ...response
        }))}
        onOpenInChat={(card) => props.onOpenInChat(card.kind === "message" ? { messageId: card.message.id } : { approvalId: card.approval.id })}
      />
      {error && <p className="task-error" role="alert">{error}</p>}
    </ChatSessionsPresentationContext.Provider>
  );
};

/** As the chat's own view decides it (useChatSessionsView): its sessions view, with a main session. */
function shownInSessionsView(conversation: Conversation | undefined): boolean {
  return Boolean(conversation && chatViewFor(conversation.metadata) === "sessions" && mainSessionParticipantId(conversation.metadata));
}
