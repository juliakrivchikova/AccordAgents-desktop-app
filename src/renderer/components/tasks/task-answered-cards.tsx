import type { TaskCard } from "../../../shared/taskCards";

/** Answers the task's member has not gone on with yet (it is busy, or its
 *  machine is off): each question, its answer and who gave it. */
export const TaskAnsweredCards = ({ cards }: { cards: readonly TaskCard[] | undefined }): JSX.Element | null => {
  const answered = cards?.filter((card) => card.state === "answered") ?? [];
  if (!answered.length) return null;
  return (
    <section className="task-answered" aria-label="Answered, not taken yet" data-testid="task-answered">
      {answered.map((card) => (
        <div key={card.id}>
          <p className="task-card-question">{card.question}</p>
          <p className="task-card-note">{card.answer} · {card.answeredBy === "User" ? "you" : "main session"} · {card.to} has not taken it yet</p>
        </div>
      ))}
    </section>
  );
};
