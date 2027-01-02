import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { chatViewFor, mainSessionParticipantId } from "../../../../shared/mainSession";
import type { TaskChatTarget, TaskRecord } from "../../../../shared/tasks";
import type {
  AppSettings, ChatAppToolApprovalRequest, ChatAppToolApprovalScope, ChatClaudePlanDecision, ChatParticipant, ChatUserQuestionAnswers, Conversation
} from "../../../../shared/types";
import { Button } from "@/components/ui/button";
import { Delayed } from "@/components/ui/delayed";
import { t, useLocale } from "@/renderer/lib/i18n";
import { markTyped } from "../../../lib/unsaved-text";
import { ChatSessionsPresentationContext } from "../../chat/chat-member-mark";
import { ChatPictures } from "../../files/chat-pictures";
import { taskCardMember, taskCards, taskWaits, type TaskWaits } from "../task-cards-data";
import { usePapersNow } from "../task-papers";
import { TaskWaitCards } from "../task-wait-cards";

const NO_PAPERS: NonNullable<TaskRecord["papers"]> = [];

/** Messages of a chat the panel reads its cards from: the newest. */
const CHAT_WINDOW = 60;

interface TaskChat {
  conversation?: Conversation;
  /** What an approval's card names its members, roles and providers by. */
  settings?: AppSettings;
  /** The last read of it failed. */
  failed?: boolean;
}

/** The task's chat as its cards need it (the newest messages and what waits
 *  for the User), read again when tasks change and after an answer. */
function useTaskChat(conversationId: string): TaskChat & { reload: () => Promise<void> } {
  const [chat, setChat] = useState<TaskChat>({});
  const asked = useRef(0);
  const reload = useCallback(async (): Promise<void> => {
    const seq = ++asked.current;
    const read = await Promise.all([window.consensus.openConversation(conversationId, CHAT_WINDOW), window.consensus.getSettings()])
      .then(([opened, settings]): TaskChat | undefined => opened && { conversation: opened.conversation, settings }).catch(() => undefined);
    if (asked.current === seq) setChat((last) => read ?? { ...last, failed: true });
  }, [conversationId]);
  useEffect(() => {
    void reload();
    return window.consensus?.onTasksUpdated?.(() => void reload());
  }, [reload]);
  return { ...chat, reload };
}

function chatParticipants(conversation: Conversation): ChatParticipant[] {
  const value = conversation.metadata.participants;
  return Array.isArray(value) ? value as ChatParticipant[] : [];
}

/** As the chat's own view decides it (useChatSessionsView): its sessions view, with a main session. */
function shownInSessionsView(conversation: Conversation): boolean {
  return Boolean(chatViewFor(conversation.metadata) === "sessions" && mainSessionParticipantId(conversation.metadata));
}

export interface BoardTaskCardsProps {
  task: TaskRecord;
  conversationId: string;
  onOpenInChat: (at: Omit<TaskChatTarget, "conversationId">) => void;
}

/** What the task waits for the User's answer on, answered here through the
 *  same calls the chat makes; a split task waits on its members' cards. Where
 *  they cannot be shown, the way to them. */
export const BoardTaskCards = ({ task, conversationId, onOpenInChat }: BoardTaskCardsProps): JSX.Element | null => {
  useLocale();
  const { conversation, settings, failed, reload } = useTaskChat(conversationId);
  const papersNow = usePapersNow(task.papers ?? NO_PAPERS);
  const people = task.members?.length ? task.members : task.assignee ? [task.assignee] : [];
  const cards = conversation ? taskCards(conversation, people.map((member) => member.participantId), task.id) : [];
  // Once answered here, the task goes on in a moment: there is nothing to look for in the chat.
  const answered = useRef(false);
  if (conversation && settings && cards.length > 0) {
    const waits = taskWaits(cards, conversation, task.papers, papersNow);
    // All its papers ask is answered and sent: the task goes on in a moment.
    if (waits.papers.length + waits.cards.length === 0) return null;
    return (
      <section className="task-waitbox tasks-board-questions" aria-label={t("Waits for answer")} onInput={markTyped} data-testid="task-waiting">
        <AnsweredCards title={task.title} conversation={conversation} settings={settings} waits={waits} onOpenInChat={onOpenInChat} reload={reload}
          onAnswered={() => { answered.current = true; }} />
      </section>
    );
  }
  if (!failed && (!conversation || answered.current)) return null;
  // Late: a question just answered elsewhere is gone from the chat a moment before the task says so.
  return (
    <Delayed>
      <div className="tasks-board-start" data-testid="task-waiting-in-chat">
        <p>{t(failed ? "Could not read its question here." : "Its question is further back in its chat.")}</p>
        <Button size="sm" variant="outline" className="bg-transparent" onClick={() => onOpenInChat({})}>{t("Open in chat")}</Button>
      </div>
    </Delayed>
  );
};

interface AnsweredCardsProps {
  title: string;
  conversation: Conversation;
  settings: AppSettings;
  waits: TaskWaits;
  reload: () => Promise<void>;
  onAnswered: () => void;
  onOpenInChat: BoardTaskCardsProps["onOpenInChat"];
}

/** A question about members it mentioned is answered in the chat. */
const AnsweredCards = ({ title, conversation, settings, waits, reload, onAnswered, onOpenInChat }: AnsweredCardsProps): JSX.Element => {
  useLocale();
  /** The cards answered: on their way, or taken while the chat was as this read of it had it. */
  const [answers, setAnswers] = useState<ReadonlyMap<string, "sending" | Conversation>>(new Map());
  const read = useRef(conversation);
  read.current = conversation;
  const conversationId = conversation.id;
  const run = async (id: string, send: () => Promise<unknown>): Promise<void> => {
    const now = (answer: "sending" | Conversation): void => setAnswers((current) => new Map(current).set(id, answer));
    now("sending");
    try {
      await send();
    } catch (caught) {
      // Said wherever the User is by now: another task may be open in its place.
      toast.error(t('Your answer to "{title}" was not taken: {reason}', {
        title,
        reason: caught instanceof Error ? caught.message : String(caught)
      }));
      await reload();
      setAnswers((current) => new Map([...current].filter(([entry]) => entry !== id)));
      return;
    }
    // Until the chat is read again its card is still here: the same answer is not sent twice.
    now(read.current);
    onAnswered();
    await reload();
  };
  const mainId = mainSessionParticipantId(conversation.metadata);
  const submitting = new Set([...answers].filter(([, answer]) => answer === "sending" || answer === conversation).map(([id]) => id));
  const respond = (approvalId: string, approve: boolean, scope?: ChatAppToolApprovalScope, draftOverride?: ChatAppToolApprovalRequest,
    codexDecisionId?: string, planDecision?: ChatClaudePlanDecision, questionAnswers?: ChatUserQuestionAnswers,
    signInCallbackUrl?: string): Promise<void> =>
    run(approvalId, () => window.consensus.respondToChatAppToolApproval({
      conversationId, approvalId, approve, scope, draftOverride, codexDecisionId, planDecision, questionAnswers, signInCallbackUrl
    }));
  return (
    // Its chat is shown in the sessions view: its cards look as they do there (no handles, no roles).
    <ChatSessionsPresentationContext.Provider value={shownInSessionsView(conversation)}>
      <ChatPictures conversationId={conversationId} participants={chatParticipants(conversation)}>
        <TaskWaitCards
          conversationId={conversationId}
          waits={waits}
          participants={chatParticipants(conversation)}
          savedParticipants={settings.chatParticipantConfigs}
          roles={settings.chatRoleConfigs}
          cliProviderHosts={settings.cliProviderHosts}
          submitting={submitting}
          onRespondApproval={respond}
          onRespondChoice={(messageId, choiceId, response) => void run(choiceId, () => window.consensus.respondToChatChoice({
            conversationId, sourceMessageId: messageId, choiceId, ...response
          }))}
          onOpenInChat={(card) => onOpenInChat(card.kind === "message" ? { messageId: card.message.id } : { approvalId: card.approval.id, participantId: taskCardMember(card, mainId) })}
        />
      </ChatPictures>
    </ChatSessionsPresentationContext.Provider>
  );
};
