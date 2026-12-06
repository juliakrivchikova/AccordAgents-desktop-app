import type React from "react";
import type {
  ArtifactSummary,
  ChatParticipant,
  ChatParticipantInput,
  ChatSavedPromptConfig,
  ChatSkillMention,
  PluginCatalogItem,
  RepoFileMention,
  RepoFileSearchResult,
  UserSkillSummary
} from "../../../shared/types";
import type { DraftPluginMention } from "./chat-composer-draft-utils";
import type { ChatSlashMenuProps } from "./chat-slash-menu";

export type ChatComposerSearchSource =
  | {
      type: "conversation";
      conversationId?: string;
      repoPath?: string;
    }
  | {
      type: "pre-chat";
      repoPath?: string;
      participants: ChatParticipantInput[];
      assistantProviderKind?: ChatParticipant["kind"];
    };

export interface ChatComposerMentionsProps {
  draft: string;
  initialPluginMentions?: DraftPluginMention[];
  initialSkillMentions?: ChatSkillMention[];
  mentionSeedKey?: number;
  searchSource: ChatComposerSearchSource;
  onDraftChange: (value: string) => void;
  onMentionInserted?: (participant: ChatParticipant) => void;
  participants: ChatParticipant[];
  savedPrompts: ChatSavedPromptConfig[];
  selectedFileMentions?: RepoFileMention[];
  selectedPluginMentions?: DraftPluginMention[];
  selectedSkillMentions?: ChatSkillMention[];
  onSelectedFileMentionsChange?: React.Dispatch<React.SetStateAction<RepoFileMention[]>>;
  onSelectedPluginMentionsChange?: React.Dispatch<React.SetStateAction<DraftPluginMention[]>>;
  onSelectedSkillMentionsChange?: React.Dispatch<React.SetStateAction<ChatSkillMention[]>>;
}

export interface ChatComposerMentions {
  fileIndex: number;
  fileOptions: RepoFileSearchResult[];
  insertArtifactMention: (artifact: ArtifactSummary) => void;
  insertCommand: (command: "compact" | "goal") => void;
  insertFileMention: (file: RepoFileSearchResult) => void;
  insertHashOptionAtIndex: (index: number) => void;
  insertMention: (participant: ChatParticipant) => void;
  insertSavedPrompt: (prompt: ChatSavedPromptConfig) => void;
  insertSkillMention: (skill: UserSkillSummary) => void;
  insertPluginMention: (plugin: PluginCatalogItem) => void;
  activateSlashNavAtIndex: (index: number) => void;
  moveSlashActive: (step: number) => void;
  mentionIndex: number;
  mentionOptions: ChatParticipant[];
  pendingCaretRef: React.MutableRefObject<{ value: string; position: number } | undefined>;
  removeFileMention: (filePath: string) => void;
  removeSkillMention: (mention: ChatSkillMention) => void;
  selectedFileMentions: RepoFileMention[];
  selectedPluginMentions: DraftPluginMention[];
  selectedSkillMentions: ChatSkillMention[];
  setFileIndex: React.Dispatch<React.SetStateAction<number>>;
  setFileQuery: React.Dispatch<React.SetStateAction<string | undefined>>;
  setMentionIndex: React.Dispatch<React.SetStateAction<number>>;
  setMentionQuery: React.Dispatch<React.SetStateAction<string | undefined>>;
  setSelectedFileMentions: React.Dispatch<React.SetStateAction<RepoFileMention[]>>;
  setSelectedPluginMentions: React.Dispatch<React.SetStateAction<DraftPluginMention[]>>;
  setSelectedSkillMentions: React.Dispatch<React.SetStateAction<ChatSkillMention[]>>;
  setSkillQuery: React.Dispatch<React.SetStateAction<string | undefined>>;
  showSkillHighlights: boolean;
  skillQuery: string | undefined;
  slashActiveIndex: number;
  /** The open "/" menu; undefined while it is closed. */
  slashMenu?: ChatSlashMenuProps;
  slashNavCount: number;
  /** A "/query" is being typed and the search has not answered yet. */
  slashSearching: boolean;
  updateDraft: (value: string) => void;
  visibleArtifactOptions: ArtifactSummary[];
  visibleFileOptions: RepoFileSearchResult[];
  visibleHashOptionCount: number;
}
