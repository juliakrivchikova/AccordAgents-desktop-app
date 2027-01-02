import { useId, useState } from "react";
import { ArrowElbowDownLeftIcon, ChatCircleDotsIcon, PencilLineIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type {
  ChatAppToolApproval,
  ChatParticipant,
  ChatUserQuestion,
  ChatUserQuestionAnswers,
  ChatUserQuestionSet
} from "../../../shared/types";
import type { RespondToChatAppToolApproval } from "../../app/chat-action-types";
import { taskBlockOf } from "../../../shared/taskCards";
import { usedQuestionLine } from "../../../shared/usedCardView";
import { USER_QUESTION_ANSWER_MAX_CHARS, USER_QUESTION_CARD_TITLE, userQuestionAsk, userQuestionCardTitle } from "../../../shared/userQuestions";
import { avatarForParticipant } from "../avatar/avatar";
import { LinkedText } from "../content/markdown-links";
import { chatParticipantDisplayName, chatParticipantReference } from "../conversation/conversation-display";
import { avatarForChatParticipant } from "./chat-avatars";
import { participantProviderLabel } from "./chat-conversation-data";
import { ChatMemberMark } from "./chat-member-mark";
import { ChatProposalBlock } from "./chat-proposal-block";
import { ChatTime } from "./chat-time";
import { useSessionsViewLabel, useSessionsViewText } from "./chat-sessions-links";
import { ChatUsedApprovalLine } from "./chat-used-card-row";
import { DictatedField } from "./dictated-field";
import { useSendSpoken } from "./speaking-field";
import { useOptionPictures } from "./option-pictures";
import { shownAnswer, shownLinkedQuestion, shownQuestionSet } from "./question-words";

/** What is picked and typed for one question before Submit. */
export interface QuestionDraft {
  selected: string[];
  otherOn: boolean;
  other: string;
  note: string;
}

export const EMPTY_QUESTION_DRAFT: QuestionDraft = { selected: [], otherOn: false, other: "", note: "" };

/** The answers the drafts make: only questions answered. */
export function userQuestionDraftAnswers(set: ChatUserQuestionSet, drafts: Record<string, QuestionDraft>): ChatUserQuestionAnswers {
  const answers: ChatUserQuestionAnswers = {};
  for (const question of set.questions) {
    const draft = drafts[question.id] ?? EMPTY_QUESTION_DRAFT;
    // Cut to what the member's device takes, as it cuts an answer it gets.
    const other = draft.otherOn || question.options.length === 0 ? draft.other.trim().slice(0, USER_QUESTION_ANSWER_MAX_CHARS) : "";
    const note = draft.note.trim().slice(0, USER_QUESTION_ANSWER_MAX_CHARS);
    const selected = question.options.map((option) => option.label).filter((label) => draft.selected.includes(label));
    if (selected.length === 0 && !other) continue;
    answers[question.id] = { selected, ...(other ? { other } : {}), ...(note ? { note } : {}) };
  }
  return answers;
}

/**
 * A member's CLI asking with its own question tool (Claude Code's
 * AskUserQuestion, Codex's request_user_input, Grok's ask_user_question;
 * src/shared/userQuestions.ts): every question with its options (one, or
 * several where it takes several), "Write your own answer" where the CLI
 * offers it, a note under what was picked, then one Cancel and one Submit
 * for the whole card. Her answers go back to the CLI, which goes on with
 * them in the same turn; Cancel is the CLI's Esc. A card that blocks a task
 * has no Cancel: not wanting to choose is an answer too, in her own words
 * (the User, 2026-12-26). A proposal is its buttons (ChatProposalBlock).
 */
export function ChatUserQuestionCard(props: {
  approval: ChatAppToolApproval;
  question: ChatUserQuestionSet;
  participants: ChatParticipant[];
  submitting: boolean;
  embedded?: boolean;
  onRespond: RespondToChatAppToolApproval;
}): JSX.Element {
  useLocale();
  const { approval, question: set } = props;
  const requester = props.participants.find((participant) => participant.id === approval.requesterParticipantId);
  const requesterLabel = requester ? chatParticipantDisplayName(requester) : chatParticipantReference(approval.requesterHandle);
  const appText = useSessionsViewText();
  const requesterName = useSessionsViewLabel()(requesterLabel);
  const requesterAvatar = requester
    ? avatarForChatParticipant(requester, requesterLabel)
    : avatarForParticipant(requesterLabel, approval.requesterParticipantId);
  const shown = shownQuestionSet(approval, set);
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({});
  const rawTitle = set.proposal ? userQuestionAsk(set) : userQuestionCardTitle(set);
  const title = rawTitle === USER_QUESTION_CARD_TITLE ? t(USER_QUESTION_CARD_TITLE) : rawTitle;
  const queuedDecision = approval.machineDecisionPending;
  const answers = userQuestionDraftAnswers(set, drafts);
  // The same card may be drawn in its task too.
  const name = useId();
  const canSubmit = !props.submitting && Object.keys(answers).length > 0;
  const submit = useSendSpoken(name, () => { if (canSubmit) answer(answers); });

  if (queuedDecision) {
    return (
      <section className="chat-app-tool-approval-card is-compact-result" aria-label={title} data-app-tool-approval-id={approval.id} tabIndex={-1}>
        <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={requesterAvatar} member={requester} />
        <div className="chat-app-tool-approval-body">
          <strong>{t(queuedDecision.approve ? "Answer saved" : "Cancel saved")}</strong>
          <p>{t("Waiting for {machine} to confirm it.", { machine: queuedDecision.machineName })}</p>
        </div>
      </section>
    );
  }

  if (approval.status !== "pending") {
    const { preview, answer, ended, detail, error } = usedQuestionLine(approval, shown);
    const outcome = answer === undefined ? undefined : `${shownAnswer(taskBlockOf(approval) ?? set, answer) || tMessage(ended)} · ${t(approval.answeredBy ? "main session" : "you")}`;
    return <ChatUsedApprovalLine approval={approval} kind={t("Question")} icon={ChatCircleDotsIcon} preview={preview}
      ended={tMessage(ended)} detail={detail ? t(detail) : error && tMessage(error)} outcome={outcome} />;
  }

  function update(id: string, change: (draft: QuestionDraft) => QuestionDraft): void {
    setDrafts((current) => ({ ...current, [id]: change(current[id] ?? EMPTY_QUESTION_DRAFT) }));
  }

  function answer(given: ChatUserQuestionAnswers): void {
    void props.onRespond(approval.id, true, undefined, undefined, undefined, undefined, given);
  }

  function cancel(): void {
    if (props.submitting) return;
    void props.onRespond(approval.id, false);
  }

  const lastRefusal = approval.cardRefusals?.at(-1);
  return (
    <section
      className={`chat-app-tool-approval-card chat-question-card ${props.embedded ? "is-embedded" : ""} is-${approval.status}`}
      aria-label={title}
      data-app-tool-approval-id={approval.id}
      tabIndex={-1}
    >
      <ChatMemberMark className="message-avatar chat-app-tool-approval-avatar" markClassName="is-large" avatar={requesterAvatar} member={requester} />
      <div className="chat-app-tool-approval-body">
        <div className="chat-app-tool-approval-meta">
          {requesterName && <strong>{requesterName}</strong>}
          {requester && <span className="message-provider">{participantProviderLabel(requester.kind, requester.hostLabel)}</span>}
          <ChatTime className="message-when" at={approval.createdAt} />
        </div>
        <div className="chat-app-tool-approval-panel">
          {!set.proposal && <h3>{title}</h3>}
          {lastRefusal && <div className="chat-app-tool-approval-reason">{t("Your earlier answer was not applied:")} {appText(tMessage(lastRefusal.reason))}</div>}
          {approval.questionDetachedAt && (
            <p className="chat-question-detached">
              {appText(set.questions.some((question) => question.secret === true)
                ? t("@{handle} is no longer waiting on this question. Your answer goes to it as a message. A secret answer is not passed on.", { handle: approval.requesterHandle })
                : t("@{handle} is no longer waiting on this question. Your answer goes to it as a message.", { handle: approval.requesterHandle }))}
            </p>
          )}
          {set.proposal ? <ChatProposalBlock set={set} shown={shown} submitting={props.submitting} onAnswer={answer} /> : (
            <>
              {set.questions.map((question, index) => (
                <ChatQuestionBlock
                  key={question.id}
                  cardId={approval.id}
                  spokenName={name}
                  conversationId={approval.conversationId}
                  question={question}
                  shown={shown.questions[index]}
                  label={question.header === rawTitle ? undefined : question.header}
                  draft={drafts[question.id] ?? EMPTY_QUESTION_DRAFT}
                  submitting={props.submitting}
                  onChange={(change) => update(question.id, change)}
                />
              ))}
              <div className="chat-choice-actions chat-question-actions">
                {!taskBlockOf(approval) && <button type="button" className="chat-choice-cancel" disabled={props.submitting} onClick={cancel}>{t("Cancel")}</button>}
                <Button variant="default" size="sm" className="chat-approval-submit" disabled={!canSubmit && !(submit.isSpeaking && !props.submitting)} onClick={submit.send}>
                  <span>{t("Submit")}</span>
                  <ArrowElbowDownLeftIcon size={14} aria-hidden />
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/** One question: its chip, its words, its options (radio, or checkboxes
 *  where it takes several), "Write your own answer" where offered, and a
 *  note under what was picked. The task's waiting box draws it too. */
export function ChatQuestionBlock(props: {
  cardId: string;
  /** The card as it is drawn here: what is dictated into its field goes with its Submit (speaking-field.ts). */
  spokenName: string;
  /** Its chat, which keeps the pictures of its options; absent for a question that has none. */
  conversationId?: string;
  question: ChatUserQuestion;
  /** Its words as the User reads them, where the app wrote some of them. */
  shown?: ChatUserQuestion;
  /** The small grey chip over the question, if any. */
  label?: string;
  draft: QuestionDraft;
  submitting: boolean;
  onChange: (change: (draft: QuestionDraft) => QuestionDraft) => void;
}): JSX.Element {
  useLocale();
  const { question, draft, shown = question } = props;
  const linked = shownLinkedQuestion(question);
  const wordsOnly = question.options.length === 0;
  const otherOpen = wordsOnly || draft.otherOn;
  // Its own radio group: the same card can be on screen twice (the chat and a task's box).
  const name = `${useId()}:${props.cardId}:${question.id}`;
  const inputType = question.multiSelect ? "checkbox" : "radio";

  function pick(label: string): void {
    props.onChange((current) => question.multiSelect
      ? { ...current, selected: current.selected.includes(label) ? current.selected.filter((item) => item !== label) : [...current.selected, label] }
      : { ...current, selected: [label], otherOn: false });
  }

  function pickOther(): void {
    props.onChange((current) => question.multiSelect
      ? { ...current, otherOn: !current.otherOn }
      : { ...current, selected: [], otherOn: true });
  }

  const pictures = useOptionPictures({
    conversationId: props.conversationId ?? "", question: shown.question, several: question.multiSelect,
    options: question.options.map(({ label, picture }, index) => ({
      label: shown.options[index]!.label, description: shown.options[index]!.description, isChosen: draft.selected.includes(label), ...(picture ? { picture } : {})
    })),
    onPick: props.submitting ? undefined : (index) => pick(question.options[index]!.label)
  });

  return (
    <div className="chat-question" data-question-id={question.id}>
      {props.label && <span className="chat-question-header">{props.label}</span>}
      <p className="chat-choice-question chat-question-text">{linked ? <LinkedText text={linked} /> : shown.question}</p>
      {!wordsOnly && (
        <div className="chat-choice-options" role={question.multiSelect ? "group" : "radiogroup"} aria-label={shown.question} {...pictures.list}>
          {question.options.map((option, index) => {
            const { label, description } = shown.options[index]!;
            const selected = draft.selected.includes(option.label);
            return pictures.tile(index, (
              <label className={`chat-choice-option ${selected ? "selected" : ""}`} key={option.label}>
                <input type={inputType} name={name} checked={selected} disabled={props.submitting} onChange={() => pick(option.label)} />
                <span className="chat-choice-num" aria-hidden="true">{index + 1}.</span>
                <span className="chat-choice-option-body">
                  <span className="chat-choice-option-title"><strong>{label}</strong></span>
                  {description && <span className="chat-choice-option-description">{description}</span>}
                </span>
              </label>
            ));
          })}
          {question.allowsOther && (
            <label className={`chat-choice-option custom-answer-option ${draft.otherOn ? "selected" : ""}`}>
              <input type={inputType} name={name} checked={draft.otherOn} disabled={props.submitting} onChange={pickOther} />
              <span className="chat-choice-num chat-choice-custom-icon" aria-hidden="true"><PencilLineIcon size={14} /></span>
              <span className="chat-choice-option-body">
                <span className="chat-choice-option-title"><strong>{t("Write your own answer")}</strong></span>
              </span>
            </label>
          )}
        </div>
      )}
      {otherOpen && (question.secret
        ? (
          <input
            type="password"
            className="chat-question-field chat-question-secret"
            aria-label={t("Your answer")}
            placeholder={t("Hidden as you type")}
            value={draft.other}
            disabled={props.submitting}
            onChange={(event) => { const value = event.target.value; props.onChange((current) => ({ ...current, other: value })); }}
          />
        )
        : (
          <DictatedField
            className="chat-question-field"
            aria-label={t("Your answer")}
            placeholder={t("Your answer")}
            rows={2}
            value={draft.other}
            disabled={props.submitting}
            names={[props.spokenName]}
            onValueChange={(other) => props.onChange((current) => ({ ...current, other }))}
          />
        ))}
      {(draft.selected.length > 0 || draft.otherOn) && (
        <Textarea
          className="chat-question-field"
          aria-label={t("Add a note")}
          placeholder={t("Add a note (optional)")}
          rows={1}
          value={draft.note}
          disabled={props.submitting}
          onChange={(event) => { const value = event.target.value; props.onChange((current) => ({ ...current, note: value })); }}
        />
      )}
    </div>
  );
}

