import { CHAT_CUSTOM_CHOICE_OPTION_ID, type ChatPendingChoice, type ChatUserQuestion } from "../../../shared/types";
import type { ChatChoiceResponse } from "../chat/chat-message-item";
import { areRead, EMPTY_QUESTION_DRAFT, type QuestionDraft } from "../chat/question-draft";
import { attachedInputsOf } from "../chat/use-attached-files";

/** A member's choice as one question, so the task's box draws it as it
 *  draws a CLI's question: its options, one at a time, and her own answer. */
export function choiceQuestion(choice: ChatPendingChoice): ChatUserQuestion {
  const labels = choiceLabels(choice);
  return {
    id: choice.id,
    question: choice.question,
    options: choice.options.map((option, index) => ({ label: labels[index]!, ...(option.description ? { description: option.description } : {}) })),
    multiSelect: false,
    allowsOther: true
  };
}

/** Its options' labels, the recommended one marked "(Recommended)" as a CLI
 *  marks it, a repeated one numbered: a question's options are told apart
 *  by their labels, a choice's by their ids. */
function choiceLabels(choice: ChatPendingChoice): string[] {
  const taken = new Set<string>();
  return choice.options.map((option, index) => {
    const base = option.id === choice.recommendedOptionId ? `${option.label} (Recommended)` : option.label;
    let label = base;
    for (let number = index + 1; taken.has(label); number += 1) label = `${base} (${number})`;
    taken.add(label);
    return label;
  });
}

/** What the choice starts with, as the chat's card: what was picked or
 *  written before with its note, else what it recommends. */
export function choiceDraft(choice: ChatPendingChoice): QuestionDraft {
  const note = choice.note ?? "";
  if (choice.selectedOptionId === CHAT_CUSTOM_CHOICE_OPTION_ID) return { ...EMPTY_QUESTION_DRAFT, otherOn: true, other: choice.customAnswer ?? "", note };
  const index = choice.options.findIndex((option) => option.id === (choice.selectedOptionId ?? choice.recommendedOptionId));
  return { ...EMPTY_QUESTION_DRAFT, ...(index >= 0 ? { selected: [choiceLabels(choice)[index]!] } : {}), note };
}

/** The answer the draft makes, or nothing while there is none to send. */
export function choiceResponse(choice: ChatPendingChoice, draft: QuestionDraft): ChatChoiceResponse | undefined {
  const note = draft.note.trim();
  const inputs = attachedInputsOf(draft.files);
  if (!areRead(draft.files)) return undefined;
  const more = { ...(note ? { note } : {}), ...(inputs ? { inputs } : {}) };
  if (draft.otherOn) {
    const answer = draft.other.trim();
    return answer || inputs ? { selectedOptionId: CHAT_CUSTOM_CHOICE_OPTION_ID, customAnswer: answer, ...more } : undefined;
  }
  const index = choiceLabels(choice).findIndex((label) => draft.selected.includes(label));
  return index >= 0 ? { selectedOptionId: choice.options[index]!.id, ...more } : undefined;
}
