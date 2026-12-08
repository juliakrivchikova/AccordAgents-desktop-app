import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type {
  ArtifactSummary,
  ChatParticipant,
  ChatSavedPromptConfig,
  ChatSkillMention,
  PluginCatalogItem,
  RepoFileMention,
  RepoFileSearchResult,
  UserSkillSummary,
  UserSkillTargetSummary
} from "../../../shared/types";
import { chatParticipantMentionHandle } from "../conversation/conversation-display";
import {
  normalizeArtifactDraft,
  replaceActiveArtifactMention,
  replaceActiveFileMention,
  replaceActiveMention,
  replaceActivePluginMention,
  replaceActiveSkillMention,
  replaceActiveSlashToken,
  type DraftPluginMention
} from "./chat-composer-draft-utils";

/** What each pick in the composer's menus does to the draft, its picks and the menus' own state. */
export function useChatComposerInsertions(args: {
  draft: string;
  participants: ChatParticipant[];
  onDraftChange: (value: string) => void;
  onMentionInserted?: (participant: ChatParticipant) => void;
  selectedPluginMentions: DraftPluginMention[];
  pendingCaretRef: MutableRefObject<{ value: string; position: number } | undefined>;
  visibleArtifactOptions: ArtifactSummary[];
  visibleFileOptions: RepoFileSearchResult[];
  setMentionQuery: Dispatch<SetStateAction<string | undefined>>;
  setMentionIndex: Dispatch<SetStateAction<number>>;
  setFileQuery: Dispatch<SetStateAction<string | undefined>>;
  setFileOptions: Dispatch<SetStateAction<RepoFileSearchResult[]>>;
  setFileIndex: Dispatch<SetStateAction<number>>;
  setSkillQuery: Dispatch<SetStateAction<string | undefined>>;
  setSkillOptions: Dispatch<SetStateAction<UserSkillSummary[]>>;
  setPluginOptions: Dispatch<SetStateAction<PluginCatalogItem[]>>;
  setSkillTarget: Dispatch<SetStateAction<UserSkillTargetSummary | undefined>>;
  setSlashActiveKey: Dispatch<SetStateAction<string | undefined>>;
  setSelectedFileMentions: Dispatch<SetStateAction<RepoFileMention[]>>;
  setSelectedSkillMentions: Dispatch<SetStateAction<ChatSkillMention[]>>;
  setSelectedPluginMentions: Dispatch<SetStateAction<DraftPluginMention[]>>;
}) {
  const {
    selectedPluginMentions, pendingCaretRef, visibleArtifactOptions, visibleFileOptions,
    setMentionQuery, setMentionIndex, setFileQuery, setFileOptions, setFileIndex, setSkillQuery, setSkillOptions,
    setPluginOptions, setSkillTarget, setSlashActiveKey, setSelectedFileMentions, setSelectedSkillMentions,
    setSelectedPluginMentions
  } = args;
  const props = args;
  function updateDraftWithCaret(value: string, position = value.length): void {
    const normalized = normalizeArtifactDraft(value, selectedPluginMentions);
    pendingCaretRef.current = { value: normalized, position: Math.min(position, normalized.length) };
    props.onDraftChange(normalized);
  }

  function insertMention(participant: ChatParticipant): void {
    updateDraftWithCaret(replaceActiveMention(props.draft, chatParticipantMentionHandle(participant, props.participants)));
    props.onMentionInserted?.(participant);
    setMentionQuery(undefined);
    setMentionIndex(0);
  }

  function insertFileMention(file: RepoFileSearchResult): void {
    updateDraftWithCaret(replaceActiveFileMention(props.draft, file.path));
    setSelectedFileMentions((current) => current.some((mention) => mention.path === file.path) ? current : [...current, { path: file.path }]);
    setFileQuery(undefined);
    setFileOptions([]);
    setFileIndex(0);
  }

  function insertArtifactMention(artifact: ArtifactSummary): void {
    updateDraftWithCaret(replaceActiveArtifactMention(props.draft, artifact));
    setFileQuery(undefined);
    setFileOptions([]);
    setFileIndex(0);
  }

  function insertHashOptionAtIndex(index: number): void {
    const artifact = visibleArtifactOptions[index];
    if (artifact) {
      insertArtifactMention(artifact);
      return;
    }
    const file = visibleFileOptions[index - visibleArtifactOptions.length] ?? visibleFileOptions[0];
    if (file) {
      insertFileMention(file);
    }
  }

  function insertSkillMention(skill: UserSkillSummary): void {
    if (skill.capabilityState !== "invocable" || skill.ambiguous) {
      return;
    }
    updateDraftWithCaret(replaceActiveSkillMention(props.draft, skill.frontmatterName));
    setSelectedSkillMentions((current) => {
      if (current.some((mention) => mention.skillId === skill.skillId)) {
        return current;
      }
      const { providerKinds: _providerKinds, scopeKinds: _scopeKinds, statusMessage: _statusMessage, ambiguous: _ambiguous, ...mention } = skill;
      return [...current, mention];
    });
    setSkillQuery(undefined);
    setSkillOptions([]);
    setPluginOptions([]);
    setSkillTarget(undefined);
    setSlashActiveKey(undefined);
  }

  function insertSavedPrompt(prompt: ChatSavedPromptConfig): void {
    updateDraftWithCaret(replaceActiveSlashToken(props.draft, prompt.body));
    setSkillQuery(undefined);
    setSkillOptions([]);
    setPluginOptions([]);
    setSkillTarget(undefined);
    setSlashActiveKey(undefined);
  }

  function insertCommand(command: "compact" | "goal"): void {
    updateDraftWithCaret(replaceActiveSkillMention(props.draft, command));
    setSkillQuery(undefined);
    setSkillOptions([]);
    setPluginOptions([]);
    setSkillTarget(undefined);
    setSlashActiveKey(undefined);
  }

  function insertPluginMention(plugin: PluginCatalogItem): void {
    const invocation = plugin.invocation;
    if (invocation.kind === "skill-mention") {
      insertSkillMention(invocation.skill);
      return;
    }
    // The slash picker selects an installed tool. Its manifest defaultPrompt is
    // reserved for the Settings "Try in chat" shortcut and must not overwrite
    // what the user intends to write in the composer.
    updateDraftWithCaret(replaceActivePluginMention(props.draft, plugin.name));
    setSelectedPluginMentions((current) => {
      if (current.some((mention) => mention.name === plugin.name)) {
        return current;
      }
      return [...current, { name: plugin.name, displayName: plugin.displayName, iconUrl: plugin.iconUrl }];
    });
    setSkillQuery(undefined);
    setSkillOptions([]);
    setPluginOptions([]);
    setSkillTarget(undefined);
    setSlashActiveKey(undefined);
  }
  return {
    insertArtifactMention,
    insertCommand,
    insertFileMention,
    insertHashOptionAtIndex,
    insertMention,
    insertPluginMention,
    insertSavedPrompt,
    insertSkillMention
  };
}
