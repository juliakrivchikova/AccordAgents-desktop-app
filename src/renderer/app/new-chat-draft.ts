import type { MachineListResult } from "../../shared/machineLink";
import { NEW_CHAT_MAIN_SESSION_PARTICIPANT_ID } from "../components/chat/chat-main-session-draft";
import type { ChatParticipantRuntimeOverride } from "../components/chat/chat-participant-drafts";
import type { AppState } from "./app-state";
import { draftKey, NEW_CHAT_DRAFT_KEY, storedDraft } from "./composer-draft-store";

/**
 * The unsent New chat keeps what the User chose on it, not only its text:
 * the main session's provider, model, effort, mode and where it runs, and
 * its folder (so the branch shown is that folder's), when she opens another
 * chat or Settings and comes back, and when she quits the app, until a chat
 * is made from it (the User, 2026-12-02).
 */

/** The folder the User chose for the unsent New chat: its folder menu,
 *  Browse or a branch switch there. "" is without a folder. */
export interface NewChatFolder {
  repoPath: string;
}

export const NEW_CHAT_FOLDER_KEY = draftKey("folder", NEW_CHAT_DRAFT_KEY);

/** The chosen folder as kept now (it may load after the first render). */
export function keptNewChatFolder(): NewChatFolder | undefined {
  return storedDraft<NewChatFolder | undefined>(NEW_CHAT_FOLDER_KEY, undefined);
}

type NewChatDraftState = Pick<
  AppState,
  | "newChatFolder"
  | "repoPath"
  | "question"
  | "newChatPendingImages"
  | "newChatSkillMentions"
  | "newChatPluginMentions"
  | "newChatRepoFileMentions"
  | "newChatMainSessionProvider"
  | "selectedChatParticipantRuntimeOverrides"
>;

/** The folder New chat comes back in: the one chosen there, else the one it
 *  showed while it holds anything unsent. None: nothing to keep, New chat
 *  opens where it opens without a draft. */
export function newChatDraftFolder(state: NewChatDraftState): string | undefined {
  if (state.newChatFolder) return state.newChatFolder.repoPath;
  const unsent = state.question.trim().length > 0 ||
    state.newChatPendingImages.length > 0 ||
    state.newChatSkillMentions.length > 0 ||
    state.newChatPluginMentions.length > 0 ||
    state.newChatRepoFileMentions.length > 0 ||
    Boolean(state.newChatMainSessionProvider) ||
    NEW_CHAT_MAIN_SESSION_PARTICIPANT_ID in state.selectedChatParticipantRuntimeOverrides;
  return unsent ? state.repoPath : undefined;
}

/** A chat was made from New chat: what was chosen there was for it only. */
export function clearNewChatChoices(state: Pick<
  AppState,
  "setSelectedChatParticipantRuntimeOverrides" | "setNewChatMainSessionProvider" | "setNewChatMainSessionOverrideFor" | "setNewChatFolder"
>): void {
  state.setSelectedChatParticipantRuntimeOverrides({});
  state.setNewChatMainSessionProvider?.(undefined);
  state.setNewChatMainSessionOverrideFor?.(undefined);
  state.setNewChatFolder?.(undefined);
}

/** A machine chosen on New chat that is no longer set up (removed in
 *  Settings meanwhile, or while the app was closed): the send is refused
 *  and says so, as for a provider that stopped being ready; it never runs
 *  somewhere else silently. A machine on an AWS instance is kept as Cloud
 *  run on that instance. Machines that cannot be read: not refused. */
export function newChatMachineGoneRefusal(
  override: ChatParticipantRuntimeOverride | undefined,
  machines: Pick<MachineListResult, "machines"> | undefined
): string | undefined {
  if (!override || !machines) return undefined;
  const { homeMachineId, cloudRun } = override;
  const instanceId = cloudRun?.instanceId;
  const gone = homeMachineId
    ? !machines.machines.some((machine) => machine.id === homeMachineId)
    : Boolean(instanceId) && !machines.machines.some((machine) => machine.awsInstanceId === instanceId);
  return gone ? "The machine chosen for this chat is no longer set up. Choose where it runs." : undefined;
}
