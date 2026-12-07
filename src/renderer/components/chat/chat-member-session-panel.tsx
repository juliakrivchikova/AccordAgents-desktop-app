import { memo, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useMessagesLiveProgress } from "../../app/progress-store";
import { ArrowLeftIcon, CaretDownIcon, CaretRightIcon, XIcon } from "@phosphor-icons/react";
import { HoverCard } from "radix-ui";

import { SESSIONS_REMOVED_MEMBER_DETAIL, SESSIONS_WORK_STATUS_LABELS, firstTextLine, type SessionsWorkStatus } from "../../../shared/mainSessionView";
import type { AppSettings, ChatFileInput, ChatImageInput, ChatMessage, ChatParticipant, ChatSkillMention, RepoFileMention } from "../../../shared/types";
import { MarkdownText } from "../content/markdown-text";
import { TimelineLoadMoreRow } from "../conversation/timeline-primitives";
import { IconButton } from "../primitives";
import type { WaitingMessage } from "../../../shared/waitingMessages";
import { ChatBackgroundTasksLine } from "./chat-background-tasks-line";
import { ChatComposer, type ChatComposerSendNow } from "./chat-composer";
import { ChatProviderMark, renderComposerMemberMark } from "./chat-member-mark";
import { useSessionsViewNames, useSessionsViewText } from "./chat-sessions-links";
import { sessionsMentionText } from "../../../shared/sessionsViewText";
import { ChatMessageItem } from "./chat-message-item";
import { draftKey, isEmptyDraftText, memberDraftKey, useStoredDraft } from "../../app/composer-draft-store";
import { followsLatestAfterScroll, isScrollKey, SUBPIXEL_PX } from "./chat-timeline-follow";

type ChatMessageItemProps = ComponentProps<typeof ChatMessageItem>;

/** What a member panel's composer sends: to that member only. */
export interface ChatMemberSendRequest {
  content: string;
  repoFileMentions?: RepoFileMention[];
  imageAttachments?: ChatImageInput[];
  fileAttachments?: ChatFileInput[];
  skillMentions?: ChatSkillMention[];
  targetParticipantIds: string[];
}

/** Who a member's session is of: a member, or one no longer in the chat. */
export interface ChatSessionMember {
  id: string;
  kind?: ChatParticipant["kind"];
  hostLabel?: string;
}

/** Its task's title on one line; its CLI, model and effort and a state other
 *  than running, in words, are in the card hovering the title shows, as a
 *  members panel row's card (the User, 2026-11-27). */
const SessionHeadTitle = (props: { title: string; detail: string; status: SessionsWorkStatus; statusLabel?: string }): JSX.Element => (
  <HoverCard.Root openDelay={500} closeDelay={60}>
    <HoverCard.Trigger asChild>
      {/* Focusable, so the keyboard opens its card too. */}
      <h2 className="chat-member-session-title" data-testid="chat-member-session-title" tabIndex={0}>
        {props.title}
        {props.detail && <span className="sr-only">, {props.detail}</span>}
      </h2>
    </HoverCard.Trigger>
    <HoverCard.Portal>
      <HoverCard.Content side="bottom" align="start" sideOffset={8} collisionPadding={8} className="chat-agent-card" data-testid="chat-member-session-card">
        <span className="chat-agent-card-title">{props.title}</span>
        {props.detail && <span className="chat-agent-card-line">{props.detail}</span>}
        {props.status !== "idle" && props.status !== "running" && (
          <span className="chat-agent-card-line"><span className={`chat-agent-card-status is-${props.status}`}>{props.statusLabel ?? SESSIONS_WORK_STATUS_LABELS[props.status]}</span></span>
        )}
      </HoverCard.Content>
    </HoverCard.Portal>
  </HoverCard.Root>
);

const NO_MENTIONS: ChatParticipant[] = [];
const FOCUS_HIGHLIGHT_MS = 1600;
// How long after a wheel turn, touch, key or press on the scrollbar a move counts as the User's.
const USER_SCROLL_INTENT_MS = 900;

/**
 * One member's whole session in the sessions view's right panel: its task
 * folded to one line, its replies, its questions and the main session's
 * answers, the User's messages to it, and a composer that writes to it only.
 * A member no longer in the chat is read-only: no composer, so no Stop. Opened
 * from a task or a mention, it shows the message that was about.
 */
export function ChatMemberSessionPanel(props: {
  member: ChatSessionMember;
  /** Its task's title, and its provider, model and role, which hovering the
   *  title shows. */
  title: string;
  detail: string;
  readOnly: boolean;
  focus?: { messageId: string; nonce: number };
  mainSessionId: string;
  status: SessionsWorkStatus;
  /** Said in place of its state's name, and under its composer: whom its
   *  waiting task waits for ("Waiting for @y"), "Stopping…" once the User
   *  stopped it, until the wait is gone. */
  statusLabel?: string;
  runIds: readonly string[];
  messages: readonly ChatMessage[];
  messageProps: (message: ChatMessage) => ChatMessageItemProps;
  appSettings: AppSettings;
  /** Its … actions menu in the header (Restart, Fork to new chat, Remove
   *  from chat). */
  settings?: ReactNode;
  /** Its controls under the composer (model, effort, permission mode,
   *  Codex's Plan mode, where it runs). */
  chip?: ReactNode;
  conversationId: string;
  repoPath?: string;
  busy: boolean;
  hasOlderMessages: boolean;
  olderMessagesLoading: boolean;
  onLoadOlderMessages: () => void;
  onSend: (request: ChatMemberSendRequest) => Promise<boolean>;
  onStopRuns?: (runIds: readonly string[]) => void;
  /** Its task waits on requests it made: Stop ends the task. */
  onStopWaiting?: () => void;
  /** The User's messages to it that it has not taken yet, by message id. */
  waiting?: ReadonlyMap<string, WaitingMessage>;
  sendNow?: ChatComposerSendNow;
  onBack: () => void;
  onClose: () => void;
}): JSX.Element {
  const { member } = props;
  // Its unsent draft, kept across chat switches and app restarts.
  const composerKey = memberDraftKey(props.conversationId, member.id);
  const [draft, setDraft] = useStoredDraft<string>(draftKey("text", composerKey), "", isEmptyDraftText);
  // Stop is in the composer, as the main session's: the button becomes Stop while
  // a run of this member is live, and stops the runs the header's button did (its
  // accessible name too, so it is told apart from the main composer's).
  const stop = props.onStopRuns && props.runIds.length > 0
    ? { label: `Stop ${props.title}`, onStop: () => props.onStopRuns?.(props.runIds) }
    : props.onStopWaiting ? { label: `Stop ${props.title}`, onStop: props.onStopWaiting }
    : undefined;
  // Whom it waits for (or "Stopping…"), as the view names members.
  const appText = useSessionsViewText();
  const waitLine = props.status === "waiting" && props.statusLabel ? appText(props.statusLabel) : undefined;
  const bodyRef = useRef<HTMLDivElement>(null);
  const stuckRef = useRef(true);
  // The position the User last left, or this panel last wrote: a scroll event
  // moves from it by the User's own move only.
  const lastScrollTopRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  // Until when a move here is the User's (wheel, touch, keys, the scrollbar), as
  // in the main timeline; the browser's own scroll anchoring (older messages
  // landing above) is not her coming back to the end.
  const userScrollUntilRef = useRef(0);
  const markUserScroll = (): void => { userScrollUntilRef.current = Date.now() + USER_SCROLL_INTENT_MS; };
  const focusedNonceRef = useRef<number | undefined>();
  const firstMessageIdRef = useRef<string | undefined>();
  const last = props.messages[props.messages.length - 1];
  const pendingMessageIds = useMemo(
    () => props.messages.filter((message) => message.status === "pending" && message.role === "participant").map((message) => message.id),
    [props.messages]
  );
  const storeLiveProgressById = useMessagesLiveProgress(pendingMessageIds);
  const lastPlanSignature = props.messages
    .map((message) => {
      const plan = message.status === "pending" && message.role === "participant"
        ? (props.messageProps(message).liveProgress ?? storeLiveProgressById.get(message.id))?.plan ?? message.metadata?.plan
        : message === last ? message.metadata?.plan : undefined;
      return plan?.length ? `${message.id}:${plan.map((step) => `${step.status}:${step.text}`).join("|")}` : "";
    })
    .filter(Boolean)
    .join("\n");
  useLayoutEffect(() => {
    stuckRef.current = true;
  }, [member.id]);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const focus = props.focus;
    if (body && focus && focusedNonceRef.current !== focus.nonce) {
      const target = body.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(focus.messageId)}"]`);
      if (target) {
        focusedNonceRef.current = focus.nonce;
        stuckRef.current = false;
        target.scrollIntoView?.({ block: "center" });
        lastScrollTopRef.current = body.scrollTop;
        target.classList.add("message-focused");
        window.setTimeout(() => target.classList.remove("message-focused"), FOCUS_HIGHLIGHT_MS);
        return;
      }
    }
    // Not while the User is scrolling, as in the main timeline: a message landing
    // before her first step's scroll event would pin the panel back and erase it.
    const pinned = Boolean(body && stuckRef.current && Date.now() > userScrollUntilRef.current);
    if (body && pinned) {
      body.scrollTop = body.scrollHeight;
    }
    // Older messages landing above move the position by the browser's own scroll
    // anchoring; recorded here, its scroll event is not taken for the User's. Only
    // then or after the pin: otherwise it would swallow a move of hers still on its way.
    const firstId = props.messages[0]?.id;
    const prepended = firstMessageIdRef.current !== undefined && firstId !== firstMessageIdRef.current;
    firstMessageIdRef.current = firstId;
    if (body && (pinned || prepended)) {
      lastScrollTopRef.current = body.scrollTop;
    }
  }, [member.id, props.focus?.nonce, props.messages.length, last?.content.length, last?.status, lastPlanSignature]);

  async function send(
    repoFileMentions: RepoFileMention[] = [],
    imageAttachments: ChatImageInput[] = [],
    skillMentions: ChatSkillMention[] = [],
    contentOverride?: string,
    fileAttachments: ChatFileInput[] = []
  ): Promise<boolean> {
    let typed = draft || (contentOverride ?? "");
    const content = (contentOverride ?? draft).trim();
    if (!content && imageAttachments.length === 0 && fileAttachments.length === 0 && skillMentions.length === 0) {
      return false;
    }
    // Cleared as it goes, as the main composer's is: what is typed while it
    // is being sent stays, and a failed send gives the text back.
    setDraft((current) => {
      if (current) typed = current;
      return "";
    });
    const sent = await props.onSend({
      content,
      repoFileMentions,
      imageAttachments,
      ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
      skillMentions,
      targetParticipantIds: [member.id]
    });
    if (!sent) setDraft((current) => current || typed);
    if (sent) {
      stuckRef.current = true;
      // Her own message is shown even right after a wheel turn.
      userScrollUntilRef.current = 0;
    }
    return sent;
  }

  return (
    <section className="chat-thread-panel chat-member-session-panel" aria-label={`${props.title} session`} data-testid="chat-member-session-panel" data-participant-id={member.id} data-read-only={props.readOnly || undefined}>
      <header className="thread-panel-head chat-thread-head chat-member-session-head" data-titlebar>
        <div>
          <IconButton icon={ArrowLeftIcon} label="Back" tooltip="Back" data-testid="chat-member-session-back" onClick={props.onBack} />
          {member.kind && <ChatProviderMark member={{ kind: member.kind, hostLabel: member.hostLabel }} />}
          <SessionHeadTitle title={props.title} detail={props.detail} status={props.status} statusLabel={props.statusLabel} />
          {/* No "Running" or its time here (the User, 2026-11-26): that it works
              shows in the composer's Stop. Any other state by its dot alone, as
              its members panel row shows it; its card and accessible name say
              it in words. */}
          {props.status !== "idle" && props.status !== "running" && (
            <span className={`chat-work-status is-${props.status}`} data-work-status={props.status} role="img" aria-label={props.statusLabel ?? SESSIONS_WORK_STATUS_LABELS[props.status]}>
              <span className="chat-work-status-dot" aria-hidden="true" />
            </span>
          )}
        </div>
        <div className="thread-panel-actions">
          {props.settings}
          <IconButton icon={XIcon} label="Close" tooltip="Close" onClick={props.onClose} />
        </div>
      </header>
      <div
        className="chat-thread-body chat-member-session-body"
        ref={bodyRef}
        onWheel={markUserScroll}
        onTouchMove={markUserScroll}
        onPointerMove={(event) => { if (event.buttons !== 0) markUserScroll(); }}
        onKeyDown={(event) => { if (isScrollKey(event.key)) markUserScroll(); }}
        onPointerDown={(event) => { if (event.target === event.currentTarget) markUserScroll(); }}
        onScroll={(event) => {
          const body = event.currentTarget;
          const moved = body.scrollTop - lastScrollTopRef.current;
          const contentShrank = body.scrollHeight < lastScrollHeightRef.current;
          lastScrollTopRef.current = body.scrollTop;
          lastScrollHeightRef.current = body.scrollHeight;
          const wasFollowing = stuckRef.current;
          stuckRef.current = followsLatestAfterScroll({
            distanceFromBottom: body.scrollHeight - body.scrollTop - body.clientHeight,
            moved,
            contentShrank,
            userScrolling: Date.now() <= userScrollUntilRef.current,
            following: stuckRef.current
          });
          // Back at the end, her scroll is over: the next message follows at once.
          if (stuckRef.current && (!wasFollowing || moved > SUBPIXEL_PX)) {
            userScrollUntilRef.current = 0;
          }
        }}
      >
        {props.hasOlderMessages && (
          <TimelineLoadMoreRow loading={props.olderMessagesLoading} disabled={props.olderMessagesLoading} onClick={props.onLoadOlderMessages} />
        )}
        {props.messages.length === 0 && <p className="chat-members-empty">Nothing in this session yet.</p>}
        {props.messages.map((message) => {
          const task = taskFor(message, member.id);
          if (task) {
            return <ChatMemberTaskFold key={message.id} message={message} prompt={task.prompt} fromMain={task.requester === props.mainSessionId} />;
          }
          const itemProps = props.messageProps(message);
          // The main session's answer here is told apart by its provider's
          // logo, named by nothing (no label for it in this view).
          const mainSession = message.role === "participant" && message.participantId === props.mainSessionId
            ? itemProps.participants?.find((participant) => participant.id === props.mainSessionId)
            : undefined;
          return (
            <ChatMessageItem
              key={message.id}
              {...itemProps}
              presentation="sessions"
              authorMark={mainSession ? mainSessionMark(mainSession) : undefined}
              waitingRunId={props.waiting?.get(message.id)?.runId}
              waitingBehindRunId={props.waiting?.get(message.id)?.behind?.runId}
              onOpenThread={undefined}
            />
          );
        })}
      </div>
      {props.readOnly ? (
        <p className="chat-member-session-gone" data-testid="chat-member-session-gone">{SESSIONS_REMOVED_MEMBER_DETAIL}. Its session stays here to read.</p>
      ) : (
        <ChatComposer
          className="chat-thread-composer chat-member-composer"
          participants={NO_MENTIONS}
          savedPrompts={props.appSettings.chatSavedPrompts}
          conversationId={props.conversationId}
          dictationSession={`${props.conversationId}:member:${member.id}`}
          repoPath={props.repoPath}
          draftKey={composerKey}
          draft={draft}
          onDraftChange={setDraft}
          onSend={send}
          isRunning={props.busy}
          stop={stop}
          placeholder={`Message ${props.title}...`}
          sendNow={props.sendNow}
          footerChip={props.chip}
          below={<>
            {/* Its turn is over and its task waits on requests it made: what
                its Stop ends, in words, where Claude Code says what it waits
                on (under its prompt). */}
            {waitLine && (
              <div className="chat-background-tasks" data-testid="chat-member-session-wait">
                <span className="chat-background-tasks-line">{waitLine}</span>
              </div>
            )}
            <ChatBackgroundTasksLine participantId={member.id} />
          </>}
          testId="chat-member-composer"
          renderParticipantAvatar={renderComposerMemberMark}
          participantRoleLabel={() => ""}
        />
      )}
    </section>
  );
}

/** The main session's logo in a member's session, one element per provider
 *  (and host), so the memoized rows of its answers are not drawn again on
 *  every update of the panel. */
const mainSessionMarks = new Map<string, JSX.Element>();
function mainSessionMark(member: Pick<ChatParticipant, "kind" | "hostLabel">): JSX.Element {
  const key = `${member.kind}\u0000${member.hostLabel ?? ""}`;
  let mark = mainSessionMarks.get(key);
  if (!mark) {
    mark = <ChatProviderMark member={{ kind: member.kind, ...(member.hostLabel ? { hostLabel: member.hostLabel } : {}) }} />;
    mainSessionMarks.set(key, mark);
  }
  return mark;
}

/** The task a request message gives this member, unless the member asked it. */
function taskFor(message: ChatMessage, participantId: string): { prompt: string; requester: string } | undefined {
  const batch = message.metadata?.participantRequest;
  if (!batch || batch.requesterParticipantId === participantId) return undefined;
  const item = batch.items.find((candidate) => candidate.targetParticipantId === participantId);
  return item ? { prompt: item.prompt, requester: batch.requesterParticipantId } : undefined;
}

/** The task the member was given, folded to one line; opens to the whole. */
export const ChatMemberTaskFold = memo(function ChatMemberTaskFold(props: { message: ChatMessage; prompt: string; fromMain: boolean }): JSX.Element {
  const [open, setOpen] = useState(false);
  // The main session is named by nothing in the sessions view: its task is
  // the task.
  const label = props.fromMain ? "Task" : "Task from another session";
  // The task is the main session's words: read by the view's mention rule.
  const names = useSessionsViewNames();
  const preview = useMemo(() => sessionsMentionText(firstTextLine(props.prompt), names), [props.prompt, names]);
  return (
    <div className={`chat-member-task ${open ? "is-open" : ""}`} data-message-id={props.message.id} data-testid="chat-member-task">
      <button type="button" className="chat-member-task-toggle" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        {open ? <CaretDownIcon size={14} aria-hidden /> : <CaretRightIcon size={14} aria-hidden />}
        <span className="chat-member-task-label">{label}</span>
        {!open && <span className="chat-member-task-preview">{preview}</span>}
      </button>
      {open && (
        <div className="chat-member-task-body">
          <MarkdownText content={props.prompt} />
        </div>
      )}
    </div>
  );
});
