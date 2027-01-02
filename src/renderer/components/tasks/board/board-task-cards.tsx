import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { chatViewFor, mainSessionParticipantId } from "../../../../shared/mainSession";
import type { TaskChatTarget, TaskRecord } from "../../../../shared/tasks";
import type {
  AppSettings, ChatAppToolApprovalRequest, ChatAppToolApprovalScope, ChatClaudePlanDecision, ChatParticipant, GivenAnswers, Given, Conversation
} from "../../../../shared/types";
import { Button } from "@/components/ui/button";
import { Delayed } from "@/components/ui/delayed";
import { t, useLocale } from "@/renderer/lib/i18n";
import { markTyped } from "../../../lib/unsaved-text";
import { ChatSessionsPresentationContext } from "../../chat/chat-member-mark";
import { ChatFiles } from "../../files/chat-files";
import { cardsUnder, taskCardMember, taskCards, taskWaits, type TaskWaits } from "../task-cards-data";
import type { PapersNow } from "../task-papers";
import { TaskWaitCards } from "../task-wait-cards";

/** Messages of a chat the panel reads its cards from: the newest. */
const CHAT_WINDOW = 60;

export interface TaskChat {
  conversation?: Conversation;
  /** What an approval's card names its members, roles and providers by. */
  settings?: AppSettings;
  /** The last read of it failed. */
  failed?: boolean;
  reload: () => Promise<void>;
}

/** The task's chat as its cards need it (the newest messages and what waits
 *  for the User), read again when tasks change and after an answer. Read once
 *  for all who work on the task, while one of them waits; nothing without an id. */
export function useTaskChat(conversationId: string | undefined): TaskChat {
  const [chat, setChat] = useState<Omit<TaskChat, "reload">>({});
  const asked = useRef(0);
  const reload = useCallback(async (): Promise<void> => {
    if (!conversationId) return;
    const seq = ++asked.current;
    const read = await Promise.all([window.consensus.openConversation(conversationId, CHAT_WINDOW), window.consensus.getSettings()])
      .then(([opened, settings]): Omit<TaskChat, "reload"> | undefined => opened && { conversation: opened.conversation, settings }).catch(() => undefined);
    if (asked.current === seq) setChat((last) => read ?? { ...last, failed: true });
  }, [conversationId]);
  useEffect(() => {
    if (!conversationId) return undefined;
    void reload();
    const off = window.consensus?.onTasksUpdated?.(() => void reload());
    return () => {
      off?.();
      asked.current += 1;
      setChat({});
    };
  }, [conversationId, reload]);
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
  /** Who works on it: its assignee, or a member of a split task, which waits on its own cards. */
  participantId: string;
  /** It waits for the User, by what the task says of it. */
  isHeld: boolean;
  chat: TaskChat;
  papersNow: PapersNow;
  onOpenInChat: (at: Omit<TaskChatTarget, "conversationId">) => void;
}

/** What one who works on the task waits for the User on, answered here
 *  through the same calls the chat makes. Where it cannot be shown, the way to
 *  it. */
export const BoardTaskCards = ({ task, participantId, isHeld, chat: { conversation, settings, failed, reload }, papersNow, onOpenInChat }: BoardTaskCardsProps): JSX.Element | null => {
  useLocale();
  const people = task.members?.length ? task.members : task.assignee ? [task.assignee] : [];
  const cards = conversation ? taskCards(conversation, people.map((member) => member.participantId), task.id) : [];
  const own = cardsUnder(cards, task.members, participantId);
  // Once answered here, the task goes on in a moment: there is nothing to look for in the chat.
  const answered = useRef(false);
  if (conversation && settings && own.length > 0) {
    const waits = taskWaits(own, conversation, task.papers, papersNow, cards.filter((card) => !own.includes(card)));
    // All its papers ask is answered and sent: the task goes on in a moment.
    if (waits.papers.length + waits.cards.length === 0) return null;
    return (
      <section className="task-waitbox tasks-board-questions" aria-label={t("Waits for answer")} onInput={markTyped} data-testid="task-waiting">
        <AnsweredCards title={task.title} conversation={conversation} settings={settings} waits={waits} onOpenInChat={onOpenInChat} reload={reload}
          onAnswered={() => { answered.current = true; }} />
      </section>
    );
  }
  // What it waits on may stand under the member it asked.
  if (!isHeld || (!failed && (!conversation || answered.current || cards.some(({ holds }) => holds.includes(participantId))))) return null;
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
    codexDecisionId?: string, planDecision?: Given<ChatClaudePlanDecision>, questionAnswers?: GivenAnswers,
    signInCallbackUrl?: string): Promise<void> =>
    run(approvalId, () => window.consensus.respondToChatAppToolApproval({
      conversationId, approvalId, approve, scope, draftOverride, codexDecisionId, planDecision, questionAnswers, signInCallbackUrl
    }));
  return (
    // Its chat is shown in the sessions view: its cards look as they do there (no handles, no roles).
    <ChatSessionsPresentationContext.Provider value={shownInSessionsView(conversation)}>
      <ChatFiles conversationId={conversationId} participants={chatParticipants(conversation)} repoFileOpenAction={settings.repoFileOpenAction}>
        <TaskWaitCards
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
      </ChatFiles>
    </ChatSessionsPresentationContext.Provider>
  );
};
