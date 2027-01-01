import { useContext, useState, type ReactNode } from "react";
import { CaretDownIcon, CaretRightIcon, CaretUpIcon, ChatTextIcon, FileTextIcon, PencilSimpleIcon, QuestionIcon, TrashIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { useDelayedFlag } from "@/components/ui/delayed";
import { Fold } from "@/components/ui/fold";
import { Spinner } from "@/components/ui/spinner";
import { useArrivalClass } from "@/components/ui/use-arrival";
import { cn } from "@/lib/utils";
import { decisionsNeeded } from "../../../shared/artifacts";
import { commentedPicture, isDecisionComment } from "../../../shared/chatComments";
import { taskAge } from "../../../shared/taskView";
import type { ChatComment } from "../../../shared/types";
import { t, tMessage, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { useMinuteNow } from "../../lib/use-minute-now";
import { ChatProviderMark } from "../chat/chat-member-mark";
import { useFocusChatMessage } from "../content/markdown-links";
import { FileChangesPanelContext } from "../files/file-panel-context";
import { IconButton } from "../primitives";
import { useOpenPaper } from "../tasks/open-paper";
import { ChatCommentsContext, type CommentMember } from "./chat-comments-context";
import { CommentBox } from "./comment-box";
import { useCommentRemoval } from "./comment-card";
import { CommentImages, CommentPicture } from "./comment-picture";
import { commentWords, placeLabel } from "./comment-words";
import { goToPlace } from "./drawn-places";
import { canSend, draftedComment, draftPictures, readKeptPictures, useCommentDrafts, wordsToEdit } from "./use-comment-drafts";
import { hasUnsent, type WaitingRow } from "./waiting-rows-model";

interface WaitingRowsProps {
  rows: readonly WaitingRow[];
  /** Put there while the chat is on screen: they rise in. */
  arrives: boolean;
  onSent?: () => void;
}

/** How the batch stands. Kept above the lines: another one sends it once the lowest has nothing left. */
interface BatchState {
  open?: boolean;
  sending?: boolean;
  problem?: string;
}

const AT_REST: BatchState = {};

/** What waits above the composer in lines of their own (waiting-rows-model.ts). The batch is one, whatever it is on: the lowest line that has a part of it sends it all. */
export const WaitingRows = ({ rows, arrives, onSent }: WaitingRowsProps): JSX.Element => {
  const [state, setState] = useState(AT_REST);
  const sends = rows.map(hasUnsent).lastIndexOf(true);
  if (sends === -1 && state !== AT_REST && !state.sending) setState(AT_REST);
  const batch: BatchProps = { state, change: (next) => setState((now) => ({ ...now, ...next })), onSent };
  return (
    <div className="comment-batch-dock">
      {rows.map((row, index) => <WaitingLine key={row.key} row={row} arrives={arrives} batch={index === sends ? batch : undefined} />)}
    </div>
  );
};

const WaitingLine = ({ row, arrives, batch }: { row: WaitingRow; arrives: boolean; /** On the line that sends. */ batch?: BatchProps }): JSX.Element => {
  useLocale();
  const arrival = useArrivalClass(arrives);
  const head = <LineHead row={row} alone={!batch} />;
  return (
    <section className={cn("comment-batch", arrival)} aria-label={row.paper?.name ?? t("Comments to send")} data-testid={row.paper ? "waiting-paper" : "waiting-comments"}>
      {batch ? <Batch {...batch} head={head} /> : <div className="comment-batch-head">{head}</div>}
    </section>
  );
};

/** What the line is about. A paper's opens it; `alone`: nothing is sent from this line. */
export const LineHead = ({ row, alone }: { row: WaitingRow; alone: boolean }): JSX.Element => {
  useLocale();
  const now = useMinuteNow();
  const openPaper = useOpenPaper();
  const { paper, open, answered, askedAt, comments, answers } = row;
  if (!paper) return <><ChatTextIcon size={14} aria-hidden /><span className="comment-batch-name">{unsentLabel(comments, answers)}</span></>;
  const waits = askedAt && !hasUnsent(row) ? t("waits {age}", { age: t(taskAge(Math.max(0, now - Date.parse(askedAt)))) }) : "";
  const note = comments + answers > 0 ? unsentLabel(comments, answers) : waits;
  return (
    <button type="button" className="comment-batch-paper" onClick={() => openPaper(paper)}>
      <FileTextIcon size={14} aria-hidden />
      <span className="comment-batch-name">{paper.name}</span>
      {note && <small>{note}</small>}
      {open > 0 && <strong>{answered ? t("{answered} of {open} answered", { answered, open }) : t(decisionsNeeded(open))}</strong>}
      {alone && <CaretRightIcon size={14} aria-hidden />}
    </button>
  );
};

interface BatchProps {
  state: BatchState;
  change: (next: BatchState) => void;
  onSent?: () => void;
}

/** The batch at the end of its line, and under it once asked for: each member gets its own as one message. */
const Batch = ({ head, state: { open = false, sending = false, problem }, change: changeState, onSent }: BatchProps & { head: ReactNode }): JSX.Element | null => {
  useLocale();
  const chat = useContext(ChatCommentsContext);
  const { drafts, open: openDraft, change, close } = useCommentDrafts(chat?.conversationId);
  const isSlow = useDelayedFlag(sending);
  if (!chat) return null;
  const { waiting } = chat;
  const sendAll = async (): Promise<void> => {
    changeState({ sending: true, problem: undefined });
    try {
      // One being edited goes as it reads now.
      for (const { id, to } of waiting) {
        const edit = drafts.find((draft) => draft.id === id);
        await readKeptPictures(chat.conversationId, id);
        const pictures = draftPictures(chat.conversationId, id);
        // One that cannot go holds them all until she takes it off, as in the composer.
        const held = pictures.find(({ status }) => status !== "ready");
        if (held) throw new Error(held.error ?? "Could not read this image.");
        // She took all of it out: the old one is not what she means to send.
        if (edit && edit.place.kind !== "decision" && !canSend(edit, pictures)) throw new Error("A comment is empty. Write it or delete it.");
        if (edit && canSend(edit, pictures)) await chat.save(draftedComment(edit, edit.to ?? to));
        if (edit) close(id);
      }
      await chat.send({ papers: [...chat.signs] });
      onSent?.();
      changeState({ sending: false });
    } catch (cause) {
      changeState({ sending: false, problem: cleanIpcError(cause) });
    }
  };
  return (
    <>
      <div className="comment-batch-head">
        {head}
        <Button type="button" variant="ghost" size="xs" className="relative text-ui-link" disabled={sending} onClick={() => void sendAll()}>
          {/* In the place of the words: nothing beside them moves. */}
          <span className={cn(isSlow && "opacity-0")}>{t(chat.signs.length ? "Send and sign" : "Send all")}</span>{isSlow && <Spinner size={14} className="absolute" />}
        </Button>
        <IconButton size="xs" icon={open ? CaretDownIcon : CaretUpIcon} label={t(open ? "Hide the comments" : "Show the comments")} aria-expanded={open} onClick={() => changeState({ open: !open })} />
      </div>
      {problem && <p className="comment-batch-problem" role="alert">{tMessage(problem)}</p>}
      <Fold open={open} motion="fade" className="comment-batch-list">
        {commentsByMember(waiting, chat.recipient).map(({ to, comments }) => (
          <div key={to.id}>
            <h4 className="comment-batch-member"><ChatProviderMark member={to.provider} /> {to.name}</h4>
            {comments.map((comment) => {
              const draft = drafts.find(({ id, editing }) => id === comment.id && editing === "batch");
              const words = wordsToEdit(comment);
              return draft
                ? <CommentBox key={comment.id} draft={draft} onChange={(next) => change(draft.id, next)} onClose={() => close(draft.id)} />
                : <WaitingComment key={comment.id} comment={comment} onEdit={words === undefined ? undefined : () => openDraft({ ...comment, text: words, editing: "batch" })} />;
            })}
          </div>
        ))}
      </Fold>
    </>
  );
};

/** "4 comments, 2 answers" */
function unsentLabel(commentCount: number, answerCount: number): string {
  const answers = t(answerCount === 1 ? "{count} answer" : "{count} answers", { count: answerCount });
  const comments = t(commentCount === 1 ? "{count} comment" : "{count} comments", { count: commentCount });
  return !answerCount ? comments : !commentCount ? answers : t("{comments}, {answers}", { comments, answers });
}

/** The batch as its members will get it, in the order they were first written to. */
function commentsByMember(waiting: readonly ChatComment[], recipient: (to: string) => CommentMember | undefined): { to: CommentMember; comments: ChatComment[] }[] {
  const groups = new Map<string, { to: CommentMember; comments: ChatComment[] }>();
  for (const comment of waiting) {
    const to = recipient(comment.to);
    if (!to) continue;
    const group = groups.get(to.id) ?? { to, comments: [] };
    group.comments.push(comment);
    groups.set(to.id, group);
  }
  return [...groups.values()];
}

/** Takes the User to what a comment of hers is about: its place in the paper, the file or the changes beside the chat, or the reply in the chat. */
function useGoToComment(): (comment: ChatComment) => void {
  const openPaper = useOpenPaper();
  const { openCommented } = useContext(FileChangesPanelContext);
  const focusMessage = useFocusChatMessage();
  return ({ id, place }) => {
    switch (place.kind) {
      case "reply": return focusMessage(place.messageId);
      case "file": return goToPlace(id) ? undefined : openCommented?.(place);
      case "artifact": return openPaper(place, { at: id, version: place.version });
      case "decision": return openPaper(place, { at: place.decisionId });
    }
  };
}

const WaitingComment = ({ comment, onEdit }: { comment: ChatComment; /** Absent: nothing of it was written. */ onEdit?: () => void }): JSX.Element => {
  useLocale();
  const chat = useContext(ChatCommentsContext);
  const { remove, removing, problem } = useCommentRemoval(comment.id);
  const goTo = useGoToComment();
  const picture = chat && commentedPicture(comment.place);
  const Icon = isDecisionComment(comment) ? QuestionIcon : ChatTextIcon;
  return (
    <div className="comment-batch-item" data-testid="comment-batch-item">
      <button type="button" className="comment-batch-go" onClick={(event) => {
        // As with a link to a message: the press leaves the mark on the reply it goes to.
        if (comment.place.kind === "reply") event.preventDefault();
        goTo(comment);
      }}>
        <Icon size={14} aria-hidden />
        {!picture && <span className="comment-batch-place">{placeLabel(comment.place)}</span>}
        <span className="comment-batch-text">{problem ? tMessage(problem) : commentWords(comment)}</span>
      </button>
      {/* Over the row's button, not in it: pressed, it opens large. */}
      {picture && <CommentPicture conversationId={chat.conversationId} picture={picture} size="line" />}
      {chat && <CommentImages conversationId={chat.conversationId} images={comment.images} size="line" />}
      <span className="comment-batch-tools">
        {onEdit && <IconButton size="xs" label={t("Edit")} tooltip={t("Edit")} icon={PencilSimpleIcon} disabled={removing} onClick={onEdit} />}
        <IconButton size="xs" label={t("Delete")} tooltip={t("Delete")} icon={TrashIcon} disabled={removing} onClick={remove} />
      </span>
    </div>
  );
};
