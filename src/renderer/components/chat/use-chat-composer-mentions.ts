import { useContext, useEffect, useRef, useState } from "react";

import type {
  ChatSkillMention,
  PluginCatalogItem,
  RepoFileMention,
  RepoFileSearchResult,
  UserSkillSummary,
  UserSkillTargetSummary
} from "../../../shared/types";
import { chatParticipantDisplayName } from "../conversation/conversation-display";
import { ArtifactsContext } from "../artifacts/artifacts-context";
import {
  activeFileQuery,
  activeMentionQuery,
  activeSkillQuery,
  compactCommandOption,
  goalCommandOption,
  draftHasArtifactMention,
  draftHasFileMention,
  draftHasMention,
  draftHasSkillMention,
  matchArtifactMentions,
  normalizeArtifactDraft,
  removeFileMentionToken,
  removeSkillMentionToken,
  type DraftPluginMention
} from "./chat-composer-draft-utils";
import type { ChatComposerMentions, ChatComposerMentionsProps } from "./chat-composer-mentions-types";
import { useChatComposerFileSearch, useChatComposerSlashSearch } from "./use-chat-composer-search";
import { useChatComposerInsertions } from "./use-chat-composer-insertions";
import { isSlashInvocablePlugin } from "./chat-plugin-options";
import { chatSlashItems, chatSlashTarget } from "./chat-slash-items";
import type { ChatSlashMenuProps } from "./chat-slash-menu";
import { buildSlashMenu, resolveSlashActive, slashMoreKey, slashNavKey, stepSlashActive, withSlashKind, type SlashKind } from "./slash-menu-model";

const NO_SLASH_KINDS: ReadonlySet<SlashKind> = new Set();

export type { ChatComposerSearchSource } from "./chat-composer-mentions-types";

/** Prefills whose picks were applied (their keys are unique: Date.now()). */
const appliedMentionSeeds = new Set<number>();

export function useChatComposerMentions(props: ChatComposerMentionsProps): ChatComposerMentions {
  const [mentionQuery, setMentionQuery] = useState<string | undefined>();
  const [mentionIndex, setMentionIndex] = useState(0);
  const [fileQuery, setFileQuery] = useState<string | undefined>();
  const [fileIndex, setFileIndex] = useState(0);
  const [fileOptions, setFileOptions] = useState<RepoFileSearchResult[]>([]);
  const [skillQuery, setSkillQuery] = useState<string | undefined>();
  // The highlighted slash row by key; undefined puts it on the first insertable row.
  const [slashActiveKey, setSlashActiveKey] = useState<string>();
  const [slashExpanded, setSlashExpanded] = useState(NO_SLASH_KINDS);
  const [skillOptions, setSkillOptions] = useState<UserSkillSummary[]>([]);
  const [pluginOptions, setPluginOptions] = useState<PluginCatalogItem[]>([]);
  const [skillTarget, setSkillTarget] = useState<UserSkillTargetSummary | undefined>();
  const [slashResultKey, setSlashResultKey] = useState<string>();
  const [internalSelectedSkillMentions, setInternalSelectedSkillMentions] = useState<ChatSkillMention[]>([]);
  const [internalSelectedPluginMentions, setInternalSelectedPluginMentions] = useState<DraftPluginMention[]>([]);
  const [internalSelectedFileMentions, setInternalSelectedFileMentions] = useState<RepoFileMention[]>([]);
  const selectedSkillMentions = props.selectedSkillMentions ?? internalSelectedSkillMentions;
  const selectedPluginMentions = props.selectedPluginMentions ?? internalSelectedPluginMentions;
  const selectedFileMentions = props.selectedFileMentions ?? internalSelectedFileMentions;
  const setSelectedSkillMentions = props.onSelectedSkillMentionsChange ?? setInternalSelectedSkillMentions;
  const setSelectedPluginMentions = props.onSelectedPluginMentionsChange ?? setInternalSelectedPluginMentions;
  const setSelectedFileMentions = props.onSelectedFileMentionsChange ?? setInternalSelectedFileMentions;
  const controlledSelections = Boolean(
    props.onSelectedFileMentionsChange &&
    props.onSelectedPluginMentionsChange &&
    props.onSelectedSkillMentionsChange
  );
  const fileSearchRequestRef = useRef(0);
  const skillSearchRequestRef = useRef(0);
  const pendingCaretRef = useRef<{ value: string; position: number } | undefined>();
  const fileSearchAvailable = Boolean(props.searchSource.repoPath?.trim()) && (
    props.searchSource.type === "pre-chat" || Boolean(props.searchSource.conversationId)
  );
  const skillSearchAvailable = props.searchSource.type === "pre-chat" || Boolean(props.searchSource.conversationId);
  // Artifacts come from the conversation-level provider; outside it (pre-chat)
  // the context is undefined and the "#" popover keeps its file-only behavior.
  const artifactsContext = useContext(ArtifactsContext);
  const artifactPool = artifactsContext ? Array.from(artifactsContext.byId.values()) : [];
  const hashTriggerAvailable = fileSearchAvailable || artifactPool.length > 0;
  const searchResetKey = props.searchSource.type === "conversation"
    ? `conversation:${props.searchSource.conversationId ?? ""}`
    : `pre-chat:${props.searchSource.repoPath ?? ""}`;
  const mentionOptions = mentionQuery === undefined
    ? []
    : props.participants.filter((participant) => {
      const query = mentionQuery.toLowerCase();
      return participant.handle.toLowerCase().includes(query) ||
        chatParticipantDisplayName(participant).toLowerCase().includes(query);
    });
  const visibleFileOptions = fileQuery === undefined ? [] : fileOptions;
  const visibleArtifactOptions = fileQuery === undefined ? [] : matchArtifactMentions(artifactPool, fileQuery);
  const visibleHashOptionCount = visibleArtifactOptions.length + visibleFileOptions.length;
  // What the search depends on: the draft without the "/query" being typed.
  // Main reads only the @mentions in it (the target), so typing the query
  // filters locally and only a new target searches again.
  const slashSearchContent = skillQuery === undefined ? undefined : props.draft.replace(/\/[A-Za-z0-9_-]*$/, "");
  // By value: New chat rebuilds its search source on every keystroke.
  const slashSearchSource = JSON.stringify(props.searchSource);
  const slashSearchKey = slashSearchContent === undefined ? undefined : `${slashSearchSource}\n${slashSearchContent}`;
  // Results answer the search they were made for: after the member before the
  // "/query" changes, the last member's rows are gone until the new answer.
  const slashFresh = slashSearchKey !== undefined && slashResultKey === slashSearchKey;
  const slashTarget = slashFresh ? skillTarget : undefined;
  const visiblePluginOptions = slashFresh ? pluginOptions.filter((plugin) => isSlashInvocablePlugin(plugin, slashTarget)) : [];
  const commandOptions = [
    goalCommandOption(slashTarget),
    props.searchSource.type === "conversation" ? compactCommandOption(slashTarget) : undefined
  ].filter((option): option is NonNullable<typeof option> => Boolean(option));
  const slashItems = skillQuery === undefined
    ? []
    : chatSlashItems({ commands: commandOptions, prompts: props.savedPrompts, skills: slashFresh ? skillOptions : [], plugins: visiblePluginOptions });
  const slashModel = buildSlashMenu(slashItems, skillQuery ?? "", slashExpanded);
  const slashActiveIndex = resolveSlashActive(slashModel.nav, slashActiveKey);
  // Saved prompts show at once (Enter on "/st" keeps inserting one); "No
  // matches" and the target wait for the search to answer.
  const slashMenu: ChatSlashMenuProps | undefined = skillQuery !== undefined && (slashModel.nav.length > 0 || slashTarget !== undefined)
    ? {
        menu: slashModel,
        activeIndex: slashActiveIndex,
        items: slashItems,
        query: skillQuery,
        searching: slashTarget === undefined,
        target: chatSlashTarget(slashTarget, props.participants),
        onActivate: activateSlashNavAtIndex,
        onHover: (index) => setSlashActiveAt(slashModel, index)
      }
    : undefined;
  const showSkillHighlights = draftHasMention(props.draft) ||
    draftHasArtifactMention(props.draft) ||
    selectedSkillMentions.some((mention) => draftHasSkillMention(props.draft, mention.frontmatterName)) ||
    selectedPluginMentions.some((mention) => draftHasSkillMention(props.draft, mention.name));

  useEffect(() => {
    setFileQuery(undefined);
    setFileOptions([]);
    setSkillQuery(undefined);
    setSkillOptions([]);
    setPluginOptions([]);
    setSkillTarget(undefined);
    if (!controlledSelections) {
      setSelectedSkillMentions([]);
      setSelectedPluginMentions([]);
      setSelectedFileMentions([]);
    }
  }, [searchResetKey]);

  useEffect(() => {
    setSelectedFileMentions((current) => current.filter((mention) => draftHasFileMention(props.draft, mention.path)));
  }, [props.draft]);

  useEffect(() => {
    setSelectedSkillMentions((current) => current.filter((mention) => draftHasSkillMention(props.draft, mention.frontmatterName)));
    setSelectedPluginMentions((current) => current.filter((mention) => draftHasSkillMention(props.draft, mention.name)));
  }, [props.draft]);

  useEffect(() => {
    // Seeded once: a New chat screen drawn again keeps the picks made since.
    if (props.mentionSeedKey === undefined || appliedMentionSeeds.has(props.mentionSeedKey)) {
      return;
    }
    appliedMentionSeeds.add(props.mentionSeedKey);
    setSelectedSkillMentions((props.initialSkillMentions ?? []).filter((mention) => draftHasSkillMention(props.draft, mention.frontmatterName)));
    setSelectedPluginMentions((props.initialPluginMentions ?? []).filter((mention) => draftHasSkillMention(props.draft, mention.name)));
  }, [props.mentionSeedKey]);

  useChatComposerFileSearch({
    fileQuery,
    fileSearchAvailable,
    searchSource: props.searchSource,
    fileSearchRequestRef,
    setFileOptions,
    setFileIndex
  });

  useChatComposerSlashSearch({
    slashSearchContent,
    slashSearchKey,
    skillSearchAvailable,
    searchSource: props.searchSource,
    skillSearchRequestRef,
    setSkillOptions,
    setPluginOptions,
    setSkillTarget,
    setSlashResultKey
  });

  function updateDraft(value: string): void {
    const normalized = normalizeArtifactDraft(value, selectedPluginMentions);
    props.onDraftChange(normalized);
    const nextFileQuery = hashTriggerAvailable ? activeFileQuery(normalized) : undefined;
    const nextMentionQuery = nextFileQuery === undefined ? activeMentionQuery(normalized) : undefined;
    const nextSkillQuery = nextFileQuery === undefined && nextMentionQuery === undefined && skillSearchAvailable ? activeSkillQuery(normalized) : undefined;
    setFileQuery(nextFileQuery);
    setMentionQuery(nextMentionQuery);
    setSkillQuery(nextSkillQuery);
    setMentionIndex(0);
    setFileIndex(0);
    setSlashActiveKey(undefined);
    setSlashExpanded(NO_SLASH_KINDS);
  }

  const {
    insertArtifactMention,
    insertCommand,
    insertFileMention,
    insertHashOptionAtIndex,
    insertMention,
    insertPluginMention,
    insertSavedPrompt,
    insertSkillMention
  } = useChatComposerInsertions({
    draft: props.draft,
    participants: props.participants,
    onDraftChange: props.onDraftChange,
    onMentionInserted: props.onMentionInserted,
    selectedPluginMentions,
    pendingCaretRef,
    visibleArtifactOptions,
    visibleFileOptions,
    setMentionQuery,
    setMentionIndex,
    setFileQuery,
    setFileOptions,
    setFileIndex,
    setSkillQuery,
    setSkillOptions,
    setPluginOptions,
    setSkillTarget,
    setSlashActiveKey,
    setSelectedFileMentions,
    setSelectedSkillMentions,
    setSelectedPluginMentions
  });

  function activateSlashNavAtIndex(index: number): void {
    const entry = slashModel.nav[index];
    if (entry?.type === "more" || entry?.type === "less") {
      const expanded = withSlashKind(slashExpanded, entry.kind, entry.type === "more");
      setSlashExpanded(expanded);
      // Show all leaves the highlight on the first row it showed; Show fewer
      // puts it back on the group's Show all row.
      if (entry.type === "more") {
        setSlashActiveAt(buildSlashMenu(slashItems, skillQuery ?? "", expanded), index);
      } else {
        setSlashActiveKey(slashMoreKey(entry.kind));
      }
      return;
    }
    const selection = entry?.item.value;
    if (selection?.kind === "command") {
      insertCommand(selection.item.id);
    } else if (selection?.kind === "prompt") {
      insertSavedPrompt(selection.item);
    } else if (selection?.kind === "skill") {
      insertSkillMention(selection.item);
    } else if (selection?.kind === "plugin") {
      insertPluginMention(selection.item);
    }
  }

  function moveSlashActive(step: number): void {
    setSlashActiveAt(slashModel, stepSlashActive(slashModel.nav.length, slashActiveIndex, step));
  }

  function setSlashActiveAt(menu: typeof slashModel, index: number): void {
    const entry = menu.nav[index];
    setSlashActiveKey(entry ? slashNavKey(entry) : undefined);
  }

  function removeFileMention(filePath: string): void {
    props.onDraftChange(removeFileMentionToken(props.draft, filePath));
    setSelectedFileMentions((current) => current.filter((mention) => mention.path !== filePath));
  }

  function removeSkillMention(mention: ChatSkillMention): void {
    props.onDraftChange(removeSkillMentionToken(props.draft, mention.frontmatterName));
    setSelectedSkillMentions((current) => current.filter((item) => item.skillId !== mention.skillId));
  }

  return {
    fileIndex,
    fileOptions,
    insertArtifactMention,
    insertCommand,
    insertFileMention,
    insertHashOptionAtIndex,
    insertMention,
    insertSavedPrompt,
    insertSkillMention,
    insertPluginMention,
    activateSlashNavAtIndex,
    moveSlashActive,
    mentionIndex,
    mentionOptions,
    pendingCaretRef,
    removeFileMention,
    removeSkillMention,
    selectedFileMentions,
    selectedPluginMentions,
    selectedSkillMentions,
    setFileIndex,
    setFileQuery,
    setMentionIndex,
    setMentionQuery,
    setSelectedFileMentions,
    setSelectedPluginMentions,
    setSelectedSkillMentions,
    setSkillQuery,
    showSkillHighlights,
    skillQuery,
    slashActiveIndex,
    slashMenu,
    slashNavCount: slashModel.nav.length,
    slashSearching: skillQuery !== undefined && slashTarget === undefined,
    updateDraft,
    visibleArtifactOptions,
    visibleFileOptions,
    visibleHashOptionCount
  };
}
