import { useCallback, useEffect, useMemo, useRef } from "react";

import type { ChatParticipant } from "../../../shared/types";
import {
  addableSavedParticipantConfigs,
  selectedOrMentionedChatParticipantDrafts
} from "./chat-participant-drafts";
import {
  isNewChatMainSessionOption,
  NEW_CHAT_MAIN_SESSION_PARTICIPANT_ID,
  newChatMainSessionParticipantConfig,
  newChatDesktopStartFor,
  newChatMainSessionOverride,
  newChatMainSessionParticipantDraft,
  newChatMainSessionPlace
} from "./chat-main-session-draft";
import { startAccessKey, useCliStartDefaults, useMachineList } from "./use-cli-start-defaults";
import { participantOptionInvalidReason } from "./chat-cli-readiness";
import {
  assistantSubstituteNote,
  resolveAssistantProviderKind
} from "../../../shared/cliReadiness";
import { sortSavedParticipantOptionsByUsage } from "./new-chat-participant-usage";
import type { ChatModelAccessPatch } from "./chat-model-access-picker";
import { newChatViewFor } from "../../../shared/mainSession";
import { startAccessOnProvider } from "../../../shared/cliStartDefaults";
import {
  type MainSessionProviderOption,
  mainSessionProviderKey,
  mainSessionProviderOptions,
  resolveMainSessionProvider
} from "../../../shared/mainSessionProviders";
import type { NewChatScreenProps } from "./new-chat-screen-props";

/** Whether the main session's settings on the New chat screen were made for
 *  another provider than the one it is on now (none recorded: made before
 *  any provider was, they are its own). */
export function mainSessionOverrideForOtherProvider(madeFor: string | undefined, providerKey: string | undefined): boolean {
  return Boolean(madeFor) && Boolean(providerKey) && madeFor !== providerKey;
}

const NO_MENTIONS: ChatParticipant[] = [];

export function useNewChatMainSession(props: NewChatScreenProps) {
  const assistantProviderKind = useMemo(
    () => resolveAssistantProviderKind({
      agents: props.agents,
      providers: props.settings.providers,
      explicitKind: props.settings.assistantProviderKind
    }),
    [props.agents, props.settings.assistantProviderKind, props.settings.providers]
  );
  // Every new chat opens in the sessions view, whose New chat has no members
  // picker: its composer's controls choose the main session's provider,
  // model, effort and access, as T3 Code's does (the User, 2026-11-21),
  // starting from Settings → General → New chats. The classic branches
  // below are no longer reached (newChatViewFor).
  const sessionsView = newChatViewFor() === "sessions";
  const providerOptions = useMemo(
    () => mainSessionProviderOptions(props.agents, props.settings.providers, props.settings.cliProviderHosts),
    [props.agents, props.settings.cliProviderHosts, props.settings.providers]
  );
  const mainProvider = useMemo<MainSessionProviderOption | undefined>(
    () => sessionsView
      ? resolveMainSessionProvider(props.mainSessionProvider, providerOptions, assistantProviderKind)
      : assistantProviderKind ? { kind: assistantProviderKind, label: "" } : undefined,
    [assistantProviderKind, props.mainSessionProvider, providerOptions, sessionsView]
  );
  const mainKind = mainProvider?.kind;
  const mainHostId = mainProvider?.hostId;
  const chosenProviderInEffect = sessionsView && Boolean(props.mainSessionProvider) && Boolean(mainProvider) &&
    mainSessionProviderKey(mainProvider!) === mainSessionProviderKey(props.mainSessionProvider!);
  // The provider chosen on the chip stopped being ready: said, never taken silently.
  const chosenProviderGone = sessionsView && Boolean(props.mainSessionProvider) && !chosenProviderInEffect;
  // The main session's saved CLI is not ready: this chat takes a ready one
  // (or an added provider when none is), and says so.
  const assistantNote = useMemo(
    () => assistantSubstituteNote({
      agents: props.agents,
      providers: props.settings.providers,
      explicitKind: props.settings.assistantProviderKind,
      addedProvider: mainProvider?.hostLabel
    }),
    [mainProvider?.hostLabel, props.agents, props.settings.assistantProviderKind, props.settings.providers]
  );
  // The main session moved to another provider (its saved CLI signed in or
  // out, another one chosen on the chip, or Settings changed while this
  // screen was closed): what was set for it here (model, effort, access,
  // where it runs) was for the one before and is dropped, as the classic
  // New chat always did; another provider's model never reaches a CLI.
  const mainProviderKey = mainProvider ? mainSessionProviderKey(mainProvider) : undefined;
  const { onSelectedParticipantRuntimeOverridesChange } = props;
  // Kept by App so it holds between visits; a screen given no keeper keeps
  // it itself while it is open.
  const ownOverrideFor = useRef<string | undefined>();
  const mainSessionOverrideFor = props.onMainSessionOverrideForChange ? props.mainSessionOverrideFor : ownOverrideFor.current;
  const onMainSessionOverrideForChange = useMemo(
    () => props.onMainSessionOverrideForChange ?? ((key: string | undefined) => { ownOverrideFor.current = key; }),
    [props.onMainSessionOverrideForChange]
  );
  const overrideForOtherProvider = mainSessionOverrideForOtherProvider(mainSessionOverrideFor, mainProviderKey);
  useEffect(() => {
    if (!mainProviderKey || mainSessionOverrideFor === mainProviderKey) return;
    if (mainSessionOverrideFor !== undefined) {
      onSelectedParticipantRuntimeOverridesChange((current) => {
        if (!(NEW_CHAT_MAIN_SESSION_PARTICIPANT_ID in current)) return current;
        const { [NEW_CHAT_MAIN_SESSION_PARTICIPANT_ID]: _forTheOtherProvider, ...rest } = current;
        return rest;
      });
    }
    onMainSessionOverrideForChange?.(mainProviderKey);
  }, [mainProviderKey, mainSessionOverrideFor, onMainSessionOverrideForChange, onSelectedParticipantRuntimeOverridesChange]);
  // Leaving New chat without sending keeps the chip's choices with the
  // unsent draft until a chat is made from it (the User, 2026-12-02;
  // app/new-chat-draft.ts).
  const chosenForMain = overrideForOtherProvider ? undefined : props.selectedParticipantRuntimeOverrides[NEW_CHAT_MAIN_SESSION_PARTICIPANT_ID];
  const mainSessionOverride = useMemo(() => newChatMainSessionOverride(chosenForMain, mainProvider), [chosenForMain, mainProvider]);
  const machineList = useMachineList();
  // How Settings → General → New chats starts it on this provider: the
  // controls start from it (a machine no longer set up: this computer).
  // (useMachineList keeps the same list while nothing it reads changed.)
  const newChatStart = useMemo(
    () => mainKind ? newChatDesktopStartFor(props.settings.newChatDefaults, { kind: mainKind, hostId: mainHostId }, machineList, props.settings.subagentDefaults) : undefined,
    [mainHostId, mainKind, machineList, props.settings.newChatDefaults, props.settings.subagentDefaults]
  );
  // The mode the User's own config starts its CLI in where the main session
  // runs (this computer, or the machine chosen for it): it starts there.
  const place = newChatMainSessionPlace(mainSessionOverride, newChatStart);
  // Claude Code on a vendor whose models have no Auto starts in Manual.
  const startAccess = startAccessOnProvider(mainProvider, useCliStartDefaults(mainKind
    ? { kind: mainKind, homeMachineId: place.homeMachineId, cloudRun: place.cloudRun }
    : undefined, machineList)?.access);
  const mainSessionParticipant = useMemo(
    () => mainKind ? newChatMainSessionParticipantConfig(mainKind, Boolean(props.repoPath.trim()), mainHostId, sessionsView, startAccess, newChatStart) : undefined,
    [mainHostId, mainKind, newChatStart, props.repoPath, sessionsView, startAccess]
  );
  const { onMainSessionStartAccessChange } = props;
  const startShownKey = mainProviderKey ? startAccessKey(mainProviderKey, place) : undefined;
  useEffect(() => {
    if (!sessionsView) return;
    onMainSessionStartAccessChange?.(startShownKey ? { key: startShownKey, ...(startAccess ? { access: startAccess } : {}) } : undefined);
  }, [onMainSessionStartAccessChange, sessionsView, startAccess, startShownKey]);
  const savedParticipantOptions = useMemo(
    () => sortSavedParticipantOptionsByUsage(
      addableSavedParticipantConfigs(props.settings, props.agents, new Set())
        .filter(({ config }) => !isNewChatMainSessionOption(config)),
      props.summaries
    ),
    [props.agents, props.settings, props.summaries]
  );
  const mentionParticipants = useMemo<ChatParticipant[]>(
    () => sessionsView ? NO_MENTIONS : [
      ...(mainSessionParticipant ? [mainSessionParticipant] : []),
      ...savedParticipantOptions
        .filter((option) => !participantOptionInvalidReason(option, props.selectedParticipantRuntimeOverrides[option.config.id]))
        .map(({ config }) => config)
    ],
    [mainSessionParticipant, savedParticipantOptions, props.selectedParticipantRuntimeOverrides, sessionsView]
  );
  const mainSessionDraft = useMemo(
    () => mainKind
      ? newChatMainSessionParticipantDraft(mainKind, mainSessionOverride, Boolean(props.repoPath.trim()), mainHostId, sessionsView, startAccess, newChatStart)
      : undefined,
    [mainHostId, mainKind, mainSessionOverride, newChatStart, props.repoPath, sessionsView, startAccess]
  );
  const mainSessionRemote = Boolean(mainSessionDraft?.homeMachineId || mainSessionDraft?.cloudRun);
  const prospectiveParticipantDrafts = useMemo(() => {
    // In the sessions view the chat is made with its main session alone: it
    // makes members itself, and an @handle in the first message picks none.
    const drafts = sessionsView ? [] : selectedOrMentionedChatParticipantDrafts(
      props.settings.chatParticipantConfigs,
      props.selectedParticipantIds,
      props.prompt,
      props.selectedParticipantRuntimeOverrides
    );
    // Every new chat has its main session first (docs/main-session.md).
    return mainSessionDraft ? [mainSessionDraft, ...drafts] : drafts;
  }, [
    mainSessionDraft,
    sessionsView,
    props.prompt,
    props.selectedParticipantIds,
    props.selectedParticipantRuntimeOverrides,
    props.settings.chatParticipantConfigs
  ]);
  const changeMainSession = useCallback((patch: ChatModelAccessPatch) => {
    // "" is the picker's reset to the CLI's own model or effort: none here.
    const settled = Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, value === "" ? undefined : value])) as ChatModelAccessPatch;
    onSelectedParticipantRuntimeOverridesChange((current) => ({
      ...current,
      [NEW_CHAT_MAIN_SESSION_PARTICIPANT_ID]: { ...current[NEW_CHAT_MAIN_SESSION_PARTICIPANT_ID], ...settled }
    }));
    if (mainProviderKey) onMainSessionOverrideForChange?.(mainProviderKey);
  }, [mainProviderKey, onMainSessionOverrideForChange, onSelectedParticipantRuntimeOverridesChange]);
  const { onMainSessionProviderChange } = props;
  const chooseMainProvider = useCallback((option: MainSessionProviderOption) => {
    onMainSessionProviderChange?.({ kind: option.kind, ...(option.hostId ? { hostId: option.hostId } : {}) });
  }, [onMainSessionProviderChange]);
  return {
    sessionsView,
    providerOptions,
    mainProvider,
    mainKind,
    mainProviderKey,
    chosenProviderInEffect,
    chosenProviderGone,
    assistantNote,
    mainSessionDraft,
    mainSessionRemote,
    mentionParticipants,
    prospectiveParticipantDrafts,
    changeMainSession,
    chooseMainProvider
  };
}
