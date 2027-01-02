import { useEffect, useState } from "react";
import { ListChecksIcon, PencilLineIcon } from "@phosphor-icons/react";

import { Fold } from "@/components/ui/fold";
import { t, useLocale } from "@/renderer/lib/i18n";
import { CHAT_CUSTOM_CHOICE_OPTION_ID, type ChatPendingChoice } from "../../../shared/types";
import { choiceOutcome, usedChoiceView } from "../../../shared/usedCards";
import { useCardSettleClass } from "./chat-answered-cards";
import { ChatUsedCardBody } from "./chat-used-card-body";
import { ChatCardRow } from "./chat-card-row";
import { ChatCardField } from "./chat-card-field";
import type { ChatChoiceResponse } from "./chat-message-item-props";
import { useSessionsViewLabel, useSessionsViewText } from "./chat-sessions-links";
import { useAttachedFiles } from "./use-attached-files";

export function ChatChoiceCard(props: {
  choice: ChatPendingChoice;
  requesterLabel: string;
  submitting: boolean;
  /** Its chat, which keeps what is attached to the answer. */
  conversationId?: string;
  onConfirm: (response: ChatChoiceResponse) => void;
}): JSX.Element {
  useLocale();
  const { choice, submitting, onConfirm } = props;
  // The sessions view names the main session by nothing and a member by its
  // task: the "who" and every sentence about it follow.
  const appText = useSessionsViewText();
  const requesterLabel = useSessionsViewLabel()(props.requesterLabel);
  const [draftSelection, setDraftSelection] = useState(choice.selectedOptionId ?? choice.recommendedOptionId ?? "");
  const [customAnswer, setCustomAnswer] = useState(choice.customAnswer ?? "");
  const [note, setNote] = useState(choice.note ?? "");
  // A used choice opened to what it asked and what was answered (the User,
  // 2026-12-13); this window's own state.
  const [open, setOpen] = useState(false);
  const settleClass = useCardSettleClass(choice.id);
  const selectedOptionId = draftSelection;
  const isCustomSelected = selectedOptionId === CHAT_CUSTOM_CHOICE_OPTION_ID;
  const selectedOption = choice.options.find((option) => option.id === selectedOptionId);
  const requesterMention = props.requesterLabel.startsWith("@")
    ? props.requesterLabel
    : props.requesterLabel === "You" || props.requesterLabel === t("You")
      ? t("User")
      : props.requesterLabel;
  const canCancel = !submitting;
  const { files, attached, isReady } = useAttachedFiles();
  const canConfirm = !submitting && isReady && (isCustomSelected ? Boolean(customAnswer.trim() || attached) : Boolean(selectedOption));

  useEffect(() => {
    setDraftSelection(choice.selectedOptionId ?? choice.recommendedOptionId ?? "");
    setCustomAnswer(choice.customAnswer ?? "");
    setNote(choice.note ?? "");
  }, [choice.id, choice.status, choice.selectedOptionId, choice.recommendedOptionId, choice.customAnswer, choice.note]);

  // Answered, cancelled or expired: one line, like a folded urgent alert
  // (the User, 2026-11-16) -- what was asked, then who asked and how it
  // ended; a click opens the card as it asked, read-only, with the answer.
  const outcome = choiceOutcome(choice);
  if (outcome) {
    const outcomeText = outcome.own ? t(outcome.own) : outcome.text;
    return (
      <section className={`chat-choice-card is-folded${open ? " is-open" : ""}${settleClass}`} aria-label={t("{title}: {outcome}", { title: choice.title, outcome: outcomeText })}>
        <ChatCardRow icon={ListChecksIcon} preview={choice.title} open={open} onToggle={() => setOpen((current) => !current)}
          outcome={`${requesterLabel ? `${requesterLabel} · ` : ""}${outcomeText}`} at={outcome.at} />
        <Fold open={open} motion="fade">{() => <ChatUsedCardBody view={usedChoiceView(choice)} conversationId={props.conversationId} ended={choice.status === "selected" ? t("Answered") : outcomeText} />}</Fold>
      </section>
    );
  }

  function cancelChoice(): void {
    if (!canCancel) {
      return;
    }
    onConfirm({ cancel: true });
  }

  function confirmChoice(): void {
    if (!canConfirm) {
      return;
    }
    if (isCustomSelected) {
      onConfirm({
        selectedOptionId: CHAT_CUSTOM_CHOICE_OPTION_ID,
        customAnswer: customAnswer.trim(),
        ...(attached ? { inputs: attached } : {})
      });
      return;
    }
    if (selectedOption) {
      onConfirm({
        selectedOptionId: selectedOption.id,
        note: note.trim() || undefined,
        ...(attached ? { inputs: attached } : {})
      });
    }
  }

  const cancelButton = (
    <button type="button" className="chat-choice-cancel" disabled={submitting} onClick={cancelChoice}>
      {t("Cancel")}
    </button>
  );

  return (
    <section className="chat-choice-card" aria-label={choice.title}>
      <div className="chat-choice-head">
        <div className="chat-choice-title-block">
          <h3>{choice.title}</h3>
          <p className="chat-choice-question">{choice.question}</p>
        </div>
      </div>
      <div className="chat-choice-options" role="radiogroup" aria-label={choice.question}>
        {choice.options.map((option, index) => {
          const selected = selectedOptionId === option.id;
          return (
            <label className={`chat-choice-option ${selected ? "selected" : ""}`} key={option.id}>
              <input
                type="radio"
                name={choice.id}
                checked={selected}
                disabled={submitting}
                onChange={() => setDraftSelection(option.id)}
              />
              <span className="chat-choice-num" aria-hidden="true">{index + 1}.</span>
              <span className="chat-choice-option-body">
                <span className="chat-choice-option-title">
                  <strong>{option.label}</strong>
                  {choice.recommendedOptionId === option.id && <small className="chat-choice-recommended-chip">{t("Recommended")}</small>}
                </span>
                {option.description && <span className="chat-choice-option-description">{option.description}</span>}
              </span>
            </label>
          );
        })}
        <label className={`chat-choice-option custom-answer-option ${isCustomSelected ? "selected" : ""}`}>
          <input
            type="radio"
            name={choice.id}
            checked={isCustomSelected}
            disabled={submitting}
            onChange={() => setDraftSelection(CHAT_CUSTOM_CHOICE_OPTION_ID)}
          />
          <span className="chat-choice-num chat-choice-custom-icon" aria-hidden="true">
            <PencilLineIcon size={14} />
          </span>
          <span className="chat-choice-option-body">
            <span className="chat-choice-option-title">
              <strong>{t("Write your own answer")}</strong>
            </span>
            <span className="chat-choice-option-description">{appText(t("None of the suggestions fit — type your own direction for {requester}.", { requester: requesterMention }))}</span>
          </span>
        </label>
      </div>
      {isCustomSelected || selectedOption ? (
        <ChatCardField
          key={isCustomSelected ? "answer" : "note"}
          value={isCustomSelected ? customAnswer : note}
          onChange={isCustomSelected ? setCustomAnswer : setNote}
          label={t(isCustomSelected ? "Your answer" : "Add a note")}
          placeholder={t(isCustomSelected ? "Your answer" : "Add a note (optional)")}
          submitting={submitting}
          canSend={canConfirm}
          files={files}
          onSend={confirmChoice}
        >
          {cancelButton}
        </ChatCardField>
      ) : (
        <div className="chat-choice-actions">{cancelButton}</div>
      )}
    </section>
  );
}
