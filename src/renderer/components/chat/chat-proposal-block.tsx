import { useId, useState } from "react";
import { PencilLineIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { ChatUserQuestionSet, GivenAnswers } from "../../../shared/types";
import { USER_QUESTION_ANSWER_MAX_CHARS, proposalParts } from "../../../shared/userQuestions";
import { useSendSpoken } from "./speaking-field";
import { useAttachedFiles } from "./use-attached-files";
import { WritingField } from "./writing-field";

interface ChatProposalBlockProps {
  set: ChatUserQuestionSet;
  /** Its words as the User reads them, where the app wrote some of them. */
  shown: ChatUserQuestionSet;
  submitting: boolean;
  onAnswer: (answers: GivenAnswers) => void;
}

/** A long answer wraps in its button. */
const LABEL = "h-auto min-h-7 max-w-full shrink py-1 whitespace-normal";

/** A member's proposal (the User, 2026-12-26): what it is about, its one
 *  question, and a button per answer, the recommended one at the right end;
 *  "Own answer" puts a field in their place. The task's waiting box draws it
 *  too. */
export const ChatProposalBlock = ({ set, shown, submitting, onAnswer }: ChatProposalBlockProps): JSX.Element | null => {
  useLocale();
  const [words, setWords] = useState<string>();
  const question = set.questions[0];
  const read = shown.questions[0];
  const name = useId();
  const own = words?.trim().slice(0, USER_QUESTION_ANSWER_MAX_CHARS);
  const { files, attached, isReady, clear } = useAttachedFiles();
  const canSubmit = Boolean(own || attached) && isReady && !submitting;
  const submit = useSendSpoken(name, () => { if (question && canSubmit) onAnswer({ [question.id]: { selected: [], ...(own ? { other: own } : {}), ...(attached ? { inputs: attached } : {}) } }); });
  if (!question || !read) return null;
  const { about, ask } = proposalParts(read.question);
  return (
    <div className="chat-proposal" data-testid="chat-proposal">
      {about && <p className="chat-proposal-about">{about}</p>}
      <p className="chat-proposal-ask">{ask}</p>
      {words !== undefined && (
        <WritingField aria-label={t("Your answer")} placeholder={t("Your answer")} rows={2} autoFocus value={words} disabled={submitting}
          names={[name]} files={question.paper ? undefined : files} onValueChange={setWords} />
      )}
      <div className="chat-proposal-actions">
        {words !== undefined ? (
          <>
            <Button type="button" size="sm" variant="ghost" disabled={submitting} onClick={() => { clear(); setWords(undefined); }}>{t("Back")}</Button>
            <Button type="button" size="sm" disabled={!canSubmit && !(submit.isSpeaking && !submitting)} onClick={submit.send}>{t("Submit")}</Button>
          </>
        ) : (
          <>
            {question.allowsOther && (
              <Button type="button" size="sm" variant="ghost" disabled={submitting} onClick={() => setWords("")}><PencilLineIcon aria-hidden="true" />{t("Own answer")}</Button>
            )}
            {question.options.map((option, index) => ({ option, words: read.options[index] ?? option })).reverse().map(({ option, words: label }) => (
              <Button key={option.label} type="button" size="sm" title={label.description} disabled={submitting}
                {...(option === question.options[0] ? { className: LABEL } : { variant: "outline", className: `${LABEL} bg-transparent` })}
                onClick={() => onAnswer({ [question.id]: { selected: [option.label] } })}>
                {label.label}
              </Button>
            ))}
          </>
        )}
      </div>
    </div>
  );
};
