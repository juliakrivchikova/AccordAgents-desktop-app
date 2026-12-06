import type { Dispatch, ReactNode, SetStateAction } from "react";

import type {
  AgentHealth,
  AppSettings,
  ChatFileInput,
  ChatImageInput,
  ChatParticipant,
  ConversationSummary,
  ChatSkillMention,
  GitRepoInfo,
  RepoFileMention
} from "../../../shared/types";
import type { ChatParticipantRuntimeOverride } from "./chat-participant-drafts";
import type { DraftPluginMention } from "./chat-composer-draft-utils";
import type { useChatComposerImages } from "./use-chat-composer-images";
import type { NewChatStartAccess } from "./use-cli-start-defaults";
import type { NewChatAccordStart } from "./new-chat-accord";
import type { MainSessionProviderChoice } from "../../../shared/mainSessionProviders";

export interface NewChatScreenProps {
  prompt: string;
  initialPluginMentions?: DraftPluginMention[];
  initialSkillMentions?: ChatSkillMention[];
  pendingImages: ReturnType<typeof useChatComposerImages>["pendingImages"];
  selectedFileMentions: RepoFileMention[];
  selectedPluginMentions: DraftPluginMention[];
  selectedSkillMentions: ChatSkillMention[];
  prefillPrompt?: string;
  prefillRequestKey?: number;
  repoPath: string;
  repoInfo?: GitRepoInfo;
  selectedParticipantIds: Set<string>;
  selectedParticipantRuntimeOverrides: Record<string, ChatParticipantRuntimeOverride>;
  /** The provider the sessions view's model chip chose for this chat's main
   *  session; none: the one Settings → General names. */
  mainSessionProvider?: MainSessionProviderChoice;
  onMainSessionProviderChange?: (choice: MainSessionProviderChoice | undefined) => void;
  /** The provider (mainSessionProviderKey) the main session's settings on
   *  this screen were made for; settings made for another one are dropped. */
  mainSessionOverrideFor?: string;
  onMainSessionOverrideForChange?: (key: string | undefined) => void;
  /** Told the mode the main session is shown starting in (her CLI config's
   *  where it runs): the chat is made in what was shown. */
  onMainSessionStartAccessChange?: (shown: NewChatStartAccess | undefined) => void;
  settings: AppSettings;
  summaries: ConversationSummary[];
  agents: AgentHealth[];
  busy: boolean;
  renderParticipantAvatar: (participant: ChatParticipant) => ReactNode;
  participantRoleLabel: (participant: Pick<ChatParticipant, "roleConfigId">) => string;
  onPromptChange: (value: string) => void;
  onPendingImagesChange: ReturnType<typeof useChatComposerImages>["setPendingImages"];
  onSelectedFileMentionsChange: Dispatch<SetStateAction<RepoFileMention[]>>;
  onSelectedPluginMentionsChange: Dispatch<SetStateAction<DraftPluginMention[]>>;
  onSelectedSkillMentionsChange: Dispatch<SetStateAction<ChatSkillMention[]>>;
  onRepoPathChange: (value: string) => void;
  onRepoBlur: (path?: string) => void;
  onSelectRepo: () => void;
  onSelectedParticipantIdsChange: Dispatch<SetStateAction<Set<string>>>;
  onSelectedParticipantRuntimeOverridesChange: Dispatch<SetStateAction<Record<string, ChatParticipantRuntimeOverride>>>;
  /** What a branch switch returns: the folder as it is now. */
  onRepoInfoChange?: (info: GitRepoInfo) => void;
  /** A branch the User switched here: the folder stays with the draft. */
  onBranchSwitch?: () => void;
  /** Stops a chat being made (its CLI check or its creation). */
  onStopStart?: () => void;
  /** Opens one of the folder's recent chats listed under the heading. */
  onOpenChat?: (conversationId: string) => void;
  onOpenProviderSettings: () => void;
  onRefreshAgents: () => Promise<AgentHealth[]>;
  onStart: (repoFileMentions?: RepoFileMention[], imageAttachments?: ChatImageInput[], skillMentions?: ChatSkillMention[], fileAttachments?: ChatFileInput[], content?: string) => boolean | void | Promise<boolean | void>;
  onStartAccord?: (accord: NewChatAccordStart) => Promise<boolean>;
}
