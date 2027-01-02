import { useId, useState, type ComponentProps, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { askedSignatureOf } from "../../../shared/awaitingItems";
import { machineAnswerPendingText } from "../../../shared/machineWaitingText";
import { isWaitingMentionApproval } from "../../../shared/mainSessionView";
import { chatUserQuestionSet, detachedQuestionLine } from "../../../shared/userQuestions";
import type { ChatAppToolApproval, ChatMessage, ChatParticipant, ChatParticipantConfig, ChatRoleConfig, ChatUserQuestionAnswers, ChatUserQuestionSet, CliProviderHost } from "../../../shared/types";
import { taskBlockOf } from "../../../shared/taskCards";
import { PaperSignBlock } from "../artifacts/paper-sign-card";
import { chatParticipantReference } from "../conversation/conversation-display";
import { ChatAppToolApprovalList } from "../chat/chat-app-tool-approvals";
import type { ChatChoiceResponse } from "../chat/chat-message-item";
import { ChatProposalBlock } from "../chat/chat-proposal-block";
import { ChatQuestionBlock, EMPTY_QUESTION_DRAFT, userQuestionDraftAnswers, type QuestionDraft } from "../chat/chat-user-question-card";
import { shownQuestionSet } from "../chat/question-words";
import { useSessionsViewText } from "../chat/chat-sessions-links";
import { useSendSpoken } from "../chat/speaking-field";
import { chatMessageCards } from "../chat/chat-server-card";
import { taskCardKey, type TaskCard, type TaskWaits } from "./task-cards-data";
import { TaskPaperRows } from "./task-paper-rows";
import { choiceDraft, choiceQuestion, choiceResponse } from "./task-wait-answers";

type ApprovalRespond = ComponentProps<typeof ChatAppToolApprovalList>["onRespond"];

export interface TaskWaitCardsProps {
  /** The task's chat. */
  conversationId: string;
  waits: TaskWaits;
  participants: ChatParticipant[];
  savedParticipants: ChatParticipantConfig[];
  roles: ChatRoleConfig[];
  cliProviderHosts?: CliProviderHost[];
  /** Approvals and choices whose answer is on its way, by their ids. */
  submitting: ReadonlySet<string>;
  onRespondApproval: ApprovalRespond;
  onRespondChoice: (messageId: string, choiceId: string, response: ChatChoiceResponse) => void;
  /** Bringing in the members a message mentioned; without it that is answered in the chat. */
  mentions?: {
    approve: (messageId: string, participantIds: string[], continueRequester: boolean) => void;
    reject: (messageId: string, participantIds: string[]) => void;
  };
  onOpenInChat: (card: TaskCard) => void;
}

/** What the assignee waits on her for, inside the task's one amber box
 *  (mockup v5, 02): each card as its question and its answers, no frame of
 *  its own, a hairline between cards; its buttons in one row, the main one
 *  at the right end (the User, 2026-12-26). Answered through the same calls as the chat's cards.
 *  What its papers ask is answered in them: a row for each. */
export const TaskWaitCards = (props: TaskWaitCardsProps): JSX.Element => (
  <div className="task-cards" data-card-copy data-testid="task-cards">
    <TaskPaperRows rows={props.waits.papers} />
    {props.waits.cards.map((card) => (
      <div className="task-card" key={taskCardKey(card)} data-testid="task-card">
        <TaskWaitCard card={card} {...props} />
      </div>
    ))}
  </div>
);

const TaskWaitCard = (props: TaskWaitCardsProps & { card: TaskCard }): JSX.Element => {
  const { card } = props;
  const open = <OpenInChat onOpen={() => props.onOpenInChat(card)} />;
  const sign = card.kind === "approval" ? askedSignatureOf(card.approval) : undefined;
  if (sign) return <PaperSignBlock sign={sign} conversationId={props.conversationId} />;
  if (card.kind === "approval") {
    const set = chatUserQuestionSet(card.approval.request);
    if (set) return <TaskQuestion approval={card.approval} set={set} submitting={props.submitting.has(card.approval.id)} onRespond={props.onRespondApproval} open={open} />;
    // A permission, a plan, a script...: the chat's own card, without its
    // frame here, Open in chat in the row of its own buttons. Answered for a
    // member on a machine not yet confirming, the card is one line without
    // buttons: Open in chat goes under it.
    const queued = Boolean(card.approval.machineDecisionPending);
    return (
      <>
        <ChatAppToolApprovalList approvals={[card.approval]} participants={props.participants} savedParticipants={props.savedParticipants}
          cliProviderHosts={props.cliProviderHosts} roles={props.roles} submittingIds={props.submitting} embedded
          footerAction={queued ? undefined : open} onRespond={props.onRespondApproval} />
        {queued && <div className="task-card-actions">{open}</div>}
      </>
    );
  }
  // A message may ask both: its choice, and whether to bring in the members it mentioned.
  const { choice } = chatMessageCards(card.message);
  const choosing = choice?.status === "pending";
  return (
    <>
      {choosing && (
        // Drawn again when another device changed what it starts with.
        <TaskChoice key={JSON.stringify([choice.id, choice.selectedOptionId, choice.customAnswer, choice.note, choice.recommendedOptionId])}
          message={card.message} submitting={props.submitting.has(choice.id)}
          onRespond={props.onRespondChoice} open={open} />
      )}
      {(!choosing || isWaitingMentionApproval(card.message)) && (
        <TaskMentions message={card.message} participants={props.participants} mentions={props.mentions} open={choosing ? undefined : open} />
      )}
    </>
  );
};

/** Outlined on the amber, as the mockup's "Answer in chat". */
const OpenInChat = (props: { onOpen: () => void }): JSX.Element => {
  useLocale();
  return (
    <Button type="button" variant="outline" size="sm" className="bg-transparent" data-testid="task-card-open-in-chat" onClick={props.onOpen}>{t("Open in chat")}</Button>
  );
};

/** Open in chat, Cancel (none on a card that blocks its task), and Submit,
 *  primary once there is something to send. */
const TaskCardActions = (props: { canSubmit: boolean; submitting: boolean; onSubmit: () => void; onCancel?: () => void; open: ReactNode }): JSX.Element => {
  useLocale();
  return (
    <div className="task-card-actions">
      {props.open}
      {props.onCancel && <Button type="button" size="sm" variant="ghost" disabled={props.submitting} onClick={props.onCancel}>{t("Cancel")}</Button>}
      <Button type="button" size="sm" variant={props.canSubmit ? "default" : "outline"} className={props.canSubmit ? undefined : "bg-transparent"} disabled={!props.canSubmit} onClick={props.onSubmit}>{t("Submit")}</Button>
    </div>
  );
};

/** A question (a card that blocks the task, a CLI's own AskUserQuestion,
 *  request_user_input...): its questions, a chip over each only when there
 *  are several; or a proposal with its buttons. */
const TaskQuestion = (props: { approval: ChatAppToolApproval; set: ChatUserQuestionSet; submitting: boolean; onRespond: ApprovalRespond; open: ReactNode }): JSX.Element => {
  useLocale();
  const { approval, set } = props;
  const appText = useSessionsViewText();
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({});
  const queued = approval.machineDecisionPending;
  const answers = userQuestionDraftAnswers(set, drafts);
  const canSubmit = !props.submitting && Object.keys(answers).length > 0;
  const answer = (given: ChatUserQuestionAnswers): void => { void props.onRespond(approval.id, true, undefined, undefined, undefined, undefined, given); };
  const name = useId();
  const submit = useSendSpoken(name, () => { if (canSubmit) answer(answers); });
  if (queued) {
    return (
      <>
        <p className="task-card-note">
          {queued.approve ? t(machineAnswerPendingText(queued.machineName)) : t("Cancel saved. Waiting for {machine} to confirm it.", { machine: queued.machineName })}
        </p>
        <div className="task-card-actions">{props.open}</div>
      </>
    );
  }
  const refusal = approval.cardRefusals?.at(-1);
  const several = set.questions.length > 1;
  const shown = shownQuestionSet(approval, set);
  const notes = (
    <>
      {approval.questionDetachedAt && <p className="task-card-note" data-testid="task-card-detached">{t(detachedQuestionLine(set))}</p>}
      {refusal && <p className="task-card-note is-refused">{t("Your earlier answer was not applied: {reason}", { reason: appText(tMessage(refusal.reason)) })}</p>}
    </>
  );
  if (set.proposal) return <>{notes}<ChatProposalBlock set={set} shown={shown} submitting={props.submitting} onAnswer={answer} /></>;
  return (
    <>
      {notes}
      {set.questions.map((question, index) => (
        <ChatQuestionBlock
          key={question.id}
          cardId={approval.id}
          spokenName={name}
          conversationId={approval.conversationId}
          question={question}
          shown={shown.questions[index]}
          {...(several && question.header ? { label: question.header } : {})}
          draft={drafts[question.id] ?? EMPTY_QUESTION_DRAFT}
          submitting={props.submitting}
          onChange={(change) => setDrafts((current) => ({ ...current, [question.id]: change(current[question.id] ?? EMPTY_QUESTION_DRAFT) }))}
        />
      ))}
      <TaskCardActions
        canSubmit={canSubmit || (submit.isSpeaking && !props.submitting)}
        submitting={props.submitting}
        onSubmit={submit.send}
        onCancel={taskBlockOf(approval) ? undefined : () => { if (!props.submitting) void props.onRespond(approval.id, false); }}
        open={props.open}
      />
    </>
  );
};

/** A member's choice ("User choice:"), drawn as one question. */
const TaskChoice = (props: { message: ChatMessage; submitting: boolean; onRespond: TaskWaitCardsProps["onRespondChoice"]; open: ReactNode }): JSX.Element | null => {
  const choice = chatMessageCards(props.message).choice;
  const [draft, setDraft] = useState<QuestionDraft>(() => choice ? choiceDraft(choice) : EMPTY_QUESTION_DRAFT);
  const response = choice && choiceResponse(choice, draft);
  const canSubmit = !props.submitting && Boolean(response);
  const name = useId();
  const submit = useSendSpoken(name, () => { if (canSubmit && choice && response) props.onRespond(props.message.id, choice.id, response); });
  if (!choice) return null;
  return (
    <>
      <ChatQuestionBlock cardId={choice.id} spokenName={name} question={choiceQuestion(choice)} draft={draft} submitting={props.submitting} onChange={(change) => setDraft(change)} />
      <TaskCardActions
        canSubmit={canSubmit || (submit.isSpeaking && !props.submitting)}
        submitting={props.submitting}
        onSubmit={submit.send}
        onCancel={() => { if (!props.submitting) props.onRespond(props.message.id, choice.id, { cancel: true }); }}
        open={props.open}
      />
    </>
  );
};

/** Whether to bring in the members it mentioned: asked here when the chat's
 *  answers are at hand, with the chat's first answer in its words; its other
 *  ways (without going back to it, one member of several) are in the chat. */
const TaskMentions = (props: { message: ChatMessage; participants: ChatParticipant[]; mentions: TaskWaitCardsProps["mentions"]; open?: ReactNode }): JSX.Element => {
  useLocale();
  const appText = useSessionsViewText();
  const pending = (props.message.metadata?.pendingMentions ?? []).filter((mention) => mention.status === "pending");
  const ids = pending.map((mention) => mention.targetParticipantId);
  const names = pending.map((mention) => chatParticipantReference(mention.targetHandle)).join(", ");
  const target = pending.length === 1 ? names : t("{count} members", { count: pending.length });
  const continueRequester = Boolean(props.message.metadata?.requesterContinuationRequested);
  const handle = props.participants.find((member) => member.id === props.message.participantId)?.handle;
  const author = handle ? chatParticipantReference(handle) : props.message.participantLabel ?? t("it");
  const { mentions } = props;
  return (
    <>
      <p className="task-card-question">{names ? t("Asks to bring in {names}.", { names }) : t("Asks whether to bring in the members it mentioned.")}</p>
      <div className="task-card-actions">
        {props.open}
        {mentions && ids.length > 0 && (
          <>
            <Button type="button" size="sm" variant="ghost" onClick={() => mentions.reject(props.message.id, ids)}>{t("Reject")}</Button>
            <Button type="button" size="sm" onClick={() => mentions.approve(props.message.id, ids, continueRequester)}>
              {appText(continueRequester ? t("Ask {target}, then return to {author}", { target, author }) : t("Ask {target}", { target }))}
            </Button>
          </>
        )}
      </div>
    </>
  );
};
