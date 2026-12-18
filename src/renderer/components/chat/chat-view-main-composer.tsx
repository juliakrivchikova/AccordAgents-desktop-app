import { memo, useCallback, useMemo } from "react";
import { sessionsComposerProps } from "./chat-sessions-composer";
import { chatDraftKey, draftKey, isEmptyDraftText, useStoredDraft } from "../../app/composer-draft-store";
import { useLatestComposerProgress } from "../../app/progress-store";
import { ACCORD_NEEDS_AGENT_TOOLTIP } from "../../../shared/accordCandidates";
import type { ActiveChatRunSummary } from "../../../shared/chatActiveRuns";
import type {
  AgentContextUsage,
  CancelReviewOptions,
  ChatParticipant,
  ChatRoleConfig,
  ChatSavedPromptConfig,
  GitRepoInfo,
  ReviewProgress
} from "../../../shared/types";
import { RunStatusLine } from "../conversation/timeline-primitives";
import { ChatBackgroundTasksLine } from "./chat-background-tasks-line";
import { ChatComposer, type ChatComposerPicks, type ChatComposerSendNow } from "./chat-composer";
import { ChatComposerQueue, NO_QUEUE_EDITS, type ChatQueuedMessage, type QueueEditState } from "./chat-composer-queue";
import { useQueuedMessageEdit } from "./use-queued-message-edit";
import { renderComposerMemberMark } from "./chat-member-mark";
import { chatRoleLabel } from "./chat-conversation-data";
import { sessionsComposerSuggestions } from "./use-chat-composer-suggestions";
import { ComposerRepoLead } from "./composer-context";
import { FOLDER_BUSY_REASON } from "../../../shared/newChat";
import type { ChatConversationViewProps } from "./chat-conversation-types";
import type { ChatViewModel } from "./use-chat-view-model";
import type { createChatViewSends } from "./chat-view-sends";

const NO_RUN_IDS: readonly string[] = [];

function ChatComposerStatusLine(props: {
  explicitProgress?: ReviewProgress;
  heldLiveRuns: ReadonlyMap<string, string>;
  heldMembers: ReadonlyMap<string, string>;
}): JSX.Element | null {
  const storeProgress = useLatestComposerProgress(
    props.heldLiveRuns,
    props.heldMembers,
    !props.explicitProgress
  );
  const progress = props.explicitProgress ?? storeProgress;
  return progress ? (
    <div className="chat-composer-status">
      <RunStatusLine progress={progress} />
    </div>
  ) : null;
}

export interface ChatViewMainComposerProps {
  conversationId: string;
  repoPath?: string;
  savedPrompts: ChatSavedPromptConfig[];
  chatRoleConfigs: ChatRoleConfig[];
  draft?: string;
  onDraftChange?: (value: string) => void;
  composerPicks?: ChatComposerPicks;
  accordDisabledReason?: string;
  accordNeedsAgent?: boolean;
  onOpenAccord?: () => void;
  renderMemberChip?: ChatConversationViewProps["renderMemberChip"];
  isRunning: boolean;
  onStopRun?: (runId: string, options?: CancelReviewOptions) => void;
  sendNow?: ChatComposerSendNow;
  queue?: readonly ChatQueuedMessage[];
  queueEdits?: readonly QueueEditState[];
  onSendNow?: (runId: string, waitingRunId?: string) => void;
  onJumpToParticipantLastMessage: (participantId: string) => void;
  participants: ChatParticipant[];
  promptSuggestions: ChatViewModel["promptSuggestions"]["suggestions"];
  activeRunSummary: ActiveChatRunSummary;
  activeRunParticipantRows: ChatViewModel["activeRunParticipantRows"];
  stopWaiting: ChatViewModel["waitingStops"]["stop"];
  waitingTaskRows: ChatViewModel["waitingTaskRows"];
  mainSessionId?: string;
  mainContextUsage?: AgentContextUsage;
  heldAll: boolean;
  heldLiveRuns: ReadonlyMap<string, string>;
  heldMembers: ReadonlyMap<string, string>;
  working: boolean;
  repo?: GitRepoInfo;
  setRepo: (repo: GitRepoInfo) => void;
  explicitLatestComposerProgress?: ReviewProgress;
  hasPendingParticipantMessage: boolean;
  openAgentsToAdd: () => void;
  sendDraft: ReturnType<typeof createChatViewSends>["sendDraft"];
}

export const ChatViewMainComposer = memo(function ChatViewMainComposer(props: ChatViewMainComposerProps): JSX.Element {
  const {
    conversationId, repoPath, savedPrompts, chatRoleConfigs, composerPicks,
    accordDisabledReason, accordNeedsAgent, onOpenAccord, renderMemberChip, isRunning,
    onStopRun, sendNow, queue = [], queueEdits = NO_QUEUE_EDITS, onSendNow, onJumpToParticipantLastMessage, participants, promptSuggestions,
    activeRunSummary, activeRunParticipantRows, stopWaiting, waitingTaskRows, mainSessionId,
    heldAll, heldLiveRuns, heldMembers, working, repo, setRepo, explicitLatestComposerProgress,
    hasPendingParticipantMessage, openAgentsToAdd, sendDraft
  } = props;
  const composerKey = chatDraftKey(conversationId);
  const [storedText, setStoredText] = useStoredDraft<string>(
    props.draft === undefined ? draftKey("text", composerKey) : undefined,
    "",
    isEmptyDraftText
  );
  const draft = props.draft ?? storedText;
  const onDraftChange = props.onDraftChange ?? setStoredText;
  const edit = useQueuedMessageEdit(conversationId, draft, onDraftChange, queueEdits);
  const onSend = edit.editing
    ? async (...[, images, , content, files]: Parameters<typeof sendDraft>) => edit.save(content ?? draft, (images?.length ?? 0) + (files?.length ?? 0))
    : sendDraft;
  const suggestions = useMemo(
    () => sessionsComposerSuggestions(promptSuggestions, mainSessionId),
    [promptSuggestions, mainSessionId]
  );
  const allActiveRows = useMemo(
    () => [...activeRunParticipantRows, ...waitingTaskRows],
    [activeRunParticipantRows, waitingTaskRows]
  );
  const handleStopWaiting = useCallback((participantId: string) => stopWaiting({ participantId }), [stopWaiting]);
  const handleStopAllRuns = useMemo(() => (
    onStopRun
      ? () => {
          for (const runId of activeRunSummary.runIds) {
            onStopRun(runId, { memberStop: true });
          }
          // And the tasks whose members wait on their own requests (no run).
          stopWaiting({});
        }
      : undefined
  ), [activeRunSummary.runIds, onStopRun, stopWaiting]);
  const handleStopParticipantRuns = useMemo(() => (
    onStopRun
      ? (runIds: readonly string[]) => {
          for (const runId of runIds) {
            onStopRun(runId, { memberStop: true });
          }
        }
      : undefined
  ), [onStopRun]);
  const participantRoleLabel = useCallback(
    (participant: ChatParticipant) => chatRoleLabel(chatRoleConfigs, participant),
    [chatRoleConfigs]
  );
  const mainRunIds = mainSessionId ? (activeRunSummary.runIdsByParticipantId.get(mainSessionId) ?? NO_RUN_IDS) : NO_RUN_IDS;
  const sessionsProps = useMemo(
    () => sessionsComposerProps(mainSessionId, undefined, { runIds: mainRunIds, onStopRun }),
    [mainSessionId, mainRunIds, onStopRun]
  );
  // Render the main session's settings chip directly on each render instead of
  // caching a ReactElement inside useMemo so model/effort/permission/context
  // changes are never served from a stale snapshot.
  const footerChip = mainSessionId ? renderMemberChip?.(mainSessionId) : undefined;
  const statusNode = working && !hasPendingParticipantMessage ? (
    <ChatComposerStatusLine
      explicitProgress={explicitLatestComposerProgress}
      heldLiveRuns={heldLiveRuns}
      heldMembers={heldMembers}
    />
  ) : undefined;
  const contextLead = mainSessionId ? (
    <ComposerRepoLead
      repoPath={repoPath}
      repo={repo}
      onRepoChange={setRepo}
      lockedReason={isRunning ? FOLDER_BUSY_REASON : undefined}
    />
  ) : undefined;
  const below = mainSessionId ? <ChatBackgroundTasksLine participantId={mainSessionId} /> : undefined;

  return (
    <ChatComposer
      participants={participants}
      savedPrompts={savedPrompts}
      conversationId={conversationId}
      repoPath={repoPath}
      draftKey={composerKey}
      draft={draft}
      picks={composerPicks}
      suggestions={suggestions}
      onDraftChange={onDraftChange}
      onSend={onSend}
      accordDisabledReason={accordDisabledReason}
      {...(accordNeedsAgent && mainSessionId ? { accordHint: ACCORD_NEEDS_AGENT_TOOLTIP, onOpenAccord: openAgentsToAdd } : { onOpenAccord })}
      isRunning={working}
      runsWaitForUser={heldAll}
      activeRunCount={activeRunSummary.runIds.length}
      activeRunParticipantRows={allActiveRows}
      waitingTaskCount={waitingTaskRows.length}
      onStopWaiting={handleStopWaiting}
      onStopAllRuns={handleStopAllRuns}
      onStopParticipantRuns={handleStopParticipantRuns}
      onJumpToParticipantLastMessage={onJumpToParticipantLastMessage}
      placeholder="Message @name, /name, or #path..."
      {...sessionsProps}
      footerChip={footerChip}
      status={statusNode}
      queue={<ChatComposerQueue items={queue} onTakeBack={onStopRun} onSendNow={onSendNow}
        edit={{ editing: edit.editing, refusal: edit.refusal, onEdit: (id) => void edit.start(id), onSave: () => void edit.save(draft), onCancel: edit.cancel }} />}
      contextLead={contextLead}
      testId="chat-main-composer"
      below={below}
      sendNow={sendNow}
      takesFocusRequests
      renderParticipantAvatar={renderComposerMemberMark}
      participantRoleLabel={participantRoleLabel}
    />
  );
});
ChatViewMainComposer.displayName = "ChatViewMainComposer";
