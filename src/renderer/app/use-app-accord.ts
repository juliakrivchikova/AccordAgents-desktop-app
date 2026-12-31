import { sessionsViewNamesOf } from "../../shared/sessionsViewText";
import { accordCandidates, accordLaunch } from "../../shared/accordCandidates";
import { chatSubagentProvidersOf } from "../../shared/subagentProviders";
import { isChatAssistantParticipant } from "../components/conversation/conversation-display";
import { subagentReadiness } from "../components/chat/subagent-panel";
import { useMachineList } from "../components/chat/use-cli-start-defaults";
import * as React from "react";
import type { AppState } from "./app-state";
import type { useAppViewModel } from "./use-app-view-model";
import type { AppText } from "../lib/i18n";

/** The Accord launcher's dialog and what decides whether an Accord can start in the open chat. */
export function useAppAccord(state: AppState, view: ReturnType<typeof useAppViewModel>) {
  // Machines' CLIs: the Agents of a main session on a machine are those there.
  const machineList = useMachineList();
  const [accordDialogOpen, setAccordDialogOpen] = React.useState(false);
  // The Accord dialog's names in the sessions view, read while it is open.
  const accordChat = view.activeChatConversation;
  const accordDialogNames = React.useMemo(
    () => (accordDialogOpen && accordChat ? sessionsViewNamesOf(accordChat) : undefined),
    [accordDialogOpen, accordChat?.messages, accordChat?.metadata]
  );
  const accordEligibleParticipants = React.useMemo(
    () => view.activeChatParticipants.filter((participant) => !isChatAssistantParticipant(participant)),
    [view.activeChatParticipants]
  );
  // In a chat with a main session the CLIs of its Agents list count too: each
  // without a member yet gets one as the Accord starts.
  // Ready where the main session's members run (subagent-panel.ts), as the side panel lists them.
  const accordMain = accordChat ? accordEligibleParticipants.find((participant) => participant.id === accordChat.metadata.mainSessionParticipantId) : undefined;
  const accordReady = subagentReadiness({
    agents: state.agents, providers: state.settings.providers, hosts: state.settings.cliProviderHosts ?? [], main: accordMain,
    defaults: state.settings.subagentDefaults, thread: chatSubagentProvidersOf(accordChat?.metadata), machines: machineList
  }).ready;
  const accordAgents = accordChat
    ? accordCandidates(accordEligibleParticipants, accordChat, { ready: accordReady, defaults: state.settings.subagentDefaults }).providers
    : [];
  const accordState = accordChat ? accordLaunch({ members: accordEligibleParticipants, providers: accordAgents }, accordChat) : undefined;
  const accordDisabledReason: AppText | undefined = !accordState
    ? "Open a chat to start Accord."
    : accordState.kind === "disabled" ? accordState.reason : undefined;
  const canStartAccord = accordState?.kind === "ready";
  return { accordDialogOpen, setAccordDialogOpen, accordChat, accordDialogNames, accordEligibleParticipants, accordMain, accordAgents, accordState, accordDisabledReason, canStartAccord };
}
