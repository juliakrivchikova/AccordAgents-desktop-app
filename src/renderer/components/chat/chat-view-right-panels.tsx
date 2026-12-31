import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { XIcon } from "@phosphor-icons/react";

import { Delayed } from "@/components/ui/delayed";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { DockedAccord } from "../../../shared/accordProgress";
import type { ArtifactSummary, ChatFileInput, ChatImageInput, ChatSkillMention, Conversation, RepoFileMention } from "../../../shared/types";
import { IconButton, SidePanelResizer } from "../primitives";
import type { ChatMemberSendRequest } from "./chat-member-session-panel";
import { ChatSessionsRightPanel, type ChatPanelMessageContext } from "./chat-sessions-right-panel";
import type { ChatThreadSummary } from "./chat-thread-data";
import { ChatThreadPanel } from "./chat-thread-panel";
import type { ChatVirtualPanelAnchor, ChatVirtualPanelFocus } from "./chat-virtual-panel-list";
import type { SidePullRequestsState } from "../side-panel/use-side-pull-requests";
import type { ChatRightPanelState } from "./use-chat-right-panel";
import type { ChatSideFilesState } from "./use-chat-side-files";
import type { ChatSessionsView } from "./use-chat-sessions-view";

type ChatMessage = Conversation["messages"][number];

/**
 * The chat's right panel beside the timeline, with its resizer: a thread in
 * the classic view; the members list, one member's session or an Accord in
 * the sessions view. Artifacts and files share the place (ChatSidePanel).
 */
export function ChatViewRightPanels(props: {
  shown: boolean;
  onStartResize: (event: ReactPointerEvent<HTMLDivElement>) => void;
  context: ChatPanelMessageContext;
  conversation: Conversation;
  thread?: {
    root: ChatMessage;
    summary?: ChatThreadSummary;
    draft: string;
    focus?: ChatVirtualPanelFocus;
    restoreAnchor?: ChatVirtualPanelAnchor;
    onDraftChange: (value: string) => void;
    onSend: (repoFileMentions?: RepoFileMention[], imageAttachments?: ChatImageInput[], skillMentions?: ChatSkillMention[], content?: string, fileAttachments?: ChatFileInput[]) => Promise<boolean>;
    onClose: () => void;
  };
  /** Restored classic thread whose root message is still loading from older pages. */
  loadingThread?: { onClose: () => void };
  sessions?: {
    view: ChatSessionsView;
    rightPanel: ChatRightPanelState;
    onBack?: () => void;
    runIdsByParticipantId: ReadonlyMap<string, readonly string[]>;
    hasOlderMessages: boolean;
    olderMessagesLoading: boolean;
    onLoadOlderMessages: () => void;
    onSendToMember: (request: ChatMemberSendRequest) => Promise<boolean>;
    onStopRuns?: (runIds: readonly string[]) => void;
    /** The User's Stop of a member waiting on its own requests in a task,
     *  and the members whose Stop is on its way (useWaitingTaskStops). */
    onStopWaitingTask?: (participantId: string) => void;
    stoppingWaits?: ReadonlySet<string>;
    listedAccords: DockedAccord[];
    onOpenAccord: (launchId: string) => void;
    accordNeedsAgent?: boolean;
    renderMemberSettings?: (participantId: string) => ReactNode;
    renderMemberChip?: (participantId: string) => ReactNode;
    artifacts?: {
      items: readonly ArtifactSummary[];
      loading?: boolean;
      onOpenArtifact: (artifactId: string) => void;
      onCreateArtifact: () => void;
    };
    files?: ChatSideFilesState;
    latestChangesMessage?: ChatMessage;
    pullRequests?: SidePullRequestsState;
    onFocusMainMessage?: (messageId: string) => void;
    onCloseSidePanel?: () => void;
  };
}): JSX.Element {
  useLocale();
  const { context, thread, sessions } = props;
  return (
    <>
      {props.shown && <SidePanelResizer onStartResize={props.onStartResize} />}
      {thread && (
        <ChatThreadPanel
          activityDisclosure={context.activityDisclosure}
          rootMessage={thread.root}
          replies={thread.summary?.replies ?? []}
          replyCount={thread.summary?.countedReplies.length ?? 0}
          participants={context.participants}
          participantStatusById={context.participantStatusById}
          conversationId={props.conversation.id}
          repoPath={props.conversation.repoPath}
          contextUsageByParticipant={context.contextUsageByParticipant}
          sessionsByParticipant={context.sessionsByParticipant}
          settings={context.settings}
          draft={thread.draft}
          busy={context.busy}
          focus={thread.focus}
          restoreAnchor={thread.restoreAnchor}
          submittingChoiceIds={context.submittingChoiceIds}
          liveProgressById={context.liveProgressById}
          onDraftChange={thread.onDraftChange}
          onSend={thread.onSend}
          onClose={thread.onClose}
          onApproveMentions={context.onApproveMentions}
          onRejectMentions={context.onRejectMentions}
          onRespondToChoice={context.onRespondToChoice}
          onToggleReaction={context.onToggleReaction}
          onDismissTurnFinishedNote={context.onDismissTurnFinishedNote}
          onCompactParticipant={context.onCompactParticipant}
          onStopRun={context.onStopRun}
          onSendNow={context.onSendNow}
          continuedMentionRequestIds={context.continuedMentionRequestIds}
          inferredParticipantRequestsByTrigger={context.inferredParticipantRequestsByTrigger}
          submittingApprovalIds={context.submittingApprovalIds}
          onRespondToAppToolApproval={context.onRespondToAppToolApproval}
        />
      )}
      {!thread && props.loadingThread && (
        <section className="chat-thread-panel" aria-label={t("Thread")} data-testid="chat-thread-loading-panel">
          <header className="thread-panel-head chat-thread-head" data-titlebar>
            <h2>{t("Thread")}</h2>
            <div className="thread-panel-actions">
              <IconButton icon={XIcon} label={t("Close thread")} tooltip={t("Close")} onClick={props.loadingThread.onClose} />
            </div>
          </header>
          <div className="chat-thread-body">
            <p className="chat-members-empty"><Delayed>{t("Loading thread…")}</Delayed></p>
          </div>
        </section>
      )}
      {sessions && (
        <ChatSessionsRightPanel
          rightPanel={sessions.rightPanel}
          onBack={sessions.onBack}
          sessions={sessions.view}
          conversation={props.conversation}
          participants={context.participants}
          participantStatusById={context.participantStatusById}
          runIdsByParticipantId={sessions.runIdsByParticipantId}
          messageContext={context}
          hasOlderMessages={sessions.hasOlderMessages}
          olderMessagesLoading={sessions.olderMessagesLoading}
          onLoadOlderMessages={sessions.onLoadOlderMessages}
          onSendToMember={sessions.onSendToMember}
          onStopRuns={sessions.onStopRuns}
          onStopWaitingTask={sessions.onStopWaitingTask}
          stoppingWaits={sessions.stoppingWaits}
          listedAccords={sessions.listedAccords}
          onOpenAccord={sessions.onOpenAccord}
          accordNeedsAgent={sessions.accordNeedsAgent}
          renderMemberSettings={sessions.renderMemberSettings}
          renderMemberChip={sessions.renderMemberChip}
          artifacts={sessions.artifacts}
          files={sessions.files}
          latestChangesMessage={sessions.latestChangesMessage}
          pullRequests={sessions.pullRequests}
          onFocusMainMessage={sessions.onFocusMainMessage}
          onCloseSidePanel={sessions.onCloseSidePanel}
        />
      )}
    </>
  );
}
