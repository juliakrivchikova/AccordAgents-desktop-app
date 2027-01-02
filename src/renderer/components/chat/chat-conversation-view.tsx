import { useCallback, useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { LocalFileLinkContext, LocalFileOpenChooser } from "../content/local-file-link";
import { MessageLinkContext } from "../content/markdown-text";
import { ApprovalLinkContext } from "../tasks/task-card-links";
import { MentionDirectoryContext } from "../content/participant-hover-card";
import { useSidePanelWidth } from "../primitives";
import { ChatMemberWaitLabelsContext } from "./chat-roster-status";
import { ChatSessionsPresentationContext } from "./chat-member-mark";
import { ChatCompactionRightContext } from "./chat-compaction-right";
import { ArtifactsContext } from "../artifacts/artifacts-context";
import { PaperLinks } from "../artifacts/open-paper";
import { ArtifactNoteProgressContext, NewestDraftNotesContext } from "./chat-artifact-note-card";
import { ChatAccordDockSlot } from "./chat-accord-dock";
import { ChatAnsweredCardsProvider } from "./chat-answered-cards";
import { ChatJumpToLatest } from "./chat-jump-to-latest";
import { ChatAwaitingDockSlot } from "./chat-awaiting-dock";
import { AccordLinesContext } from "./chat-accord-closed-line";
import { AttachmentPanelContext, FileChangesPanelContext } from "../files/file-panel-context";
import { PictureViewer } from "../files/picture-viewer";
import { ChatConversationTimeline } from "./chat-conversation-timeline";
import { CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY } from "../../lib/chat-split-sizing";
import { markTyped } from "../../lib/unsaved-text";
import { useSidePanelMotion } from "../../lib/use-panel-motion";
import { ChatMembersWaitingForUserContext } from "./use-chat-work-held";
import { ChatViewHeaderContext } from "./chat-view-switch";
import type { ChatPanelMessageContext } from "./chat-sessions-right-panel";
import { ChatSessionsLinksContext, ChatSessionsNamesContext } from "./chat-sessions-links";
import { useWindowRoom } from "../../app/window-room";
import { useWindowChatPanelReport } from "../../app/window-screen";
import type { ChatConversationViewProps } from "./chat-conversation-types";
import { useChatViewModel } from "./use-chat-view-model";
import { createChatViewSends } from "./chat-view-sends";
import { useRestoredThreadRoot } from "./use-restored-thread-root";
import { ChatViewRightSide } from "./chat-view-right-side";
import { ChatViewMainComposer } from "./chat-view-main-composer";
import { ChatQueueEditContext, useQueueEditor } from "./use-queued-message-edit";
import { ChatCommentsContext } from "../comments/chat-comments-context";
import { useChatComments } from "../comments/use-chat-comments";

export type { ChatMessageFocusRequest } from "./chat-conversation-types";

export function ChatConversationView(props: ChatConversationViewProps): JSX.Element {
  const model = useChatViewModel(props);
  const queueEditor = useQueueEditor(props.conversation.id, model.queueEdits);
  const {
    participantStatusById, participants, memberWaitLabels, view, sessions, held, working, topLevelMessages,
    threadSummaries, inferredParticipantRequestsByTrigger, continuedMentionRequestIds,
    contextUsageByParticipant, sessionsByParticipant, compactionRight, mentionDirectory, artifacts,
    artifactNoteProgress, newestDrafts, dockedAccord, accordLines, rightPanel, setSelectedThreadRootId, approvalSubmission,
    choiceSubmission, activityDisclosure, chatMessageActions, chatRoot, sidePanel, pictureViewer, localFileOpen, attachmentPanelContext,
    liveProgressById, selectedThreadRoot, panel, sessionsPanelOpen, hasThread, awaitingItems,
    chatTimelineRows, replyCardsByMessageId, sessionsChrome, sessionsNames, headerState, viewport
  } = model;
  const comments = useChatComments({ conversation: props.conversation, participants, names: sessionsNames, papers: artifacts.artifacts, onWarnings: props.onChatViewWarnings });
  const { sendDraft, sendThreadDraft, handleAppToolApproval } = createChatViewSends(props, model);

  const panelWidth = useSidePanelWidth(chatRoot, hasThread || Boolean(sessions && artifacts.panelOpen), undefined, CHAT_RIGHT_PANEL_WIDTH_STORAGE_KEY);

  useLayoutEffect(() => {
    // Reset before descendant focus effects consume a target for the newly mounted conversation.
    rightPanel.reset();
    approvalSubmission.resetSubmittingIds();
    choiceSubmission.resetSubmittingIds();
    localFileOpen.resetLocalFileChooser();
    pictureViewer.close();
  }, [
    props.conversation.id,
    rightPanel.reset,
    approvalSubmission.resetSubmittingIds,
    choiceSubmission.resetSubmittingIds,
    localFileOpen.resetLocalFileChooser,
    pictureViewer.close
  ]);

  useRestoredThreadRoot(props, model);

  useEffect(() => {
    if (artifacts.panelOpen && panel) {
      rightPanel.close();
    }
  }, [artifacts.panelOpen, panel, rightPanel.close]);

  // Sessions view unifies Artifacts inside the Side Panel: an unselected persisted
  // artifacts slot with no live create request (after restart or upgrade) routes
  // back to the unified Side Panel instead of the legacy Active/Archived list.
  useEffect(() => {
    if (sessions && artifacts.panelOpen && !artifacts.fileTarget && !artifacts.selectedId && artifacts.createRequest === undefined) {
      artifacts.closePanel();
      rightPanel.openMembers();
    }
  }, [sessions, artifacts.panelOpen, artifacts.fileTarget, artifacts.selectedId, artifacts.createRequest, artifacts.closePanel, rightPanel.openMembers]);

  const hasInlineTopBar = Boolean(props.topBar);
  const showArtifactsPanel = artifacts.panelOpen && !hasThread;
  useWindowChatPanelReport(selectedThreadRoot ? "thread"
    : sessionsPanelOpen && panel ? panel.kind
    : showArtifactsPanel ? (artifacts.fileTarget?.kind ?? "documents") : undefined);
  useWindowRoom(hasThread || showArtifactsPanel);

  function openThread(messageId: string): void {
    artifacts.leavePanel();
    setSelectedThreadRootId(messageId);
  }

  function stopRuns(runIds: readonly string[]): void {
    for (const runId of runIds) {
      props.onStopRun?.(runId, { memberStop: true });
    }
  }

  // Stable across renders: the message rows and main composer are memoized, and a new
  // handler on every render re-rendered them on every scroll step, making frames long.
  const rowHandlersRef = useRef({
    openThread,
    handleAppToolApproval,
    sendDraft,
    chooseLocalFileOpenAction: localFileOpen.chooseLocalFileOpenAction
  });
  rowHandlersRef.current = {
    openThread,
    handleAppToolApproval,
    sendDraft,
    chooseLocalFileOpenAction: localFileOpen.chooseLocalFileOpenAction
  };
  const stableOpenThread = useCallback((messageId: string) => rowHandlersRef.current.openThread(messageId), []);
  const stableAppToolApproval = useCallback(
    (...args: Parameters<typeof handleAppToolApproval>) => rowHandlersRef.current.handleAppToolApproval(...args),
    []
  );
  // The reader at the latest message stays there as a pinned area grows or goes.
  const keepAtLatest = (): void => {
    if (viewport.isStuckToBottom) viewport.scrollToChatBottom();
  };
  const stableSendDraft = useCallback(
    (...args: Parameters<typeof sendDraft>) => rowHandlersRef.current.sendDraft(...args),
    []
  );
  const stableChooseLocalFileOpenAction = useCallback(
    (action: Parameters<typeof localFileOpen.chooseLocalFileOpenAction>[0]) => {
      void rowHandlersRef.current.chooseLocalFileOpenAction(action);
    },
    []
  );

  const panelMessageContext: ChatPanelMessageContext = {
    activityDisclosure,
    conversationId: props.conversation.id,
    participants,
    participantStatusById: participantStatusById,
    busy: working,
    submittingChoiceIds: choiceSubmission.submittingIds,
    submittingApprovalIds: approvalSubmission.submittingIds,
    settings: props.settings,
    contextUsageByParticipant,
    sessionsByParticipant,
    continuedMentionRequestIds,
    inferredParticipantRequestsByTrigger,
    liveProgressById,
    ...chatMessageActions,
    onStopRun: props.onStopRun ? chatMessageActions.onStopRun : undefined,
    onSendNow: props.onSendNow ? chatMessageActions.onSendNow : undefined,
    onDismissTurnFinishedNote: props.onDismissTurnFinishedNote ? chatMessageActions.onDismissTurnFinishedNote : undefined,
    onRespondToAppToolApproval: stableAppToolApproval
  };

  // The right side's panels, kept on screen while they slide out. The view is
  // one per chat, so a panel restored with its chat does not slide.
  const rightSide = useSidePanelMotion({
    view: viewport.viewRef,
    scope: "chat",
    slidesOut: !showArtifactsPanel || artifacts.fileTarget?.kind !== "browser",
    content: hasThread || showArtifactsPanel ? (
      <ChatViewRightSide
        chat={props}
        model={model}
        showArtifactsPanel={showArtifactsPanel}
        panelWidth={panelWidth}
        panelMessageContext={panelMessageContext}
        stopRuns={stopRuns}
        sendThreadDraft={sendThreadDraft}
      />
    ) : null
  });

  return (
    <ChatSessionsPresentationContext.Provider value={Boolean(sessions)}><ChatSessionsLinksContext.Provider value={sessionsChrome.links}><ChatSessionsNamesContext.Provider value={sessionsNames}>
    <ChatMemberWaitLabelsContext.Provider value={memberWaitLabels}>
    <ChatMembersWaitingForUserContext.Provider value={held.members}><ChatQueueEditContext.Provider value={queueEditor}><ChatCommentsContext.Provider value={comments}>
    <MentionDirectoryContext.Provider value={mentionDirectory}><ChatCompactionRightContext.Provider value={compactionRight}>
    <MessageLinkContext.Provider value={viewport.focusChatMessage}><ApprovalLinkContext.Provider value={model.openChatCard}>
      <ArtifactsContext.Provider value={artifacts.context}><PaperLinks><ChatAnsweredCardsProvider items={awaitingItems}>
      <ArtifactNoteProgressContext.Provider value={artifactNoteProgress}><NewestDraftNotesContext.Provider value={newestDrafts}>
      <AccordLinesContext.Provider value={accordLines}>
      <LocalFileLinkContext.Provider value={localFileOpen.localFileLinkContext}>
      <AttachmentPanelContext.Provider value={attachmentPanelContext}><FileChangesPanelContext.Provider value={sidePanel.changesContext}>
        <div
          className={`chat-view ${hasInlineTopBar ? "with-inline-topbar" : ""} ${hasThread ? "thread-open" : ""} ${showArtifactsPanel ? "artifacts-open" : ""} ${panelWidth.isResizing ? "resizing-thread" : ""} ${sessions ? "is-sessions-view" : ""}`}
          data-testid="chat-view"
          data-chat-view={view}
          data-right-panel={panel?.kind}
          data-side-panel-motion={rightSide.motion}
          ref={viewport.viewRef}
          style={{ "--chat-thread-width": `${panelWidth.width}px` } as CSSProperties}
          onClick={(event) => {
            // Message links (event.preventDefault) move the highlight; everything else
            // clicked outside the highlighted message dismisses it.
            if (event.defaultPrevented) {
              return;
            }
            viewport.dismissMessageFocus(event.target);
          }}
          // Beside the chat: what is typed there may go with its panel (sidePanelInUse).
          onInput={(event) => { if (!(event.target as Element).closest(".chat-main, .topbar-chat-title")) markTyped(event); }}
        >
          <ChatViewHeaderContext.Provider value={headerState}>{props.topBar}</ChatViewHeaderContext.Provider>
          <div className="chat-main">
            <ChatConversationTimeline
              activityDisclosure={activityDisclosure}
              conversationId={props.conversation.id}
              contextUsageByParticipant={contextUsageByParticipant}
              continuedMentionRequestIds={continuedMentionRequestIds}
              hasOlderMessages={props.hasOlderMessages}
              inferredParticipantRequestsByTrigger={inferredParticipantRequestsByTrigger}
              isRunning={props.isRunning}
              liveProgressById={liveProgressById}
              olderMessagesLoading={props.olderMessagesLoading}
              onApproveMentions={chatMessageActions.onApproveMentions}
              onCompactParticipant={chatMessageActions.onCompactParticipant}
              onLoadOlderMessages={props.onLoadOlderMessages}
              onOpenThread={stableOpenThread}
              onRejectMentions={chatMessageActions.onRejectMentions}
              onRespondToAppToolApproval={stableAppToolApproval}
              onRespondToChoice={chatMessageActions.onRespondToChoice}
              onScroll={viewport.updateStickToBottom}
              onScrollIntent={viewport.markUserScrollIntent}
              onStopRun={props.onStopRun ? chatMessageActions.onStopRun : undefined}
              onSendNow={props.onSendNow ? chatMessageActions.onSendNow : undefined}
              queuedRows={model.queuedRows}
              onToggleReaction={chatMessageActions.onToggleReaction}
              onDismissTurnFinishedNote={props.onDismissTurnFinishedNote ? chatMessageActions.onDismissTurnFinishedNote : undefined}
              participantStatusById={participantStatusById}
              participants={participants}
              rows={chatTimelineRows}
              replyCardsByMessageId={replyCardsByMessageId}
              sessions={sessionsChrome.timeline}
              selectedThreadRootId={selectedThreadRoot?.id}
              sessionsByParticipant={sessionsByParticipant}
              settings={props.settings}
              submittingApprovalIds={approvalSubmission.submittingIds}
              submittingChoiceIds={choiceSubmission.submittingIds}
              threadSummaries={threadSummaries}
              viewport={viewport.timeline}
            />
            <ChatAwaitingDockSlot
              items={awaitingItems}
              messages={props.conversation.messages}
              conversationId={props.conversation.id}
              participants={participants}
              settings={props.settings}
              submittingApprovalIds={approvalSubmission.submittingIds}
              submittingChoiceIds={choiceSubmission.submittingIds}
              onRespondToAppToolApproval={stableAppToolApproval}
              onRespondToChoice={chatMessageActions.onRespondToChoice}
              sessions={sessionsChrome.timeline}
              keepAtLatest={keepAtLatest}
              onCommentsSent={viewport.scrollToChatBottom}
            >
              <ChatAccordDockSlot
                docked={dockedAccord}
                conversationId={props.conversation.id}
                participants={participants}
                keepAtLatest={keepAtLatest}
                onOpenInPanel={sessionsChrome.openAccord}
                panelLaunchId={panel?.kind === "accord" ? panel.launchId : undefined}
              >
                <ChatJumpToLatest shown={!viewport.isStuckToBottom && topLevelMessages.length > 0} onClick={viewport.scrollToChatBottom} />
              </ChatAccordDockSlot>
            </ChatAwaitingDockSlot>
            <ChatViewMainComposer
              conversationId={props.conversation.id}
              repoPath={props.conversation.repoPath}
              savedPrompts={props.settings.chatSavedPrompts}
              chatRoleConfigs={props.settings.chatRoleConfigs}
              draft={props.draft}
              onDraftChange={props.onDraftChange}
              composerPicks={props.composerPicks}
              accordDisabledReason={props.accordDisabledReason}
              accordNeedsAgent={props.accordNeedsAgent}
              onOpenAccord={props.onOpenAccord}
              renderMemberChip={props.renderMemberChip}
              isRunning={props.isRunning}
              onStopRun={props.onStopRun}
              sendNow={model.mainSendNow}
              onJumpToParticipantLastMessage={props.onJumpToParticipantLastMessage}
              participants={participants}
              promptSuggestions={model.promptSuggestions.suggestions}
              activeRunSummary={model.activeRunSummary}
              activeRunParticipantRows={model.activeRunParticipantRows}
              stopWaiting={model.waitingStops.stop}
              waitingTaskRows={model.waitingTaskRows}
              mainSessionId={sessions?.mainSessionId}
              mainContextUsage={sessions ? contextUsageByParticipant.get(sessions.mainSessionId) : undefined}
              heldAll={held.all}
              heldLiveRuns={held.liveRuns}
              heldMembers={held.members}
              working={working}
              repo={model.repo}
              setRepo={model.setRepo}
              explicitLatestComposerProgress={model.latestComposerProgress}
              hasPendingParticipantMessage={model.hasPendingParticipantMessage}
              openAgentsToAdd={model.openAgentsToAdd}
              sendDraft={stableSendDraft}
            />
          </div>
          {rightSide.content}
          <LocalFileOpenChooser
            fileRef={localFileOpen.chooserFileRef}
            open={localFileOpen.chooserOpen}
            onChoose={stableChooseLocalFileOpenAction}
            onOpenChange={localFileOpen.handleLocalFileChooserOpenChange}
          />
          {pictureViewer.opened && (
            <PictureViewer
              {...pictureViewer.opened}
              conversationId={props.conversation.id}
              participants={participants}
              onShow={pictureViewer.show}
              onOpenIn={localFileOpen.openPictureIn}
              onClose={pictureViewer.close}
            />
          )}
        </div>
      </FileChangesPanelContext.Provider></AttachmentPanelContext.Provider>
      </LocalFileLinkContext.Provider>
      </AccordLinesContext.Provider>
      </NewestDraftNotesContext.Provider></ArtifactNoteProgressContext.Provider>
      </ChatAnsweredCardsProvider></PaperLinks></ArtifactsContext.Provider>
    </ApprovalLinkContext.Provider></MessageLinkContext.Provider>
    </ChatCompactionRightContext.Provider></MentionDirectoryContext.Provider>
    </ChatCommentsContext.Provider></ChatQueueEditContext.Provider></ChatMembersWaitingForUserContext.Provider>
    </ChatMemberWaitLabelsContext.Provider>
    </ChatSessionsNamesContext.Provider></ChatSessionsLinksContext.Provider></ChatSessionsPresentationContext.Provider>
  );
}
