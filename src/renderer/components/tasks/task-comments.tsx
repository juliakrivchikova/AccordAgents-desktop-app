import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowBendUpLeftIcon, XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import { taskDayLabel } from "../../../shared/taskView";
import { TASK_COMMENT_MAX_CHARS, taskFollowLabel, type TaskComment, type TaskRecord, type TaskSubscriber } from "../../../shared/tasks";
import { useSendSpoken } from "../chat/speaking-field";
import { useAttachedFiles } from "../chat/use-attached-files";
import { WritingField } from "../chat/writing-field";
import { MarkdownText } from "../content/markdown-text";
import { AppSelect, IconButton } from "../primitives";
import { TaskFiles } from "./task-files";
import { TaskSectionHead } from "./task-sections";
import { CommentTextLinks } from "./task-text-links";
import { postTaskComment, setTaskSubscriber, useOlderComments, useProjectMembers } from "./use-task-comments";

/** Who follows the task and what wakes each (the columns it named, the
 *  comments it asked for; the User, 2026-12-03): each taken off with its ×,
 *  a member of any chat of the project added from the list, woken by Done
 *  and every comment (the User, 2026-12-02: everything by hand and by
 *  asking an agent). */
export const TaskSubscribers = (props: { task: TaskRecord; onChanged: () => void }): JSX.Element => {
  useLocale();
  const subscribers = props.task.subscribers ?? [];
  const { members, reload: reloadMembers } = useProjectMembers(props.task.project);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const key = (member: Pick<TaskSubscriber, "conversationId" | "participantId">) => `${member.conversationId}\n${member.participantId}`;
  const taken = new Set(subscribers.map(key));
  const options = members.filter((member) => !taken.has(key(member)))
    .map((member) => ({ value: key(member), label: `@${member.handle} (${member.chatTitle || t("Untitled chat")})` }));
  const change = async (member: Pick<TaskSubscriber, "conversationId" | "participantId">, on: boolean): Promise<void> => {
    setBusy(true);
    const refused = await setTaskSubscriber(props.task.id, member, on);
    setBusy(false);
    setError(refused);
    props.onChanged();
    reloadMembers();
  };
  return (
    <div className="task-subscribers" data-testid="task-subscribers">
      <span className="task-label">{t("Subscribed")}</span>
      <div className={subscribers.length === 0 ? "task-subscriber-list is-empty" : "task-subscriber-list"}>
        {subscribers.length === 0 && <span className="task-muted">{t("nobody")}</span>}
        {subscribers.map((subscriber) => (
          // Who and its chat, under them what wakes it (the User, 2026-12-03).
          <div key={key(subscriber)} className="task-subscriber" data-testid="task-subscriber">
            <span className="task-subscriber-handle">@{subscriber.handle}</span>
            {subscriber.chatTitle && <span className="task-muted task-subscriber-chat" title={subscriber.chatTitle}>{subscriber.chatTitle}</span>}
            {Array.isArray(subscriber.columns) && <span className="task-muted task-subscriber-wakes" data-testid="task-subscriber-wakes">{taskFollowLabel(subscriber, t)}</span>}
            <IconButton icon={XIcon} size="xs" label={t("Unsubscribe @{handle}", { handle: subscriber.handle })} tooltip={t("Unsubscribe")} disabled={busy}
              onClick={() => void change(subscriber, false)} />
          </div>
        ))}
        {options.length > 0 && (
          <AppSelect
            variant="ghost"
            size="sm"
            value=""
            options={options}
            placeholder={t("Add")}
            ariaLabel={t("Add subscriber")}
            testId="task-add-subscriber"
            disabled={busy}
            onValueChange={(value) => {
              const [conversationId, participantId] = value.split("\n");
              if (conversationId && participantId) void change({ conversationId, participantId }, true);
            }}
          />
        )}
      </div>
      {error && <p className="task-error" role="alert">{tMessage(error)}</p>}
    </div>
  );
};

/** The comments under a task, oldest first, and a box to write one; a
 *  member's comment and the User's look alike, each with where it came
 *  from. Under a comment, only what went wrong: who it did not reach, or
 *  why it woke nobody. */
export const TaskComments = (props: {
  task: TaskRecord;
  onChanged: () => void;
  /** Without its heading: under a tab that says it. */
  untitled?: boolean;
}): JSX.Element => {
  useLocale();
  const { older, error: olderError, loadBefore } = useOlderComments(props.task.id);
  const comments = shownComments(older, props.task.comments ?? []);
  // A task's comments are numbered from 1 without gaps (none is deleted
  // alone), so older ones exist while the first shown is not the first.
  const hasOlder = (comments[0]?.seq ?? 1) > 1;
  const [replyTo, setReplyTo] = useState<TaskComment>();
  const now = Date.now();
  return (
    <section className="task-section" data-testid="task-comments">
      {!props.untitled && (
        <TaskSectionHead title={t("Comments")}>
          {(props.task.commentCount ?? 0) > 0 && <span className="task-section-count">{props.task.commentCount}</span>}
        </TaskSectionHead>
      )}
      {hasOlder && comments.length > 0 && (
        <button type="button" className="task-add" onClick={() => loadBefore(comments[0]!.seq)} data-testid="task-older-comments">{t("Show older comments")}</button>
      )}
      {olderError && <p className="task-error" role="alert">{tMessage(olderError)}</p>}
      {comments.length > 0 && (
        <ol className="task-comments">
          {comments.map((comment) => (
            <TaskCommentItem key={comment.id} comment={comment} foreignChatId={comment.chat?.id === props.task.conversationId ? undefined : comment.chat?.id}
              answered={comments.find((item) => item.id === comment.replyTo)} now={now} onReply={() => setReplyTo(comment)} />
          ))}
        </ol>
      )}
      <TaskCommentForm taskId={props.task.id} replyTo={replyTo} onCancelReply={() => setReplyTo(undefined)}
        onSent={() => { setReplyTo(undefined); props.onChanged(); }} />
    </section>
  );
};

/** The newest comments a read of the task gave, after the older pages read
 *  on request that join them without a gap: a comment made since moves the
 *  newest ones on, and pages that no longer meet them wait until the gap is
 *  read (Show older comments). */
export function shownComments(older: readonly TaskComment[], latest: readonly TaskComment[]): TaskComment[] {
  const bySeq = new Map(older.map((comment) => [comment.seq, comment]));
  const joined: TaskComment[] = [];
  for (let seq = (latest[0]?.seq ?? 1) - 1; bySeq.has(seq); seq -= 1) joined.unshift(bySeq.get(seq)!);
  return [...joined, ...latest];
}

const TaskCommentItem = (props: { comment: TaskComment; foreignChatId?: string; answered?: TaskComment; now: number; onReply: () => void }): JSX.Element => {
  useLocale();
  const { comment, foreignChatId } = props;
  const text = <MarkdownText content={comment.body} />;
  const problems = commentProblems(comment);
  return (
    <li className="task-comment" data-testid="task-comment" data-comment-id={comment.id}>
      <div className="task-comment-head">
        <b>{comment.by === "User" ? t("User") : comment.by}</b>
        {comment.chat?.title && <span className="task-muted">{comment.chat.title}</span>}
        <time dateTime={comment.at} className="task-comment-at">{commentTime(comment.at, props.now)}</time>
        <span className="grow" />
        <IconButton icon={ArrowBendUpLeftIcon} size="xs" label={t("Reply")} tooltip={t("Reply")} className="task-comment-reply-button" onClick={props.onReply} />
      </div>
      {comment.replyTo && (
        <p className="task-comment-answers">
          {t("Reply to {author}", { author: props.answered ? (props.answered.by === "User" ? t("User") : props.answered.by) : t("an earlier comment") })}
        </p>
      )}
      <div className="task-comment-body">{foreignChatId ? <CommentTextLinks chatId={foreignChatId}>{text}</CommentTextLinks> : text}</div>
      <TaskFiles attached={comment.attached} />
      {problems.map((problem) => <p key={problem} className="task-comment-problem" data-testid="task-comment-problem">{problem}</p>)}
    </li>
  );
};

/** What went wrong with a comment, a line each: nothing when it reached
 *  everyone it was for. */
export function commentProblems(comment: Pick<TaskComment, "deliveries" | "quiet">): string[] {
  // The hourly limit is said once, for the comment, not again per member.
  const limited = (reason: string | undefined) => Boolean(comment.quiet) && reason?.startsWith("the task already woke") === true;
  const problems = comment.deliveries.filter((item) => item.outcome !== "delivered" && !limited(item.reason))
    .map((item) => t("Did not reach @{handle}: {reason}.", { handle: item.handle, reason: item.reason ? tMessage(item.reason) : t("not delivered") }));
  return comment.quiet ? [tMessage(comment.quiet), ...problems] : problems;
}

const TaskCommentForm = (props: { taskId: string; replyTo?: TaskComment; onCancelReply: () => void; onSent: () => void }): JSX.Element => {
  useLocale();
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  const { files, attached, isReady, clear } = useAttachedFiles();
  // One id per draft: sent again after a lost answer, it is the same comment.
  const draft = useRef<{ key: string; requestId: string }>();
  // Sent, and the task closed before its last words were here: it goes with them.
  const late = useRef<string>();
  const send = async (): Promise<void> => {
    const body = late.current ?? text;
    if (!(body.trim() || attached) || !isReady || sending) return;
    const key = [props.taskId, props.replyTo?.id, body, ...files.pendingImages.map(({ id }) => id)].join("\n");
    if (draft.current?.key !== key) draft.current = { key, requestId: crypto.randomUUID() };
    setSending(true);
    const refused = await postTaskComment(props.taskId, body, draft.current.requestId, props.replyTo?.id, attached);
    setSending(false);
    setError(refused);
    if (refused) return;
    draft.current = undefined;
    setText("");
    clear();
    props.onSent();
  };
  const name = useId();
  const spoken = useSendSpoken(name, () => void send(), { outlives: true });
  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    spoken.send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) spoken.send();
  };
  return (
    <form className="task-comment-form" onSubmit={onSubmit} data-testid="task-comment-form">
      {props.replyTo && (
        <div className="task-comment-replying">
          <span>{t("Replying to {author}", { author: props.replyTo.by === "User" ? t("User") : props.replyTo.by })}</span>
          <IconButton icon={XIcon} size="xs" label={t("Cancel reply")} tooltip={t("Cancel reply")} onClick={props.onCancelReply} />
        </div>
      )}
      <WritingField names={[name]} files={files} onLate={(add) => { late.current = add(text); }} readOnly={sending} aria-label={t("Comment")} value={text} rows={3} maxLength={TASK_COMMENT_MAX_CHARS} placeholder={t("Comment for whoever works on or follows this task")}
        data-unsaved={Boolean(text.trim()) || undefined}
        onValueChange={(next) => { setText(next); setError(undefined); }} onKeyDown={onKeyDown} />
      {error && <p className="task-error" role="alert">{tMessage(error)}</p>}
      <div className="task-form-actions">
        <Button type="submit" size="sm" disabled={!(text.trim() || attached || spoken.isSpeaking) || !isReady || sending} data-testid="task-comment-send">{t("Comment")}</Button>
      </div>
    </form>
  );
};

function commentTime(iso: string, now: number): string {
  const day = taskDayLabel(iso, now);
  const time = new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
  return day === "Today" ? time : `${t(day)}, ${time}`;
}
