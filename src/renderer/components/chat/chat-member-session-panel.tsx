import { memo, useCallback, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useMessagesLiveProgress } from "../../app/progress-store";
import { XIcon } from "@phosphor-icons/react";
import { Fold, FoldCaret } from "@/components/ui/fold";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";

import { SESSIONS_REMOVED_MEMBER_DETAIL, SESSIONS_WORK_STATUS_LABELS, firstTextLine, type SessionsWorkStatus } from "../../../shared/mainSessionView";
import type { AppSettings, ChatAppToolApproval, ChatFileInput, ChatImageInput, ChatMessage, ChatParticipant, ChatSkillMention, RepoFileMention } from "../../../shared/types";
import { MarkdownText } from "../content/markdown-text";
import { TimelineLoadMoreRow } from "../conversation/timeline-primitives";
import { IconButton, PanelBackButton } from "../primitives";
import { ChatBackgroundTasksLine } from "./chat-background-tasks-line";
import { ChatComposer, type ChatComposerSendNow } from "./chat-composer";
import { LOAD_OLDER_ROW_ID } from "./chat-conversation-progress";
import { ChatProviderMark, renderComposerMemberMark } from "./chat-member-mark";
import { useSessionsViewNames, useSessionsViewText } from "./chat-sessions-links";
import { sessionsMentionText } from "../../../shared/sessionsViewText";
import { ChatMessageItem } from "./chat-message-item";
import { FilePanelOriginContext } from "../files/file-panel-context";
import { memberSessionEntries, type MemberSessionEntry } from "../../../shared/memberSessionCards";
import type { ChatWaitingLine } from "./chat-waiting-message";
import type { ChatQueuedRow } from "./chat-queue";
import { MessageChatContext } from "./listed-chats-context";
import { ChatVirtualPanelList, type ChatVirtualPanelAnchor, type ChatVirtualPanelListHandle } from "./chat-virtual-panel-list";
import { draftKey, isEmptyDraftText, memberDraftKey, useStoredDraft } from "../../app/composer-draft-store";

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
  <HoverCard openDelay={500} closeDelay={60}>
    <HoverCardTrigger asChild>
      {/* Focusable, so the keyboard opens its card too. */}
      <h2 className="chat-member-session-title" data-testid="chat-member-session-title" tabIndex={0}>
        {props.title}
        {props.detail && <span className="sr-only">, {props.detail}</span>}
      </h2>
    </HoverCardTrigger>
    <HoverCardContent side="bottom" align="start" sideOffset={8} collisionPadding={8} className="chat-agent-card" data-testid="chat-member-session-card">
      <span className="chat-agent-card-title">{props.title}</span>
      {props.detail && <span className="chat-agent-card-line">{props.detail}</span>}
      {props.status !== "idle" && props.status !== "running" && (
        <span className="chat-agent-card-line"><span className={`chat-agent-card-status is-${props.status}`}>{props.statusLabel ?? SESSIONS_WORK_STATUS_LABELS[props.status]}</span></span>
      )}
    </HoverCardContent>
  </HoverCard>
);

const NO_MENTIONS: ChatParticipant[] = [];
const NO_CARDS: readonly ChatAppToolApproval[] = [];
const emptyRoleLabel = (): string => "";

type MemberSessionRow = { kind: "load-older"; id: string } | MemberSessionEntry;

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
  /** Where it was read when another panel took its place and Back returned to it. */
  restoreAnchor?: ChatVirtualPanelAnchor;
  mainSessionId: string;
  status: SessionsWorkStatus;
  /** Said in place of its state's name, and under its composer: whom its
   *  waiting task waits for ("Waiting for @y"), "Stopping…" once the User
   *  stopped it, until the wait is gone. */
  statusLabel?: string;
  runIds: readonly string[];
  messages: readonly ChatMessage[];
  /** Its answered cards no reply here holds, drawn by `renderCard` where
   *  they were asked (shared/memberSessionCards.ts). */
  cards?: readonly ChatAppToolApproval[];
  renderCard?: (approval: ChatAppToolApproval) => ReactNode;
  /** Its cards waiting for the User, pinned above its composer. */
  dock?: ReactNode;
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
  /** The User's messages to it that it has not taken yet, by message id
   *  (chatWaitingLines: its own session names nobody). */
  waiting?: ReadonlyMap<string, readonly ChatWaitingLine[]>;
  /** What it has not taken yet of her messages (queuedRowsOf). */
  queued?: ReadonlyMap<string, ChatQueuedRow>;
  sendNow?: ChatComposerSendNow;
  onBack?: () => void;
  onClose: () => void;
}): JSX.Element {
  const { member } = props;
  const origin = useMemo(() => ({ memberId: member.id }), [member.id]);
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
  const listRef = useRef<ChatVirtualPanelListHandle | null>(null);
  const last = props.messages[props.messages.length - 1];
  const pendingMessages = useMemo(
    () => props.messages.filter((message) => message.status === "pending" && message.role === "participant"),
    [props.messages]
  );
  const pendingMessageIds = useMemo(
    () => pendingMessages.map((message) => message.id),
    [pendingMessages]
  );
  const storeLiveProgressById = useMessagesLiveProgress(pendingMessageIds);
  const lastPlanSignature = useMemo(() => {
    const candidates = last && !pendingMessages.includes(last) ? [...pendingMessages, last] : pendingMessages;
    const parts: string[] = [];
    for (const message of candidates) {
      const plan = message.status === "pending" && message.role === "participant"
        ? (props.messageProps(message).liveProgress ?? storeLiveProgressById.get(message.id))?.plan ?? message.metadata?.plan
        : message.metadata?.plan;
      if (plan?.length) {
        parts.push(`${message.id}:${plan.map((step) => `${step.status}:${step.text}`).join("|")}`);
      }
    }
    return parts.join("\n");
  }, [last, pendingMessages, props.messageProps, storeLiveProgressById]);
  const lastLiveProgress = last ? storeLiveProgressById.get(last.id) : undefined;
  const followKey = `${last?.id ?? ""}:${last?.content.length ?? 0}:${last?.status ?? ""}:${lastLiveProgress?.partialContent?.length ?? 0}:${lastLiveProgress?.activityEvents?.length ?? 0}:${lastPlanSignature}`;

  const rows = useMemo<MemberSessionRow[]>(() => {
    const list: MemberSessionRow[] = [];
    if (props.hasOlderMessages) {
      list.push({ kind: "load-older", id: LOAD_OLDER_ROW_ID });
    }
    list.push(...memberSessionEntries(props.messages, props.cards ?? NO_CARDS));
    return list;
  }, [props.cards, props.hasOlderMessages, props.messages]);

  const estimateRowSize = useCallback((row: MemberSessionRow): number => {
    if (row.kind === "load-older") return 44;
    if (row.kind === "card") return 56;
    return taskFor(row.message, member.id) ? 48 : 160;
  }, [member.id]);

  const renderRow = (row: MemberSessionRow): JSX.Element => {
    if (row.kind === "load-older") {
      return (
        <TimelineLoadMoreRow
          loading={props.olderMessagesLoading}
          disabled={props.olderMessagesLoading}
          onClick={props.onLoadOlderMessages}
        />
      );
    }
    if (row.kind === "card") {
      return <div className="chat-member-session-answered-card" data-testid="chat-member-session-answered-card">{props.renderCard?.(row.approval)}</div>;
    }
    const { message } = row;
    const task = taskFor(message, member.id);
    if (task) {
      return (
        <MessageChatContext.Provider value={props.conversationId}>
          <ChatMemberTaskFold message={message} prompt={task.prompt} fromMain={task.requester === props.mainSessionId} />
        </MessageChatContext.Provider>
      );
    }
    const itemProps = props.messageProps(message);
    // The main session's answer here is told apart by its provider's
    // logo, named by nothing (no label for it in this view).
    const mainSession = message.role === "participant" && message.participantId === props.mainSessionId
      ? itemProps.participants?.find((participant) => participant.id === props.mainSessionId)
      : undefined;
    return (
      <ChatMessageItem
        {...itemProps}
        presentation="sessions"
        authorMark={mainSession ? mainSessionMark(mainSession) : undefined}
        waiting={props.waiting?.get(message.id)}
        queued={props.queued?.get(message.id)}
        onOpenThread={undefined}
      />
    );
  };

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
      listRef.current?.scrollToBottom();
    }
    return sent;
  }

  return (
    <FilePanelOriginContext.Provider value={origin}>
    <section className="chat-thread-panel chat-member-session-panel" aria-label={`${props.title} session`} data-testid="chat-member-session-panel" data-participant-id={member.id} data-read-only={props.readOnly || undefined}>
      <header className="thread-panel-head chat-thread-head chat-member-session-head" data-titlebar>
        <div>
          <PanelBackButton onBack={props.onBack} />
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
      <ChatVirtualPanelList
        key={member.id}
        className="chat-thread-body chat-member-session-body"
        rows={rows}
        estimateSize={estimateRowSize}
        renderRow={renderRow}
        empty={props.messages.length === 0 && !props.cards?.length ? <p className="chat-members-empty">Nothing in this session yet.</p> : undefined}
        focus={props.focus}
        restoreAnchor={props.restoreAnchor}
        followKey={followKey}
        listRef={listRef}
      />
      {props.dock}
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
          participantRoleLabel={emptyRoleLabel}
        />
      )}
    </section>
    </FilePanelOriginContext.Provider>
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
        <FoldCaret />
        <span className="chat-member-task-label">{label}</span>
        {!open && <span className="chat-member-task-preview">{preview}</span>}
      </button>
      <Fold open={open} motion="fade" className="chat-member-task-body">
        <MarkdownText content={props.prompt} />
      </Fold>
    </div>
  );
});
