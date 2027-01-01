import { t, useLocale } from "@/renderer/lib/i18n";
import type { TaskCard } from "../../../shared/taskCards";
import { shownAnswer, shownQuestionLine } from "../chat/question-words";

/** Answers the task's member has not gone on with yet (it is busy, or its
 *  machine is off): each question, its answer and who gave it. Those to a
 *  paper's questions stand in the paper: here only that it has them all. */
export const TaskAnsweredCards = ({ cards = [] }: { cards: readonly TaskCard[] | undefined }): JSX.Element | null => {
  useLocale();
  const asks = new Set(cards.flatMap((card) => card.state === "open" && card.paper ? [card.paper.artifactId] : []));
  const answered = cards.filter((card) => card.state === "answered" && !asks.has(card.paper?.artifactId ?? ""));
  const shown = [...new Map(answered.map((card) => [card.paper?.artifactId ?? card.id, card])).values()];
  if (!shown.length) return null;
  return (
    <section className="task-answered" aria-label={t("Answered, not taken yet")} data-testid="task-answered">
      {shown.map((card) => (
        <div key={card.id}>
          <p className="task-card-question">{card.paper?.name ?? shownQuestionLine(card, card.question)}</p>
          <p className="task-card-note">
            {card.paper ? t("Your answers are sent. {target} has not taken them yet.", { target: card.to }) : t("{answer} · {who} · {target} has not taken it yet", {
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
