import { createContext, useContext } from "react";
import { SealCheckIcon, FilesIcon, FileTextIcon } from "@phosphor-icons/react";
import { ARTIFACT_USER_MEMBER, type ChatMessage } from "../../../shared/types";
import { ARTIFACT_NOTE_MESSAGE_SOURCE, artifactSummaryStatusLabel, decisionsNeeded } from "../../../shared/artifacts";
import { artifactNoteActorLabel, artifactNoteVerb, artifactNoteVerbAlone, artifactNoteVersion, isDraftNote, parseArtifactNoteCard, type ArtifactNoteCard } from "../../../shared/artifactNoteCard";
import type { ArtifactNoteProgress } from "../../../shared/artifactNoteProgress";
import { CHAT_REACTION_EMOJIS } from "../../../shared/chatReactions";
import { ALLOWED_CHANGE_NOTE } from "../../../shared/lockedChange";
import { paperStatusLabel } from "../../../shared/paperStatus";
import { ArtifactsContext } from "../artifacts/artifacts-context";
import { ChatMessageReactionList } from "./chat-message-reactions";
import { formatChatTime } from "./chat-format";
import { ChatFullMoment } from "./chat-time";
import { useSessionsViewLabel } from "./chat-sessions-links";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, useLocale, appSentence, tOwn } from "@/renderer/lib/i18n";

/** The card for a message that is an artifact note; anything else keeps the message row. */
export function artifactNoteCardForMessage(message: Pick<ChatMessage, "role" | "content" | "metadata">): ArtifactNoteCard | undefined {
  if (message.role !== "system" || message.metadata?.appMessageSource !== ARTIFACT_NOTE_MESSAGE_SOURCE) {
    return undefined;
  }
  return parseArtifactNoteCard(message.content);
}

/** The marks each artifact note shows, by message id, for the chat on screen. */
export const ArtifactNoteProgressContext = createContext<ReadonlyMap<string, ArtifactNoteProgress> | undefined>(undefined);

/** The notes that tell of their paper's Draft as it is now (newestDraftNotes). */
export const NewestDraftNotesContext = createContext<ReadonlySet<string> | undefined>(undefined);

/** Shown as a tag: "published v1", "revised Draft". */
const versionTagOf = (version: number | undefined, card: ArtifactNoteCard): string | undefined =>
  isDraftNote(card) ? t("Draft") : version === undefined || card.action === "created" ? undefined : `v${version}`;

const REMOVED_QUESTION = /(?:^|\s)Removed the question "(.*?)", which you answered "(.*?)"\.(?=\s|$)/gs;

/** What its member says of a version, and under it the questions it took out that the User had answered: those words are the app's. */
const NoteBody = ({ note }: { note: string }): JSX.Element => {
  const removed = [...note.matchAll(REMOVED_QUESTION)];
  const said = removed.length ? note.replace(REMOVED_QUESTION, "").trim() : note;
  return (
    <>
      {said && <span className="chat-artifact-note-body">{tOwn(said, ALLOWED_CHANGE_NOTE)}</span>}
      {removed.map(([all, question = "", answer = ""]) => (
        <span key={all} className="chat-artifact-note-body">{t("Removed the question “{question}”. You had answered: {answer}", { question, answer })}</span>
      ))}
    </>
  );
};

/** What the card's delayed tooltip says: the artifact as it is now, and who
 *  has given a draft or a signature so far. */
function artifactNoteHint(name: string, status: string | undefined, progress: ArtifactNoteProgress | undefined,
  nameOf: (label: string) => string): string[] {

  const lines = [status ? t("Open “{name}”: {status}", { name, status }) : t("Open “{name}”", { name })];
  if (progress) {
    const given = progress.done.map((actor) => {
      const label = nameOf(artifactNoteActorLabel(actor));
      return label === "You" || label === "Chat Assistant" ? t(label) : label;
    }).filter(Boolean).join(", ");
    const done = progress.done.length;
    const total = progress.total;
    lines.push(progress.kind === "drafts"
      ? given ? t("Proposals {done} of {total}: {given}", { done, total, given }) : t("Proposals {done} of {total}", { done, total })
      : given ? t("Signed {done} of {total}: {given}", { done, total, given }) : t("Signed {done} of {total}", { done, total }));
  }
  return lines;
}

function ArtifactNoteMarks(props: { progress: ArtifactNoteProgress }): JSX.Element {
  useLocale();
  const { progress } = props;
  const Icon = progress.kind === "drafts" ? FileTextIcon : SealCheckIcon;
  const slots = Array.from({ length: progress.total }, (_, index) => progress.done[index]);
  const summary = progress.kind === "drafts"
    ? t("Proposals {done} of {total}", { done: progress.done.length, total: progress.total })
    : t("Signed {done} of {total}", { done: progress.done.length, total: progress.total });
  return (
    <span className={`chat-artifact-note-marks${progress.total > 4 ? " is-many" : ""}`} role="img" aria-label={summary}>
      {slots.map((actor, index) => {
        const given = actor !== undefined;
        const state = given ? (progress.complete ? "is-complete" : "is-given") : "";
        return (
          <span className={`chat-artifact-note-mark ${state}`} key={index}>
            <Icon size={16} aria-hidden />
          </span>
        );
      })}
    </span>
  );
}

// An artifact note on the timeline: a card with no avatar or author line —
// who did what leads it, the artifact's current name and the time follow, so
// a rename shows everywhere at once; activating the card opens the artifact.
// On the right, one mark per member whose draft or signature it waits for.
// Reactions members left on the note stay under it, as under any message.
export function ChatArtifactNoteCard(props: {
  message: Pick<ChatMessage, "id" | "createdAt" | "metadata">;
  card: ArtifactNoteCard;
  onToggleReaction: (messageId: string, emoji: string) => void;
}): JSX.Element {
  useLocale();
  const { card, message } = props;
  const artifacts = useContext(ArtifactsContext);
  const progress = useContext(ArtifactNoteProgressContext)?.get(message.id);
  const summary = artifacts?.byId.get(card.artifactId);
  const name = summary?.name ?? card.label;
  const actorClass = card.actor === ARTIFACT_USER_MEMBER ? "chat-artifact-note-actor" : "chat-artifact-note-actor chat-mention";
  const isNewestDraft = useContext(NewestDraftNotesContext)?.has(message.id) && summary?.paper?.status === "draft";
  const version = artifactNoteVersion(card);
  const versionTag = versionTagOf(version, card);
  // The sessions view names a member by its task and the main session by
  // nothing: "Revised v3" then.
  const nameOf = useSessionsViewLabel();
  const rawActorName = nameOf(artifactNoteActorLabel(card.actor));
  const actorName = rawActorName === "You" || rawActorName === "Chat Assistant" ? t(rawActorName) : rawActorName;
  const hint = artifactNoteHint(name, summary ? t(summary.paper && summary.lifecycle === "published" ? paperStatusLabel(summary) : artifactSummaryStatusLabel(summary)) : undefined, progress, nameOf);
  const verb = artifactNoteVerb(card.action);
  const details = versionTag ? card.details.slice(1) : card.details;
  const reactions = CHAT_REACTION_EMOJIS
    .map((emoji) => ({ emoji, reactors: message.metadata?.reactions?.[emoji] ?? [] }))
    .filter((entry) => entry.reactors.length > 0);
  return (
    <article data-message-id={message.id} className="chat-artifact-note">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="chat-artifact-note-card"
            onClick={() => artifacts?.openArtifact(card.artifactId)}
          >
            <span className="chat-artifact-note-icon" aria-hidden="true">
              <FilesIcon size={16} />
            </span>
            <span className="chat-artifact-note-text">
              <span className="chat-artifact-note-title">
                {actorName ? <><span className={actorClass}>{actorName}</span> {t(verb)}</> : t(artifactNoteVerbAlone(card.action))}
                {versionTag && <span className="chat-artifact-note-version">{versionTag}</span>}
                {details.map((detail) => <span key={detail}>{` · ${t(appSentence(detail))}`}</span>)}
              </span>
              <span className="chat-artifact-note-meta">
                {name}
                {" · "}
                {/* Its full date is in the card's own tooltip: one inside the other would flicker. */}
                <time className="message-when" dateTime={message.createdAt}>{formatChatTime(message.createdAt)}</time>
              </span>
              {card.note && <NoteBody note={card.note} />}
            </span>
            {summary?.restored && version === summary.restored.version && <span className="chat-artifact-note-badge is-danger">{t(summary.restored.unverified ? "Check the locked text" : "Locked text restored")}</span>}
            {summary?.openDecisions !== undefined && (isNewestDraft || version === summary.headVersion) && <span className="chat-artifact-note-badge is-waiting">{t(decisionsNeeded(summary.openDecisions))}</span>}
            {progress && <ArtifactNoteMarks progress={progress} />}
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" align="start" className="flex-col items-start gap-0.5">
          {hint.map((line) => <div key={line}>{line}</div>)}
          <div><ChatFullMoment at={message.createdAt} /></div>
        </TooltipContent>
      </Tooltip>
      <ChatMessageReactionList reactions={reactions} onToggleReaction={(emoji) => props.onToggleReaction(message.id, emoji)} />
    </article>
  );
}
