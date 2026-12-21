import { useSidePanelWidth } from "../primitives";
import type { ChatPanelMessageContext } from "./chat-sessions-right-panel";
import { ChatSidePanel } from "./chat-side-panel";
import { ChatViewRightPanels } from "./chat-view-right-panels";
import type { ChatConversationViewProps } from "./chat-conversation-types";
import type { ChatViewModel } from "./use-chat-view-model";
import type { createChatViewSends } from "./chat-view-sends";

export function ChatViewRightSide({ chat: props, model, showArtifactsPanel, panelWidth, panelMessageContext, stopRuns, sendThreadDraft }: {
  chat: ChatConversationViewProps;
  model: ChatViewModel;
  showArtifactsPanel: boolean;
  panelWidth: ReturnType<typeof useSidePanelWidth>;
  panelMessageContext: ChatPanelMessageContext;
  stopRuns: (runIds: readonly string[]) => void;
  sendThreadDraft: ReturnType<typeof createChatViewSends>["sendThreadDraft"];
}): JSX.Element {
  const {
    activeRunSummary, waitingStops, sessions, artifacts, latestAccord, rightPanel, selectedThreadDraft,
    setSelectedThreadDraft, sidePanel, localFileOpen, selectedThreadRoot, loadingRestoredThread,
    selectedThreadSummary, panel, sessionsPanelOpen, sideFiles, sideLatestChanges, sidePullRequests,
    hasThread, sessionsChrome, viewport
  } = model;
  return (
    <>
      <ChatViewRightPanels
        shown={hasThread}
        onStartResize={panelWidth.startResize}
        context={panelMessageContext}
        conversation={props.conversation}
        thread={selectedThreadRoot ? {
          root: selectedThreadRoot,
          summary: selectedThreadSummary,
          draft: selectedThreadDraft,
          focus: panel?.kind === "thread" ? panel.focus : undefined,
          restoreAnchor: panel?.kind === "thread" ? panel.restoreAnchor : undefined,
          onDraftChange: setSelectedThreadDraft,
          onSend: (repoFileMentions, imageAttachments, skillMentions, content, fileAttachments) =>
            sendThreadDraft(selectedThreadRoot, repoFileMentions, imageAttachments, skillMentions, content, fileAttachments),
          onClose: rightPanel.close
        } : undefined}
        loadingThread={loadingRestoredThread ? { onClose: rightPanel.close } : undefined}
        sessions={sessions && sessionsPanelOpen ? {
          view: sessions,
          rightPanel,
          runIdsByParticipantId: activeRunSummary.runIdsByParticipantId,
          hasOlderMessages: props.hasOlderMessages,
          olderMessagesLoading: props.olderMessagesLoading,
          onLoadOlderMessages: props.onLoadOlderMessages,
          onSendToMember: props.onSendToMember ?? (async () => false),
          renderMemberSettings: props.renderMemberSettings,
          renderMemberChip: props.renderMemberChip,
          onStopRuns: props.onStopRun ? stopRuns : undefined,
          onStopWaitingTask: props.onStopRun ? (participantId) => waitingStops.stop({ participantId }) : undefined,
          stoppingWaits: waitingStops.stopping,
          latestAccord,
          onOpenAccord: sessionsChrome.openAccord ?? rightPanel.openAccord,
          accordNeedsAgent: props.accordNeedsAgent,
          artifacts: {
            items: artifacts.artifacts,
            loading: artifacts.loading,
            onOpenArtifact: artifacts.openArtifact,
            onCreateArtifact: artifacts.openCreateArtifact
          },
          files: sideFiles,
          latestChangesMessage: sideLatestChanges,
          pullRequests: sidePullRequests,
          onFocusMainMessage: (messageId) => { viewport.focusChatMessage(messageId); },
          onCloseSidePanel: () => {
            artifacts.closePanel();
            rightPanel.close();
          }
        } : undefined}
      />
      {showArtifactsPanel && (
        <ChatSidePanel
          conversation={props.conversation}
          settings={props.settings}
          artifacts={artifacts}
          resolvedChangesMessage={sideLatestChanges}
          backToThread={sidePanel.backToThread}
          backToSidePanel={sessions ? () => {
            artifacts.closePanel();
            rightPanel.openMembers();
          } : undefined}
          sharedResize={sessions ? panelWidth : undefined}
          openFileOutside={(ref, action) => void localFileOpen.openFileOutside(ref, action)}
          openAttachmentOutside={(item, action) => void localFileOpen.requestOpenAttachment(item, action)}
        />
      )}
    </>
  );
}
