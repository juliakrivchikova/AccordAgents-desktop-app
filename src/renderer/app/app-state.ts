import { useCallback, useRef, useState } from "react";
import type { NewChatStartAccess } from "../components/chat/use-cli-start-defaults";
import type {
  AgentHealth,
  AppSettings,
  ChatMessage,
  ChatSkillMention,
  Conversation,
  ConversationKind,
  ConversationMessagePageInfo,
  ConversationSummary,
  GitRepoInfo,
  RepoFileMention,
  PlanDecisionReply,
  ReviewProgress
} from "../../shared/types";
import type { SettingsSection } from "../components/settings/settings-view";
import type { ChatMessageFocusRequest } from "../components/chat/chat-conversation-view";
import type { ChatParticipantDraft, ChatParticipantRuntimeOverride } from "../components/chat/chat-participant-drafts";
import type { MainSessionProviderChoice } from "../../shared/mainSessionProviders";
import type { DraftPluginMention } from "../components/chat/chat-composer-draft-utils";
import { storedDraftImages, type PendingChatImage } from "../components/chat/use-chat-composer-images";
import { DEFAULT_SETTINGS } from "./constants";
import { NEW_CHAT_FOLDER_KEY, type NewChatFolder } from "./new-chat-draft";
import { usePerChatDraftAccessor } from "./chat-message-drafts";
import {
  draftKey, forgetChatDrafts, isEmptyDraftList, isEmptyDraftText, NEW_CHAT_DRAFT_KEY, setStoredDraft, useStoredDraft
} from "./composer-draft-store";
import { getProgressLog, replaceProgressStore } from "./progress-store";
import {
  persistChatSidebarWidth,
  persistSettingsSidebarWidth,
  readDismissedWarningsFromStorage,
  readInitialAppSidebarWidths,
  readInitialSidebarCollapsed,
  readLastViewedAtFromStorage
} from "./storage";
import type { DismissedWarningMap } from "./storage";

export type RailView = "chats" | "settings";
export type StateSetter<T> = React.Dispatch<React.SetStateAction<T>>;

export interface AppState {
  settings: AppSettings;
  setSettings: StateSetter<AppSettings>;
  agents: AgentHealth[];
  setAgents: StateSetter<AgentHealth[]>;
  summaries: ConversationSummary[];
  setSummaries: StateSetter<ConversationSummary[]>;
  conversation: Conversation | undefined;
  setConversation: StateSetter<Conversation | undefined>;
  messagePage: ConversationMessagePageInfo | undefined;
  setMessagePage: StateSetter<ConversationMessagePageInfo | undefined>;
  olderMessagesLoading: boolean;
  setOlderMessagesLoading: StateSetter<boolean>;
  railView: RailView;
  setRailView: StateSetter<RailView>;
  activeSettingsSection: SettingsSection;
  setActiveSettingsSection: StateSetter<SettingsSection>;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: StateSetter<boolean>;
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
  selectedThreadId: string | undefined;
  setSelectedThreadId: StateSetter<string | undefined>;
  focusedThreadId: string | undefined;
  setFocusedThreadId: StateSetter<string | undefined>;
  kind: ConversationKind;
  setKind: StateSetter<ConversationKind>;
  question: string;
  setQuestion: StateSetter<string>;
  newChatPendingImages: PendingChatImage[];
  setNewChatPendingImages: StateSetter<PendingChatImage[]>;
  newChatRepoFileMentions: RepoFileMention[];
  setNewChatRepoFileMentions: StateSetter<RepoFileMention[]>;
  newChatSkillMentions: ChatSkillMention[];
  setNewChatSkillMentions: StateSetter<ChatSkillMention[]>;
  newChatPluginMentions: DraftPluginMention[];
  setNewChatPluginMentions: StateSetter<DraftPluginMention[]>;
  /** The folder chosen for the unsent New chat (new-chat-draft.ts). */
  newChatFolder: NewChatFolder | undefined;
  setNewChatFolder: StateSetter<NewChatFolder | undefined>;
  repoPath: string;
  setRepoPath: StateSetter<string>;
  repoInfo: GitRepoInfo | undefined;
  setRepoInfo: StateSetter<GitRepoInfo | undefined>;
  warnings: string[];
  setWarnings: StateSetter<string[]>;
  dismissedWarningKeysByScope: DismissedWarningMap;
  setDismissedWarningKeysByScope: StateSetter<DismissedWarningMap>;
  initializing: boolean;
  setInitializing: StateSetter<boolean>;
  historyLoading: boolean;
  setHistoryLoading: StateSetter<boolean>;
  openingConversationId: string | undefined;
  setOpeningConversationId: StateSetter<string | undefined>;
  busy: boolean;
  setBusy: StateSetter<boolean>;
  currentRunId: string | undefined;
  setCurrentRunId: StateSetter<string | undefined>;
  progressLog: ReviewProgress[];
  setProgressLog: StateSetter<ReviewProgress[]>;
  decisionAnswers: Record<string, string>;
  setDecisionAnswers: StateSetter<Record<string, string>>;
  resolvedDecisionThreads: Record<string, boolean>;
  setResolvedDecisionThreads: StateSetter<Record<string, boolean>>;
  clarificationDrafts: Record<string, string>;
  setClarificationDrafts: StateSetter<Record<string, string>>;
  pendingClarifications: Record<string, PlanDecisionReply>;
  setPendingClarifications: StateSetter<Record<string, PlanDecisionReply>>;
  planItemReviewDrafts: Record<string, string>;
  setPlanItemReviewDrafts: StateSetter<Record<string, string>>;
  planCorrectionDraft: string;
  setPlanCorrectionDraft: StateSetter<string>;
  selectedChatParticipantConfigIds: Set<string>;
  setSelectedChatParticipantConfigIds: StateSetter<Set<string>>;
  selectedChatParticipantRuntimeOverrides: Record<string, ChatParticipantRuntimeOverride>;
  setSelectedChatParticipantRuntimeOverrides: StateSetter<Record<string, ChatParticipantRuntimeOverride>>;
  /** The provider the New chat model chip chose for the next chat's main
   *  session (sessions view); none: Settings → General's. */
  newChatMainSessionProvider: MainSessionProviderChoice | undefined;
  setNewChatMainSessionProvider: StateSetter<MainSessionProviderChoice | undefined>;
  /** The provider (mainSessionProviderKey) the main session's settings on
   *  the New chat screen were made for. */
  newChatMainSessionOverrideFor: string | undefined;
  setNewChatMainSessionOverrideFor: StateSetter<string | undefined>;
  /** The mode the New chat screen showed the main session starting in (her
   *  CLI config's where it runs, none: the CLI's built-in), and for which
   *  provider and place: the chat is made in what was shown. */
  newChatMainSessionStartAccess: NewChatStartAccess | undefined;
  setNewChatMainSessionStartAccess: StateSetter<NewChatStartAccess | undefined>;
  /** Unsent composer text of the open chat; each chat keeps its own. */
  chatMessageDraft: string;
  /** Changes the open chat's unsent text; does nothing when no chat is open. */
  setChatMessageDraft: StateSetter<string>;
  /** Changes one chat's unsent text, whichever chat is open by then. */
  setChatMessageDraftForConversation: (conversationId: string, value: React.SetStateAction<string>) => void;
  /**
   * Skills, plugins and files picked in the open chat's composer. They belong
   * to the unsent text's tokens, so each chat keeps its own as well.
   */
  chatComposerSkillMentions: ChatSkillMention[];
  setChatComposerSkillMentions: StateSetter<ChatSkillMention[]>;
  chatComposerPluginMentions: DraftPluginMention[];
  setChatComposerPluginMentions: StateSetter<DraftPluginMention[]>;
  chatComposerFileMentions: RepoFileMention[];
  setChatComposerFileMentions: StateSetter<RepoFileMention[]>;
  /** Forgets a chat's unsent text and picks, for a chat that no longer exists. */
  clearChatMessageDraft: (conversationId: string) => void;
  chatAddParticipantDraft: ChatParticipantDraft | undefined;
  setChatAddParticipantDraft: StateSetter<ChatParticipantDraft | undefined>;
  chatMessageFocusRequest: ChatMessageFocusRequest | undefined;
  setChatMessageFocusRequest: StateSetter<ChatMessageFocusRequest | undefined>;
  error: string | undefined;
  setError: StateSetter<string | undefined>;
  unreadConversationIds: Set<string>;
  setUnreadConversationIds: StateSetter<Set<string>>;
  progressLogRef: React.MutableRefObject<ReviewProgress[]>;
  openConversationRequestRef: React.MutableRefObject<number>;
  // The chat the latest open request is for (undefined: a request that took
  // the chat off screen), set with each new openConversationRequestRef. The
  // count alone does not say she opened another chat: a click on the chat
  // already open counts too.
  openConversationTargetRef: React.MutableRefObject<string | undefined>;
  chatMessageFocusNonceRef: React.MutableRefObject<number>;
  summaryRefreshRequestRef: React.MutableRefObject<number>;
  agentRefreshRequestRef: React.MutableRefObject<number>;
  activityRevisionByConversationRef: React.MutableRefObject<Record<string, number>>;
  lastViewedAtRef: React.MutableRefObject<Record<string, string>>;
  startingChatRef: React.MutableRefObject<boolean>;
  chatCreationRef: React.MutableRefObject<AbortController | undefined>;
  optimisticMessagesRef: React.MutableRefObject<Map<string, ChatMessage[]>>;
  railViewRef: React.MutableRefObject<RailView>;
}

const NO_DRAFT_TEXT = "";
const NO_SKILL_MENTIONS: ChatSkillMention[] = [];
const NO_PLUGIN_MENTIONS: DraftPluginMention[] = [];
const NO_FILE_MENTIONS: RepoFileMention[] = [];

const NO_IMAGES: PendingChatImage[] = [];
const NO_OVERRIDES: Record<string, ChatParticipantRuntimeOverride> = {};

function isUnset(value: unknown): boolean {
  return value === undefined;
}

function isEmptyRecord(value: Record<string, unknown>): boolean {
  return Object.keys(value).length === 0;
}

function newChatFilesKey(repoPath: string): string {
  return draftKey("files", `${NEW_CHAT_DRAFT_KEY}:${repoPath}`);
}

export function useAppState(): AppState {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [agents, setAgents] = useState<AgentHealth[]>([]);
  const [summaries, setSummaries] = useState<ConversationSummary[]>([]);
  const [conversation, setConversation] = useState<Conversation | undefined>();
  const [messagePage, setMessagePage] = useState<ConversationMessagePageInfo | undefined>();
  const [olderMessagesLoading, setOlderMessagesLoading] = useState(false);
  const [railView, setRailView] = useState<RailView>("chats");
  const [activeSettingsSection, setActiveSettingsSection] = useState<SettingsSection>("general");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readInitialSidebarCollapsed);
  const [initialSidebarWidths] = useState(readInitialAppSidebarWidths);
  const [chatSidebarWidth, setChatSidebarWidth] = useState(initialSidebarWidths.chats);
  const [settingsSidebarWidth, setSettingsSidebarWidth] = useState(initialSidebarWidths.settings);
  const [selectedThreadId, setSelectedThreadId] = useState<string | undefined>();
  const [focusedThreadId, setFocusedThreadId] = useState<string | undefined>();
  const [kind, setKind] = useState<ConversationKind>("chat");
  // The New chat screen's unsent draft, kept as a chat's is (composer-draft-store.ts).
  const [question, setQuestion] = useStoredDraft<string>(draftKey("text", NEW_CHAT_DRAFT_KEY), NO_DRAFT_TEXT, isEmptyDraftText);
  const [newChatPendingImages, setNewChatPendingImages] = useStoredDraft(
    draftKey("images", NEW_CHAT_DRAFT_KEY), NO_IMAGES, isEmptyDraftList, storedDraftImages
  );
  const [newChatSkillMentions, setNewChatSkillMentions] = useStoredDraft(draftKey("skills", NEW_CHAT_DRAFT_KEY), NO_SKILL_MENTIONS, isEmptyDraftList);
  const [newChatPluginMentions, setNewChatPluginMentions] = useStoredDraft(draftKey("plugins", NEW_CHAT_DRAFT_KEY), NO_PLUGIN_MENTIONS, isEmptyDraftList);
  // What was chosen on New chat stays with its draft too (new-chat-draft.ts);
  // after a restart it opens in the folder that draft was in.
  const [newChatFolder, setNewChatFolder] = useStoredDraft<NewChatFolder | undefined>(NEW_CHAT_FOLDER_KEY, undefined, isUnset);
  const [repoPath, setRepoPathState] = useState(() => newChatFolder?.repoPath ?? "");
  // Files picked on New chat are paths in its project: kept per project, by
  // the project as it is when they are picked (set in the same tick too).
  const repoPathRef = useRef(repoPath);
  const setRepoPath = useCallback<StateSetter<string>>((value) => {
    repoPathRef.current = typeof value === "function" ? value(repoPathRef.current) : value;
    setRepoPathState(repoPathRef.current);
  }, []);
  const [newChatRepoFileMentions] = useStoredDraft(newChatFilesKey(repoPath), NO_FILE_MENTIONS, isEmptyDraftList);
  const setNewChatRepoFileMentions = useCallback<StateSetter<RepoFileMention[]>>((value) => {
    setStoredDraft(newChatFilesKey(repoPathRef.current), value, NO_FILE_MENTIONS, isEmptyDraftList);
  }, []);
  const [repoInfo, setRepoInfo] = useState<GitRepoInfo | undefined>();
  const [warnings, setWarnings] = useState<string[]>([]);
  const [dismissedWarningKeysByScope, setDismissedWarningKeysByScope] = useState<DismissedWarningMap>(readDismissedWarningsFromStorage);
  const [initializing, setInitializing] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [openingConversationId, setOpeningConversationId] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [currentRunId, setCurrentRunId] = useState<string | undefined>();
  const progressLogRef = useRef<ReviewProgress[]>(getProgressLog());
  const setProgressLog = useCallback<StateSetter<ReviewProgress[]>>((next) => {
    const resolved = typeof next === "function" ? next(getProgressLog()) : next;
    replaceProgressStore(resolved);
    progressLogRef.current = getProgressLog();
  }, []);
  const [decisionAnswers, setDecisionAnswers] = useState<Record<string, string>>({});
  const [resolvedDecisionThreads, setResolvedDecisionThreads] = useState<Record<string, boolean>>({});
  const [clarificationDrafts, setClarificationDrafts] = useState<Record<string, string>>({});
  const [pendingClarifications, setPendingClarifications] = useState<Record<string, PlanDecisionReply>>({});
  const [planItemReviewDrafts, setPlanItemReviewDrafts] = useState<Record<string, string>>({});
  const [planCorrectionDraft, setPlanCorrectionDraft] = useState("");
  const [selectedChatParticipantConfigIds, setSelectedChatParticipantConfigIds] = useState<Set<string>>(new Set());
  const [selectedChatParticipantRuntimeOverrides, setSelectedChatParticipantRuntimeOverrides] = useStoredDraft(draftKey("overrides", NEW_CHAT_DRAFT_KEY), NO_OVERRIDES, isEmptyRecord);
  const [newChatMainSessionProvider, setNewChatMainSessionProvider] = useStoredDraft<MainSessionProviderChoice | undefined>(draftKey("provider", NEW_CHAT_DRAFT_KEY), undefined, isUnset);
  const [newChatMainSessionOverrideFor, setNewChatMainSessionOverrideFor] = useStoredDraft<string | undefined>(draftKey("overrideFor", NEW_CHAT_DRAFT_KEY), undefined, isUnset);
  const [newChatMainSessionStartAccess, setNewChatMainSessionStartAccess] = useState<NewChatStartAccess | undefined>();
  const openConversationIdRef = useRef<string | undefined>(conversation?.id);
  openConversationIdRef.current = conversation?.id;
  const messageDrafts = usePerChatDraftAccessor<string>("text", openConversationIdRef, NO_DRAFT_TEXT, isEmptyDraftText);
  const skillMentionDrafts = usePerChatDraftAccessor<ChatSkillMention[]>("skills", openConversationIdRef, NO_SKILL_MENTIONS, isEmptyDraftList);
  const pluginMentionDrafts = usePerChatDraftAccessor<DraftPluginMention[]>("plugins", openConversationIdRef, NO_PLUGIN_MENTIONS, isEmptyDraftList);
  const fileMentionDrafts = usePerChatDraftAccessor<RepoFileMention[]>("files", openConversationIdRef, NO_FILE_MENTIONS, isEmptyDraftList);
  const clearMessageDraft = messageDrafts.clear;
  const clearSkillMentionDraft = skillMentionDrafts.clear;
  const clearPluginMentionDraft = pluginMentionDrafts.clear;
  const clearFileMentionDraft = fileMentionDrafts.clear;
  const clearChatMessageDraft = useCallback((conversationId: string) => {
    clearMessageDraft(conversationId);
    clearSkillMentionDraft(conversationId);
    clearPluginMentionDraft(conversationId);
    clearFileMentionDraft(conversationId);
    // Its pictures, and its members' and threads' drafts.
    forgetChatDrafts(conversationId);
  }, [clearMessageDraft, clearSkillMentionDraft, clearPluginMentionDraft, clearFileMentionDraft]);
  const [chatAddParticipantDraft, setChatAddParticipantDraft] = useState<ChatParticipantDraft | undefined>();
  const [chatMessageFocusRequest, setChatMessageFocusRequest] = useState<ChatMessageFocusRequest | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [unreadConversationIds, setUnreadConversationIds] = useState<Set<string>>(new Set());
  const openConversationRequestRef = useRef(0);
  const openConversationTargetRef = useRef<string | undefined>();
  const chatMessageFocusNonceRef = useRef(0);
  const summaryRefreshRequestRef = useRef(0);
  const agentRefreshRequestRef = useRef(0);
  const activityRevisionByConversationRef = useRef<Record<string, number>>({});
  const lastViewedAtRef = useRef<Record<string, string>>(readLastViewedAtFromStorage());
  const startingChatRef = useRef(false);
  const chatCreationRef = useRef<AbortController>();
  const optimisticMessagesRef = useRef<Map<string, ChatMessage[]>>(new Map());
  // Latest-value ref so long-lived IPC subscriptions (which only re-subscribe on
  // currentRunId changes) can read the current view state without stale closures.
  const railViewRef = useRef<RailView>(railView);
  railViewRef.current = railView;
  const sidebarWidth = railView === "settings" ? settingsSidebarWidth : chatSidebarWidth;
  const setSidebarWidth = (width: number): void => {
    if (railView === "settings") {
      setSettingsSidebarWidth(width);
      persistSettingsSidebarWidth(width);
      return;
    }
    if (railView === "chats") {
      setChatSidebarWidth(width);
      persistChatSidebarWidth(width);
    }
  };

  return {
    settings, setSettings, agents, setAgents, summaries, setSummaries, conversation, setConversation,
    messagePage, setMessagePage, olderMessagesLoading, setOlderMessagesLoading, railView, setRailView,
    activeSettingsSection, setActiveSettingsSection, sidebarCollapsed, setSidebarCollapsed, sidebarWidth,
    setSidebarWidth, selectedThreadId, setSelectedThreadId, focusedThreadId, setFocusedThreadId, kind, setKind, question, setQuestion,
    newChatPendingImages, setNewChatPendingImages, newChatRepoFileMentions, setNewChatRepoFileMentions,
    newChatSkillMentions, setNewChatSkillMentions, newChatPluginMentions, setNewChatPluginMentions, newChatFolder,
    setNewChatFolder, repoPath, setRepoPath, repoInfo, setRepoInfo, warnings, setWarnings, dismissedWarningKeysByScope,
    setDismissedWarningKeysByScope, initializing, setInitializing, historyLoading, setHistoryLoading,
    openingConversationId, setOpeningConversationId, busy, setBusy, currentRunId, setCurrentRunId,
    get progressLog() { return getProgressLog(); },
    setProgressLog, decisionAnswers, setDecisionAnswers, resolvedDecisionThreads,
    setResolvedDecisionThreads, clarificationDrafts, setClarificationDrafts, pendingClarifications,
    setPendingClarifications, planItemReviewDrafts, setPlanItemReviewDrafts, planCorrectionDraft,
    setPlanCorrectionDraft, selectedChatParticipantConfigIds, setSelectedChatParticipantConfigIds,
    selectedChatParticipantRuntimeOverrides, setSelectedChatParticipantRuntimeOverrides,
    newChatMainSessionProvider, setNewChatMainSessionProvider,
    newChatMainSessionOverrideFor, setNewChatMainSessionOverrideFor,
    newChatMainSessionStartAccess, setNewChatMainSessionStartAccess,
    get chatMessageDraft() { return messageDrafts.read(); },
    setChatMessageDraft: messageDrafts.setForOpenChat,
    setChatMessageDraftForConversation: messageDrafts.setForChat,
    get chatComposerSkillMentions() { return skillMentionDrafts.read(); },
    setChatComposerSkillMentions: skillMentionDrafts.setForOpenChat,
    get chatComposerPluginMentions() { return pluginMentionDrafts.read(); },
    setChatComposerPluginMentions: pluginMentionDrafts.setForOpenChat,
    get chatComposerFileMentions() { return fileMentionDrafts.read(); },
    setChatComposerFileMentions: fileMentionDrafts.setForOpenChat,
    clearChatMessageDraft, chatAddParticipantDraft, setChatAddParticipantDraft,
    chatMessageFocusRequest, setChatMessageFocusRequest, error, setError, unreadConversationIds,
    setUnreadConversationIds, progressLogRef, openConversationRequestRef, openConversationTargetRef, chatMessageFocusNonceRef,
    summaryRefreshRequestRef, agentRefreshRequestRef, activityRevisionByConversationRef,
    lastViewedAtRef, startingChatRef, chatCreationRef, optimisticMessagesRef, railViewRef
  };
}
