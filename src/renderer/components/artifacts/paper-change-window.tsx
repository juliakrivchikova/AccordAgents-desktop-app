import { useEffect, useMemo, useState } from "react";

import type { ComparisonQuestion } from "@/components/content/document-comparison";
import { Button } from "@/components/ui/button";
import { useDelayedFlag } from "@/components/ui/delayed";
import { Textarea } from "@/components/ui/textarea";
import { answerText, decisionCards } from "../../../shared/decisionCards";
import type { ComparedTexts } from "../../../shared/documentComparison";
import { WHAT_INSTEAD } from "../../../shared/lockedChangeWords";
import type { ArtifactFile, PaperChange, PublishedArtifactReadResult } from "../../../shared/types";
import { t, tMessage, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { PictureCommentsContext } from "../comments/commentable-picture";
import { readPaperText } from "./artifact-detail-loader";
import { ComparisonWindow } from "./comparison-window";
import { ReadQuestion, usePaperParts } from "./decision-card";
import { PaperFilesContext } from "./paper-picture";

/** A press meant for what stood under the window as it came answers nothing. */
export const SETTLES_MS = 600;

interface PaperChangeWindowProps {
  /** The Draft as she has it. */
  detail: PublishedArtifactReadResult;
  change: PaperChange;
  /** Reads the paper again once she has decided. */
  onDecided: () => void;
}

/**
 * A member changed the Draft the User has open: it stays as she has it until
 * she accepts or declines the whole change, here or on another device. Left
 * undecided, it is there again whenever she opens the paper.
 */
export const PaperChangeWindow = ({ detail, change, onDecided }: PaperChangeWindowProps): JSX.Element | null => {
  useLocale();
  const { summary: { id: artifactId, conversationId, name }, version: { versionEventId, content }, decisions, files } = detail;
  const { from, to } = change;
  const parts = usePaperParts();
  const [texts, setTexts] = useState<ComparedTexts | "unread">();
  const [tries, setTries] = useState(0);
  const current = versionEventId === from ? content : undefined;
  useEffect(() => {
    let isCurrent = true;
    const read = (revision: string): Promise<string | undefined> => readPaperText(window.consensus, { conversationId, artifactId }, `revision:${revision}`).then((text) => text?.content);
    void Promise.all([current ?? read(from), read(to)]).then(([before, after]) => {
      if (isCurrent) setTexts(before === undefined || after === undefined ? "unread" : { before, after });
    });
    return () => { isCurrent = false; };
  }, [conversationId, artifactId, from, to, current, tries]);

  const isRead = texts !== undefined && texts !== "unread";
  const before = isRead ? texts.before : undefined;
  const question = useMemo((): ComparisonQuestion => {
    const known = new Set(decisionCards(before ?? "").map(({ id }) => id));
    return (card, side) => {
      const answer = decisions?.find(({ id }) => id === card.id)?.answer;
      if (side === "after" && !known.has(card.id)) return <ReadQuestion card={card} state={t("New question")} />;
      return <ReadQuestion card={card} chosen={answer?.option} state={answer && t("You chose «{answer}»", { answer: answerText(answer) })} />;
    };
  }, [before, decisions]);
  const paper = useMemo(() => {
    const now = change.files ?? [];
    return { conversationId, files: [...now, ...(files ?? []).filter(({ id }: ArtifactFile) => !now.some((file) => file.id === id))] };
  }, [conversationId, files, change.files]);
  if (texts === undefined) return null;
  return (
    <PaperFilesContext.Provider value={paper}>
      {/* They are compared, not commented on. */}
      <PictureCommentsContext.Provider value={undefined}>
        <ComparisonWindow open title={t("This paper has changed")} paperName={name} why={change.note} change={isRead ? texts : undefined} parts={parts} question={question}>
          {!isRead && (
            <p className="paper-change-unread" role="alert">
              {t("Could not read the change")} <Button type="button" variant="outline" size="sm" onClick={() => setTries(tries + 1)}>{t("Retry")}</Button>
            </p>
          )}
          <ChangeAnswer detail={detail} change={change} isRead={isRead} onDecided={onDecided} />
        </ComparisonWindow>
      </PictureCommentsContext.Provider>
    </PaperFilesContext.Provider>
  );
};

/** All of the change or nothing of it. Declining, she may say what is wrong. */
const ChangeAnswer = ({ detail: { summary: { id: artifactId, conversationId } }, change, isRead, onDecided }: PaperChangeWindowProps & { isRead: boolean }): JSX.Element => {
  /** What she writes once she declines. */
  const [words, setWords] = useState<string>();
  const [deciding, setDeciding] = useState(false);
  const [problem, setProblem] = useState<string>();
  const isSettled = useDelayedFlag(true, SETTLES_MS);
  const decide = async (accept: boolean): Promise<void> => {
    if (!isSettled || deciding) return;
    setDeciding(true);
    setProblem(undefined);
    const said = accept ? undefined : words?.trim();
    try {
      const result = await window.consensus.decidePaperChange({ conversationId, artifactId, changeId: change.id, accept, ...(said ? { words: said } : {}) });
      if (result.ok) return onDecided();
      setProblem(result.error.message);
    } catch (cause) {
      setProblem(cleanIpcError(cause));
    }
    setDeciding(false);
  };
  return (
    <div className="lock-request-answer">
      {problem && <p className="comment-box-error" role="alert">{tMessage(problem)}</p>}
      {words !== undefined && (
        <Textarea autoFocus className="min-h-14" rows={2} aria-label={t(WHAT_INSTEAD)} placeholder={t(WHAT_INSTEAD)} value={words} readOnly={deciding}
          onChange={(event) => setWords(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void decide(false);
          }} />
      )}
      <div className="lock-request-buttons">
        {/* Each its own button: a second press on Decline does not send what she had no time to write. */}
        {words !== undefined ? (
          <>
            <Button key="back" type="button" variant="outline" disabled={deciding} onClick={() => setWords(undefined)}>{t("Cancel")}</Button>
            <Button key="send" type="button" disabled={deciding} onClick={() => void decide(false)}>{t("Decline")}</Button>
          </>
        ) : (
          <>
            <Button key="decline" type="button" variant="outline" disabled={deciding} onClick={() => { if (isSettled) setWords(""); }}>{t("Decline")}</Button>
            <Button key="accept" type="button" disabled={deciding || !isRead} onClick={() => void decide(true)}>{t("Accept")}</Button>
          </>
        )}
      </div>
    </div>
  );
};
