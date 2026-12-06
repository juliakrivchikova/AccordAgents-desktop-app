import { sessionsComposerProps } from "./chat-sessions-composer";
import { chatDraftKey } from "../../app/composer-draft-store";
import { ACCORD_NEEDS_AGENT_TOOLTIP } from "../../../shared/accordCandidates";
import { RunStatusLine } from "../conversation/timeline-primitives";
import { ChatBackgroundTasksLine } from "./chat-background-tasks-line";
import { ChatComposer } from "./chat-composer";
import { renderComposerMemberMark } from "./chat-member-mark";
import { chatRoleLabel } from "./chat-conversation-data";
import { sessionsComposerSuggestions } from "./use-chat-composer-suggestions";
import { composerSendNow } from "./chat-waiting-message";
import { ComposerRepoLead } from "./composer-context";
import { FOLDER_BUSY_REASON } from "../../../shared/newChat";
import type { ChatConversationViewProps } from "./chat-conversation-types";
import type { ChatViewModel } from "./use-chat-view-model";
import type { createChatViewSends } from "./chat-view-sends";

export function ChatViewMainComposer({ chat: props, model, sendDraft }: {
  chat: ChatConversationViewProps;
  model: ChatViewModel;
  sendDraft: ReturnType<typeof createChatViewSends>["sendDraft"];
}): JSX.Element {
  const { participants, promptSuggestions, activeRunSummary, activeRunParticipantRows, waitingStops, waitingTaskRows, sessions, held, working, repo, setRepo, latestComposerProgress, hasPendingParticipantMessage, openAgentsToAdd } = model;
  return (
            <ChatComposer
              participants={participants}
              savedPrompts={props.settings.chatSavedPrompts}
              conversationId={props.conversation.id}
              repoPath={props.conversation.repoPath}
              draftKey={chatDraftKey(props.conversation.id)}
              draft={props.draft}
              picks={props.composerPicks}
              suggestions={sessionsComposerSuggestions(promptSuggestions.suggestions, sessions?.mainSessionId)}
              onDraftChange={props.onDraftChange}
              onSend={sendDraft}
              accordDisabledReason={props.accordDisabledReason}
              {...(props.accordNeedsAgent && sessions ? { accordHint: ACCORD_NEEDS_AGENT_TOOLTIP, onOpenAccord: openAgentsToAdd } : { onOpenAccord: props.onOpenAccord })}
              isRunning={working}
              runsWaitForUser={held.all}
              activeRunCount={activeRunSummary.runIds.length}
              activeRunParticipantRows={[...activeRunParticipantRows, ...waitingTaskRows]}
              waitingTaskCount={waitingTaskRows.length}
              onStopWaiting={(participantId) => waitingStops.stop({ participantId })}
              onStopAllRuns={props.onStopRun ? () => {
                for (const runId of activeRunSummary.runIds) {
                  props.onStopRun?.(runId);
                }
                // And the tasks whose members wait on their own requests (no run).
                waitingStops.stop({});
              } : undefined}
              onStopParticipantRuns={props.onStopRun ? (runIds) => {
                for (const runId of runIds) {
                  props.onStopRun?.(runId);
                }
              } : undefined}
              onJumpToParticipantLastMessage={props.onJumpToParticipantLastMessage}
              placeholder="Message @name, /name, or #path..."
              {...sessionsComposerProps(sessions?.mainSessionId, props.renderMemberChip,
                { runIds: activeRunSummary.runIdsByParticipantId.get(sessions?.mainSessionId ?? "") ?? [], onStopRun: props.onStopRun })}
              status={working && !hasPendingParticipantMessage && latestComposerProgress ? <RunStatusLine progress={latestComposerProgress} /> : undefined}
              contextLead={sessions ? <ComposerRepoLead repoPath={props.conversation.repoPath} repo={repo} onRepoChange={setRepo}
                lockedReason={props.isRunning ? FOLDER_BUSY_REASON : undefined} /> : undefined}
              testId="chat-main-composer"
              below={sessions ? <ChatBackgroundTasksLine participantId={sessions.mainSessionId} /> : undefined}
              sendNow={sessions && composerSendNow(props.conversation.messages, sessions.mainSessionId, props.onSendNow)}
              takesFocusRequests
              renderParticipantAvatar={renderComposerMemberMark}
              participantRoleLabel={(participant) => chatRoleLabel(props.settings.chatRoleConfigs, participant)}
            />
  );
}
