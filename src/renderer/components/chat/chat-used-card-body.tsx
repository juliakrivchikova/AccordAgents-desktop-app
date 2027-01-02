import { CheckIcon } from "@phosphor-icons/react";

import { cn } from "@/lib/utils";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { UsedCardOption, UsedCardView } from "../../../shared/usedCards";
import { MarkdownText } from "../content/markdown-text";
import { AttachedToAnswer } from "./attached-to-answer";
import { ChatTime } from "./chat-time";
import { useSessionsViewText } from "./chat-sessions-links";
import { useOptionPictures } from "./option-pictures";

/**
 * An answered card, opened (the User, 2026-12-13): the card as it asked,
 * read-only, what was picked marked, the words typed beside it, then how it
 * ended, who answered and when. Built from shared/usedCards.ts, which the
 * phone draws the same way.
 */
export function ChatUsedCardBody(props: {
  view: UsedCardView;
  /** Its chat, which keeps the pictures of its options; absent for a card that has none. */
  conversationId?: string;
  /** How it ended, as its line says it. */
  ended: string;
  /** Why it ended so, when the line has more to say. */
  reason?: string;
}): JSX.Element {
  useLocale();
  const { view } = props;
  const appText = useSessionsViewText();
  const endedBase = view.ended ? t(view.ended) : props.ended;
  const endedLine = view.by === "main"
    ? t("{ended} by the main session", { ended: endedBase })
    : view.by === "you"
      ? t("{ended} by you", { ended: endedBase })
      : endedBase;
  const reason = props.reason && !view.words?.some((word) => word.text === props.reason) ? props.reason : undefined;
  // A question left out of an answer says so; a card nobody answered does not
  // repeat it under each question.
  const answered = view.questions?.some((question) => question.own || question.ownHidden || question.attached || question.options.some((option) => option.picked));
  return (
    <div className="chat-used-card-body">
      {view.summary && <p className="chat-used-card-summary">{appText(view.summary)}</p>}
      {view.details && view.details.length > 0 && <pre className="chat-used-card-code">{view.details.join("\n")}</pre>}
      {view.plan && <UsedPlan plan={view.plan} />}
      {view.questions?.map((question) => (
        <div className="chat-used-card-question" key={question.id}>
          {question.header && <span className="chat-used-card-chip">{question.header}</span>}
          <p className="chat-used-card-summary">{question.question}</p>
          {question.options.length > 0 && <UsedOptions options={question.options} question={question.question} conversationId={props.conversationId} />}
          {question.ownHidden && <UsedWords label={t("Your answer")} text={t("Hidden: a secret answer is not kept.")} muted />}
          {question.own && <UsedWords label={t("Your answer")} text={question.own} />}
          {question.note && <UsedWords label={t("Note")} text={question.note} />}
          <AttachedToAnswer attached={question.attached} conversationId={props.conversationId} />
          {answered && !question.ownHidden && !question.own && !question.attached && question.options.every((option) => !option.picked) && (
            <p className="chat-used-card-muted">{t("Not answered")}</p>
          )}
        </div>
      ))}
      {view.options && view.options.length > 0 && <UsedOptions options={view.options} />}
      {view.words?.map((word) => <UsedWords key={word.label} label={t(word.label)} text={word.text} />)}
      <AttachedToAnswer attached={view.attached} conversationId={props.conversationId} />
      <p className="chat-used-card-ended">
        {appText(endedLine)}
        {view.at && <> · <ChatTime at={view.at} /></>}
      </p>
      {reason && <p className="chat-used-card-muted">{appText(reason)}</p>}
    </div>
  );
}

function UsedOptions({ options, question = "", conversationId = "" }: { options: UsedCardOption[]; question?: string; conversationId?: string }): JSX.Element {
  useLocale();
  const pictures = useOptionPictures({
    conversationId, question, options: options.map(({ label, description, picture, picked, recommended }) => ({ label, description, isChosen: picked === true, isRecommended: recommended === true, ...(picture ? { picture } : {}) }))
  });
  return (
    <ol className="chat-used-card-options" {...pictures.list}>
      {options.map((option, index) => (
        <li key={option.id} className={cn(option.picked && "is-picked", option.picture && "option-tile")}>
          {pictures.picture(index)}
          <span className="chat-used-card-mark" aria-hidden="true">
            {option.picked ? <CheckIcon size={12} weight="bold" /> : `${index + 1}.`}
          </span>
          <span className="chat-used-card-option">
            <span className="chat-used-card-option-title">
              {option.picked && <span className="sr-only">{`${t("Picked:")} `}</span>}
              <strong>{option.label}</strong>
              {option.recommended && <small className="chat-used-card-chip">{t("Recommended")}</small>}
            </span>
            {option.description && <span className="chat-used-card-muted">{option.description}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

function UsedWords(props: { label: string; text: string; muted?: boolean }): JSX.Element {
  return (
    <div className="chat-used-card-words">
      <span className="chat-used-card-words-label">{props.label}</span>
      <p className={props.muted ? "chat-used-card-muted" : undefined}>{props.text}</p>
    </div>
  );
}

function UsedPlan(props: { plan: NonNullable<UsedCardView["plan"]> }): JSX.Element {
  useLocale();
  const { plan } = props;
  return (
    <div className="chat-used-card-plan">
      {plan.text ? <MarkdownText content={plan.text} /> : <p className="chat-used-card-muted">{t("The plan was not kept with this card.")}</p>}
      {(plan.cut || plan.path) && (
        <p className="chat-used-card-muted">
          {plan.cut ? `${t("The plan is cut here.")} ` : ""}
          {plan.path ? t("Plan file: {path}", { path: plan.path }) : ""}
        </p>
      )}
    </div>
  );
}
