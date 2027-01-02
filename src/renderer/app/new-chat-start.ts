import type { ChatParticipantDraft } from "../components/chat/chat-participant-drafts";
import { selectedOrMentionedChatParticipantDrafts, validateChatStartupDrafts } from "../components/chat/chat-participant-drafts";
import { NEW_CHAT_MAIN_SESSION_PARTICIPANT_ID, newChatDesktopStartFor, newChatMainSessionOverride, newChatMainSessionParticipantDraft, newChatMainSessionPlace } from "../components/chat/chat-main-session-draft";
import { cliStartDefaultsFor, startAccessKey } from "../components/chat/use-cli-start-defaults";
import { mainSessionParticipantId, newChatViewFor } from "../../shared/mainSession";
import { startAccessOnProvider } from "../../shared/cliStartDefaults";
import type { AccordProviderChoice, AttachedInputs, ChatProviderKind, Conversation, StartChatAccordRequest } from "../../shared/types";
import { mergeProgressIntoConversation } from "./conversation-helpers";
import {
  type MainSessionProviderOption,
  mainSessionProviderKey,
  mainSessionProviderOptions,
  resolveMainSessionProvider
} from "../../shared/mainSessionProviders";
import { isAgentSnapshotStale, NO_READY_CLI_MESSAGE, resolveAssistantProviderKind } from "../../shared/cliReadiness";
import { newChatProviderChangedRefusal } from "./chat-action-helpers";
import { newChatMachineGoneRefusal } from "./new-chat-draft";
import type { AppState } from "./app-state";
import type { ConversationActions } from "./use-conversation-actions";

/** The members a chat started from New chat is made with, as its screen
 *  showed them (its first message sent, or an Accord started), checked now;
 *  undefined, with the reason on screen, when it cannot be made. A Stop
 *  while the CLIs are checked throws. */
export async function newChatStartParticipants(
  state: AppState,
  conversationActions: ConversationActions,
  creation: AbortController,
  initialMessage: string
): Promise<ChatParticipantDraft[] | undefined> {
  // The main session runs on what the New chat chip chose for this chat
  // (else Settings → General → New chats' CLI), and the chat is made with
  // it alone (every new chat opens in the sessions view).
  const sessionsView = newChatViewFor() === "sessions";
  const resolveProvider = (agents: typeof state.agents): MainSessionProviderOption | undefined => {
    const kind = resolveAssistantProviderKind({
      agents,
      providers: state.settings.providers,
      explicitKind: state.settings.assistantProviderKind
    });
    if (!sessionsView) return kind ? { kind, label: "" } : undefined;
    const options = mainSessionProviderOptions(agents, state.settings.providers, state.settings.cliProviderHosts);
    return resolveMainSessionProvider(state.newChatMainSessionProvider, options, kind);
  };
  // The main session's provider the screen showed: settings made for it
  // there do not carry over to another one.
  const shownProvider = resolveProvider(state.agents);
  let agents = state.agents;
  if (isAgentSnapshotStale(agents)) {
    try {
      agents = await conversationActions.refreshAgents({
        trigger: "submit",
        ...(shownProvider ? { kinds: [shownProvider.kind] } : {})
      });
    } catch {
      creation.signal.throwIfAborted();
      state.setError("Could not verify CLI readiness. Check again and retry.");
      return undefined;
    }
  }
  const mainProvider = resolveProvider(agents);
  if (!mainProvider) {
    // The saved CLI gives way to any ready one: none is ready.
    state.setError(NO_READY_CLI_MESSAGE);
    return undefined;
  }
  // The provider the chip showed (or chose) stopped being ready before the
  // send: the chat is not silently made on another one; the screen now
  // shows the one it would take, and the next send takes it.
  const refusal = sessionsView
    ? newChatProviderChangedRefusal(state.newChatMainSessionProvider, shownProvider, mainProvider, mainSessionProviderOptions(agents, state.settings.providers, state.settings.cliProviderHosts))
    : undefined;
  if (refusal) {
    state.setError(refusal);
    if (state.newChatMainSessionProvider) state.setNewChatMainSessionProvider?.(undefined);
    return undefined;
  }
  const overrideMadeFor = state.newChatMainSessionOverrideFor;
  const mainSessionRuntimeOverride = shownProvider && mainSessionProviderKey(mainProvider) === mainSessionProviderKey(shownProvider) &&
    !(overrideMadeFor && overrideMadeFor !== mainSessionProviderKey(mainProvider))
    ? newChatMainSessionOverride(state.selectedChatParticipantRuntimeOverrides[NEW_CHAT_MAIN_SESSION_PARTICIPANT_ID], mainProvider)
    : undefined;
  // Every new chat has its main session first, instead of the Chat
  // Assistant (docs/main-session.md). In the sessions view nobody else:
  // the main session makes members itself, and an @handle in the first
  // message picks none.
  // The mode the User's own config starts its CLI in where it will run
  // (this computer, or the machine chosen for it on New chat): the one the
  // screen showed for this provider and place, else read now.
  // How Settings → General → New chats starts it on this provider (a
  // machine no longer set up: this computer), under what was chosen on
  // the screen.
  // The machines read now, as the screen reads them (none known: this computer).
  const machines = sessionsView
    ? await Promise.resolve(window.consensus.listMachines?.()).then((list) => list, () => undefined)
    : undefined;
  creation.signal.throwIfAborted();
  const machineGone = newChatMachineGoneRefusal(mainSessionRuntimeOverride, machines);
  if (machineGone) { state.setError(machineGone); return undefined; }
  const newChatStart = sessionsView
    ? newChatDesktopStartFor(
        state.settings.newChatDefaults,
        mainProvider,
        { machines: machines?.machines ?? [], status: machines?.status ?? [] },
        state.settings.subagentDefaults
      )
    : undefined;
  const place = { kind: mainProvider.kind, ...newChatMainSessionPlace(mainSessionRuntimeOverride, newChatStart) };
  const shownStart = state.newChatMainSessionStartAccess;
  const startAccess = !sessionsView
    ? undefined
    : shownStart && shownStart.key === startAccessKey(mainSessionProviderKey(mainProvider), place)
      ? shownStart.access
      : startAccessOnProvider(mainProvider, (await cliStartDefaultsFor(place))?.access);
  const participants = [
    newChatMainSessionParticipantDraft(mainProvider.kind, mainSessionRuntimeOverride, Boolean(state.repoPath.trim()), mainProvider.hostId, sessionsView, startAccess, newChatStart),
    ...(sessionsView ? [] : selectedOrMentionedChatParticipantDrafts(
      state.settings.chatParticipantConfigs,
      state.selectedChatParticipantConfigIds,
      initialMessage,
      state.selectedChatParticipantRuntimeOverrides
    ))
  ];
  const validation = validateChatStartupDrafts(
    participants,
    state.settings.chatRoleConfigs,
    agents,
    state.settings.chatBehaviorRules,
    state.settings.providers,
    state.settings.cliProviderHosts
  );
  if (validation) {
    state.setError(validation);
    return undefined;
  }
  return participants;
}

export interface StartChatAccordOptions {
  facilitatorParticipantId: string;
  targetParticipantIds: string[];
  /** Agents-list CLIs with no member yet, made members as the Accord starts. */
  targetProviderKinds?: ChatProviderKind[];
  /** The model and effort chosen for some of them. */
  targetProviderChoices?: AccordProviderChoice[];
  subject: string;
  attached?: AttachedInputs;
}

export function startChatAccordRequest(conversationId: string, options: StartChatAccordOptions): StartChatAccordRequest {
  return {
    conversationId,
    facilitatorParticipantId: options.facilitatorParticipantId,
    targetParticipantIds: options.targetParticipantIds,
    ...(options.targetProviderKinds?.length ? { targetProviderKinds: options.targetProviderKinds } : {}),
    ...(options.targetProviderChoices?.length ? { targetProviderChoices: options.targetProviderChoices } : {}),
    subject: options.subject,
    ...(options.attached ? { attached: options.attached } : {})
  };
}

/** A chat just made from New chat's Accord window starts with that Accord,
 *  led by its main session (the only member it has); then the chat is shown,
 *  as saved. Throws when it does not start (nothing shown). */
export async function startAccordInNewChat(
  state: AppState,
  created: Conversation,
  accord: Omit<StartChatAccordOptions, "facilitatorParticipantId" | "targetParticipantIds">,
  show: (saved: Conversation) => void
): Promise<void> {
  const facilitatorParticipantId = mainSessionParticipantId(created.metadata);
  if (!facilitatorParticipantId) {
    throw new Error("The new chat has no main session to lead the Accord.");
  }
  const result = await window.consensus.startChatAccord(startChatAccordRequest(created.id, { ...accord, facilitatorParticipantId, targetParticipantIds: [] }));
  const saved = await window.consensus.getConversation(created.id).catch(() => undefined);
  show(mergeProgressIntoConversation(saved ?? created, state.progressLogRef.current.filter((item) => item.runId === result.runId)));
}
