import { useCallback, useMemo, useRef } from "react";
import type { ChatParticipant } from "../../shared/types";
import { mainSessionProviderKey, type MainSessionProviderOption } from "../../shared/mainSessionProviders";
import { mainSessionParticipantId } from "../../shared/mainSession";
import { memberSessionMoves } from "../../shared/memberSessionMove";
import { sessionsViewNamesOf } from "../../shared/sessionsViewText";
import { getRestartingMembers, useRestartingMembers } from "./progress-store";
import { ChatMemberActionsMenu, ChatMemberComposerSettings, memberSettingsActions } from "../components/chat/chat-member-model-access";
import { chatContextUsageByParticipant, chatSessionsByParticipant } from "../components/chat/chat-message-metadata";
import { useMembersWithoutPlanUsage } from "../components/chat/plan-usage/use-plan-usage";
import { useMachineList } from "../components/chat/use-cli-start-defaults";
import type { MainSessionActions } from "../components/chat/chat-view-switch";
import type { useAppViewModel } from "./use-app-view-model";
import type { ChatActions } from "./use-chat-actions";
import type { AppText } from "../lib/i18n";

/**
 * The sessions view's settings of one member (the User, 2026-11-21): its
 * model, effort, permission mode and place as quiet controls under its
 * composer (the main session's under the main composer, a member's under its
 * session's composer); its … actions (Restart, Fork to new chat, Remove from
 * chat) in its session's header, the main session's in the chat title's menu.
 */
function SessionMemberActionsMenu(props: Omit<Parameters<typeof ChatMemberActionsMenu>[0], "restartStatus">): JSX.Element {
  const restartingById = useRestartingMembers();
  return <ChatMemberActionsMenu {...props} restartStatus={restartingById.get(props.participant.id)} />;
}

export interface SessionsMemberSettingsInput {
  view: ReturnType<typeof useAppViewModel>;
  chatActions: Pick<ChatActions, "updateChatParticipantRuntime" | "restartChatParticipant" | "removeChatParticipant" | "checkChatProviderSwitch" | "switchChatParticipantProvider">;
  /** The providers a member's session can move to (docs/design/provider-switch). */
  providerOptions: readonly MainSessionProviderOption[];
  forkToNewChat: (participantId: string) => unknown;
  forkToNewChatReason: (participant: ChatParticipant) => AppText | undefined;
}

/** The session id is in the plan usage card of the member's ring; its …
 *  menu offers it only where there is no ring (the User, 2026-12-22). */
type SessionIdPlaces = { sessionIds: ReadonlyMap<string, string | undefined>; withoutRing: ReadonlySet<string> };

export function sessionsMemberSettings(input: SessionsMemberSettingsInput & SessionIdPlaces): {
  controls: (memberId: string) => JSX.Element | null;
  actions: (memberId: string) => JSX.Element | null;
  mainSessionActions: MainSessionActions;
} {
  const { view, chatActions } = input;
  const conversation = view.activeChatConversation;
  const mainId = conversation ? mainSessionParticipantId(conversation.metadata) : undefined;
  const memberOf = (memberId: string): ChatParticipant | undefined => view.activeChatParticipants.find((candidate) => candidate.id === memberId);
  const actionProps = (memberId: string, participant: ChatParticipant) => ({
    status: view.participantStatusById.get(memberId),
    onRestart: (participantId: string, stopBackgroundTasks: boolean) => chatActions.restartChatParticipant(participantId, stopBackgroundTasks),
    onStopRestart: (runId: string) => void window.consensus.cancelReview(runId),
    onRemove: mainId === memberId ? undefined : () => void chatActions.removeChatParticipant(memberId),
    removeDisabledReason: view.busyParticipantIds.has(memberId) ? "busy" as const : undefined,
    onForkToNewChat: () => void input.forkToNewChat(memberId),
    forkToNewChatDisabledReason: input.forkToNewChatReason(participant),
    sessionId: input.withoutRing.has(memberId) ? input.sessionIds.get(memberId) : undefined
  });
  return {
    controls: (memberId) => {
      const participant = memberOf(memberId);
      if (!conversation || !participant) return null;
      const status = view.participantStatusById.get(memberId);
      const hasRun = view.participantHasRunById.get(memberId) === true;
      return (
        <ChatMemberComposerSettings
          participant={participant}
          contextUsage={chatContextUsageByParticipant(conversation).get(memberId)}
          sessionId={input.sessionIds.get(memberId)}
          working={status === "running" || status === "compacting"}
          runLocationLocked={hasRun && !memberSessionMoves(participant)}
          runLocationMoves={hasRun && memberSessionMoves(participant)}
          mainSession={mainId && mainId !== memberId ? memberOf(mainId) : undefined}
          onUpdate={(participantId, patch) => chatActions.updateChatParticipantRuntime(participantId, patch)}
          providerSwitch={{
            options: input.providerOptions,
            check: (targets) => chatActions.checkChatProviderSwitch(memberId, targets),
            onSwitch: (target, generation, inserts) => void chatActions.switchChatParticipantProvider(memberId, target, generation, inserts),
            memberTitle: mainId === memberId ? undefined : sessionsViewNamesOf(conversation)?.titleOf(participant.handle)
          }}
        />
      );
    },
    actions: (memberId) => {
      const participant = memberOf(memberId);
      if (!conversation || !participant) return null;
      return <SessionMemberActionsMenu participant={participant} {...actionProps(memberId, participant)} />;
    },
    mainSessionActions: (memberId, close, backgroundTaskCount) => {
      const participant = memberOf(memberId);
      if (!conversation || !participant) return [];
      return memberSettingsActions({
        participant,
        backgroundTaskCount,
        close,
        restartStatus: getRestartingMembers().get(memberId),
        ...actionProps(memberId, participant)
      });
    }
  };
}

/**
 * Memoizes the render callbacks by the member data they actually read so
 * unrelated App updates (such as prepending older messages on scroll) keep
 * callback identity stable, while any participant, context-usage, status,
 * hasRun, busy, or fork-reason change immediately invalidates them.
 */
export function useSessionsMemberSettings(input: SessionsMemberSettingsInput): {
  controls: (memberId: string) => JSX.Element | null;
  actions: (memberId: string) => JSX.Element | null;
  mainSessionActions: MainSessionActions;
} {
  const { view } = input;
  const conversation = view.activeChatConversation;
  const mainId = conversation ? mainSessionParticipantId(conversation.metadata) : undefined;
  const contextUsageById = useMemo(
    () => (conversation ? chatContextUsageByParticipant(conversation) : undefined),
    [conversation?.id, conversation?.metadata.agentContextUsageByParticipant]
  );
  const sessions = conversation?.metadata.participantSessions;
  const sessionIds = useMemo(
    () => new Map([...chatSessionsByParticipant(conversation).values()].map((session) => [session.participantId, session.sessionId])),
    [conversation?.id, sessions]
  );
  const withoutRingKey = useMembersWithoutPlanUsage(view.activeChatParticipants, useMachineList());
  const withoutRing = useMemo(() => new Set(withoutRingKey.split("\n")), [withoutRingKey]);
  const controlsKey = conversation
    ? JSON.stringify([
        conversation.id,
        mainId ?? "",
        input.providerOptions.map(mainSessionProviderKey),
        view.activeChatParticipants.map((participant) => {
          const status = view.participantStatusById.get(participant.id);
          return [
            participant,
            sessionIds.get(participant.id) ?? "",
            contextUsageById?.get(participant.id) ?? null,
            status === "running" || status === "compacting",
            view.participantHasRunById.get(participant.id) === true
          ];
        })
      ])
    : "";
  const actionsKey = conversation
    ? JSON.stringify([
        conversation.id,
        mainId ?? "",
        view.activeChatParticipants.map((participant) => [
          participant,
          withoutRing.has(participant.id) ? sessionIds.get(participant.id) ?? "" : "",
          view.participantStatusById.get(participant.id) ?? "",
          view.busyParticipantIds.has(participant.id),
          input.forkToNewChatReason(participant) ?? ""
        ])
      ])
    : "";

  const settings = sessionsMemberSettings({ ...input, sessionIds, withoutRing });
  const latestRef = useRef(settings);
  latestRef.current = settings;

  const controls = useCallback((memberId: string) => latestRef.current.controls(memberId), [controlsKey]);
  const actions = useCallback((memberId: string) => latestRef.current.actions(memberId), [actionsKey]);
  const mainSessionActions = useCallback<MainSessionActions>(
    (memberId, close, backgroundTaskCount) => latestRef.current.mainSessionActions(memberId, close, backgroundTaskCount),
    [actionsKey]
  );

  return { controls, actions, mainSessionActions };
}
