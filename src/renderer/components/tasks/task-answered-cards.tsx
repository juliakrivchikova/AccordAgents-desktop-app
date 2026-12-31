import { t, useLocale } from "@/renderer/lib/i18n";
import type { TaskCard } from "../../../shared/taskCards";
import { shownAnswer, shownQuestionLine } from "../chat/question-words";

/** Answers the task's member has not gone on with yet (it is busy, or its
 *  machine is off): each question, its answer and who gave it. */
export const TaskAnsweredCards = ({ cards }: { cards: readonly TaskCard[] | undefined }): JSX.Element | null => {
  useLocale();
  const answered = cards?.filter((card) => card.state === "answered") ?? [];
  if (!answered.length) return null;
  return (
    <section className="task-answered" aria-label={t("Answered, not taken yet")} data-testid="task-answered">
      {answered.map((card) => (
        <div key={card.id}>
          <p className="task-card-question">{shownQuestionLine(card, card.question)}</p>
          <p className="task-card-note">
            {t("{answer} · {who} · {target} has not taken it yet", {
              answer: shownAnswer(card, card.answer ?? ""),
              who: t(card.answeredBy === "User" ? "you" : "main session"),
              target: card.to
            })}
          </p>
        </div>
      ))}
    </section>
  );
};
