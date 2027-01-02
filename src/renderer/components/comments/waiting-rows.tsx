import { useContext, useState, type MouseEvent } from "react";
import { CaretDownIcon, CaretRightIcon, CaretUpIcon, ChatTextIcon, FileTextIcon, PencilSimpleIcon, QuestionIcon, TrashIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { useDelayedFlag } from "@/components/ui/delayed";
import { Fold } from "@/components/ui/fold";
import { Spinner } from "@/components/ui/spinner";
import { useArrivalClass } from "@/components/ui/use-arrival";
import { cn } from "@/lib/utils";
import { decisionsNeeded } from "../../../shared/artifacts";
import { batchKey, commentedPicture, isDecisionComment } from "../../../shared/chatComments";
import { taskAge } from "../../../shared/taskView";
import type { ChatComment } from "../../../shared/types";
import { t, tMessage, useLocale } from "../../lib/i18n";
import { cleanIpcError } from "../../lib/ipc-error";
import { useMinuteNow } from "../../lib/use-minute-now";
import { ChatProviderMark } from "../chat/chat-member-mark";
import { useFocusChatMessage } from "../content/markdown-links";
import { FileChangesPanelContext } from "../files/file-panel-context";
import { IconButton } from "../primitives";
import { useOpenPaper } from "../artifacts/open-paper";
import { ChatCommentsContext, type CommentMember } from "./chat-comments-context";
import { CommentBox } from "./comment-box";
import { useCommentRemoval } from "./comment-card";
import { CommentImages, CommentPicture } from "./comment-picture";
import { commentWords, placeLabel } from "./comment-words";
import { goToPlace } from "./drawn-places";
import { useCommentDrafts, wordsToEdit } from "./use-comment-drafts";
import { hasUnsent, type WaitingRow } from "./waiting-rows-model";

interface WaitingRowsProps {
  rows: readonly WaitingRow[];
  /** Put there while the chat is on screen: they rise in. */
  arrives: boolean;
  onSent?: () => void;
}

/** What waits above the composer in lines of their own (waiting-rows-model.ts). Each sends what is on it alone (the User, 2027-01-02); one at a time shows its list. */
export const WaitingRows = ({ rows, arrives, onSent }: WaitingRowsProps): JSX.Element => {
  const [open, setOpen] = useState<string>();
  if (open !== undefined && !rows.some((row) => row.key === open && hasUnsent(row))) setOpen(undefined);
  return (
    <div className="comment-batch-dock">
      {rows.map((row) => <WaitingLine key={row.key} row={row} arrives={arrives} open={row.key === open} onToggle={() => setOpen(row.key === open ? undefined : row.key)} onSent={onSent} />)}
    </div>
  );
};

interface WaitingLineProps {
  row: WaitingRow;
  arrives: boolean;
  open: boolean;
  onToggle: () => void;
  onSent?: () => void;
}

const WaitingLine = ({ row, arrives, ...batch }: WaitingLineProps): JSX.Element => {
  useLocale();
  const arrival = useArrivalClass(arrives);
  return (
    <section className={cn("comment-batch", arrival)} aria-label={row.paper?.name ?? t("Comments to send")} data-testid={row.paper ? "waiting-paper" : "waiting-comments"}>
      {hasUnsent(row) ? <Batch row={row} {...batch} /> : <div className="comment-batch-head"><LineHead row={row} alone /></div>}
    </section>
  );
};

/** What the line is about. A paper's opens it; `alone`: nothing is sent from this line. */
export const LineHead = ({ row, alone }: { row: WaitingRow; alone: boolean }): JSX.Element => {
  useLocale();
  const now = useMinuteNow();
  const openPaper = useOpenPaper();
  const { paper, open, answered, askedAt, comments, answers, signs } = row;
  if (!paper) return <><ChatTextIcon size={14} aria-hidden /><span className="comment-batch-name">{unsentLabel(comments, answers)}</span></>;
  const waits = askedAt && !hasUnsent(row) ? t("waits {age}", { age: t(taskAge(Math.max(0, now - Date.parse(askedAt)))) }) : "";
  const note = comments + answers > 0 ? unsentLabel(comments, answers) : waits;
  return (
    <button type="button" className="comment-batch-paper" onClick={() => openPaper(paper)}>
      <FileTextIcon size={14} aria-hidden />
      <span className="comment-batch-name">{paper.name}</span>
      {note && <small>{note}</small>}
      {open > 0 && <strong>{answered ? t("{answered} of {open} answered", { answered, open }) : t(decisionsNeeded(open))}</strong>}
      {signs && <strong>{t("Signature needed")}</strong>}
      {alone && <CaretRightIcon size={14} aria-hidden />}
    </button>
  );
};

/** What of hers is on a line, by its key, and sending it: what else waits in the chat stays there. */
function useBatch(batch: string, onSent?: () => void) {
  const chat = useContext(ChatCommentsContext);
  const [problem, setProblem] = useState<string>();
  // A paper has two of these buttons, on its line and in the panel: they are busy together.
  const sending = chat?.sending?.includes(batch) ?? false;
  const isSlow = useDelayedFlag(sending);
  const signs = chat?.signs(batch) ?? [];
  const sendAll = async (): Promise<void> => {
    setProblem(undefined);
    try {
      if (await chat!.send({ batch, papers: signs })) onSent?.();
    } catch (cause) {
      setProblem(cleanIpcError(cause));
    }
  };
  // In the place of the words: nothing beside them moves.
  const words = <><span className={cn(isSlow && "opacity-0")}>{t(signs.length ? "Send and sign" : "Send all")}</span>{isSlow && <Spinner size={14} className="absolute" />}</>;
  // What is sent leaves, and the line above it comes down under the pointer: the second click of a double one is not for that.
  const press = ({ detail }: MouseEvent): void => { if (detail < 2) void sendAll(); };
  return { words, sending, problem, press, waiting: chat?.waiting.filter(({ place }) => batchKey(place) === batch) };
}

const BatchToggle = ({ open, onPress }: { open: boolean; onPress: () => void }): JSX.Element =>
  <IconButton size="xs" icon={open ? CaretDownIcon : CaretUpIcon} label={t(open ? "Hide the comments" : "Show the comments")} aria-expanded={open} onClick={onPress} />;

/** All of it, by the member each goes to. */
const BatchList = ({ open, waiting }: { open: boolean; waiting: readonly ChatComment[] }): JSX.Element | null => {
  const chat = useContext(ChatCommentsContext);
  const { drafts, open: openDraft, change, close } = useCommentDrafts(chat?.conversationId);
  /** Opened in this list: the box of another one, drawn here too, leaves the keys there. */
  const [edited, setEdited] = useState<string>();
  // Closed, in whichever list: the next one may be opened in another.
  if (edited !== undefined && !drafts.some(({ id }) => id === edited)) setEdited(undefined);
  if (!chat) return null;
  return (
    <Fold open={open} motion="fade" className="comment-batch-list">
      {commentsByMember(waiting, chat.recipient).map(({ to, comments }) => (
        <div key={to.id}>
          <h4 className="comment-batch-member"><ChatProviderMark member={to.provider} /> {to.name}</h4>
          {comments.map((comment) => {
            const draft = drafts.find(({ id, editing }) => id === comment.id && editing === "batch");
            const words = wordsToEdit(comment);
            const edit = (text: string): void => {
              setEdited(comment.id);
              openDraft({ ...comment, text, editing: "batch" });
            };
            return draft
              ? <CommentBox key={comment.id} draft={draft} quiet={comment.id !== edited} onChange={(next) => change(draft.id, next)} onClose={() => close(draft.id)} />
              : <WaitingComment key={comment.id} comment={comment} onEdit={words === undefined ? undefined : () => edit(words)} />;
          })}
        </div>
      ))}
    </Fold>
  );
};

/** The batch at the end of its line, and under it once asked for: each member gets its own as one message. */
const Batch = ({ row, open, onToggle, onSent }: Omit<WaitingLineProps, "arrives">): JSX.Element | null => {
  useLocale();
  const { words, press, sending, problem, waiting } = useBatch(row.key, onSent);
  if (!waiting) return null;
  return (
    <>
      <div className="comment-batch-head">
        <LineHead row={row} alone={false} />
        <Button type="button" variant="ghost" size="xs" className="relative text-ui-link" disabled={sending} onClick={press}>{words}</Button>
        <BatchToggle open={open} onPress={onToggle} />
      </div>
      {problem && <p className="comment-batch-problem" role="alert">{tMessage(problem)}</p>}
      <BatchList open={open} waiting={waiting} />
    </>
  );
};

/** What of hers on one paper is not sent, across the bottom of its window and of the panel (the User, 2027-01-02). `row`: its line (waitingRows). */
export const PaperBatch = ({ row: { key, open, answered, comments, answers } }: { row: WaitingRow }): JSX.Element | null => {
  useLocale();
  const [isListed, setListed] = useState(false);
  const { words, press, sending, problem, waiting } = useBatch(key);
  if (!waiting) return null;
  return (
    <footer className="paper-send" data-testid="paper-send">
      {problem && <p className="comment-batch-problem" role="alert">{tMessage(problem)}</p>}
      <BatchList open={isListed} waiting={waiting} />
      <div className="paper-send-bar">
        <div className="paper-send-counts">
          {comments + answers > 0 && <span>{unsentLabel(comments, answers)}</span>}
          {open > 0 && <strong>{answered ? t("{answered} of {open} answered", { answered, open }) : t(decisionsNeeded(open))}</strong>}
        </div>
        <BatchToggle open={isListed} onPress={() => setListed(!isListed)} />
        <Button type="button" className="relative ml-auto" disabled={sending} onClick={press}>{words}</Button>
      </div>
    </footer>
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
