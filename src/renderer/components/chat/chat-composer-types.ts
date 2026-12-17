import type React from "react";
import type {
  ChatFileInput,
  ChatImageInput,
  ChatParticipant,
  ChatSavedPromptConfig,
  ChatSkillMention,
  RepoFileMention
} from "../../../shared/types";
import type { DraftPluginMention } from "./chat-composer-draft-utils";
import type { ChatActiveRunParticipantRow } from "./chat-active-run-popover";
import type { ChatComposerStop } from "./chat-composer-send-button";
import type { ChatComposerSuggestion } from "./use-chat-composer-suggestions";

/**
 * Skills, plugins and files picked for the draft's tokens. When the owner
 * keeps them, they live as long as the owner's draft; otherwise the composer
 * keeps them with its draft (`draftKey`).
 */
export interface ChatComposerPicks {
  skillMentions: ChatSkillMention[];
  onSkillMentionsChange: React.Dispatch<React.SetStateAction<ChatSkillMention[]>>;
  pluginMentions: DraftPluginMention[];
  onPluginMentionsChange: React.Dispatch<React.SetStateAction<DraftPluginMention[]>>;
  fileMentions: RepoFileMention[];
  onFileMentionsChange: React.Dispatch<React.SetStateAction<RepoFileMention[]>>;
}

/** What the composer can do with a message while its member works, as its
 *  CLI's prompt can: send it and wait (Enter), or send it now (Cmd or Ctrl
 *  with Enter; Enter with nothing typed sends what already waits). */
export interface ChatComposerSendNow {
  /** The reply that makes way. */
  runId: string;
  waiting: boolean;
  onSendNow: () => void;
}

export interface ChatComposerProps {
  participants: ChatParticipant[];
  savedPrompts: ChatSavedPromptConfig[];
  conversationId?: string;
  repoPath?: string;
  /** Whose draft this is (composer-draft-store.ts): its pictures and picks
   *  are kept under it across chat switches and app restarts; the owner
   *  keeps the text under the same key. */
  draftKey: string;
  draft: string;
  picks?: ChatComposerPicks;
  /** Members' next-prompt suggestions, newest first (main composer only). */
  suggestions?: ChatComposerSuggestion[];
  placeholder: string;
  /** Work in progress: Send shows the spinner. Not while all of it waits for
   *  the User's answer on her cards (the User, 2026-12-03). */
  isRunning: boolean;
  /** Every member at work waits for her answer: the running pill says so. */
  runsWaitForUser?: boolean;
  activeRunCount?: number;
  activeRunParticipantRows?: ChatActiveRunParticipantRow[];
  onStopAllRuns?: () => void;
  onStopParticipantRuns?: (runIds: string[]) => void;
  /** Members with no run waiting on their own requests in a task: Stop all
   *  ends those tasks too, and each one has its own Stop. */
  waitingTaskCount?: number;
  onStopWaiting?: (participantId: string) => void;
  onJumpToParticipantLastMessage?: (participantId: string) => void;
  status?: React.ReactNode;
  /** Her messages no member has taken yet, above the text (ChatComposerQueue). */
  queue?: React.ReactNode;
  className?: string;
  rows?: number;
  maxHeight?: number;
  testId?: string;
  renderParticipantAvatar: (participant: ChatParticipant) => React.ReactNode;
  participantRoleLabel: (participant: ChatParticipant) => string;
  onDraftChange: (value: string) => void;
  onSend: (
    repoFileMentions?: RepoFileMention[],
    imageAttachments?: ChatImageInput[],
    skillMentions?: ChatSkillMention[],
    content?: string,
    fileAttachments?: ChatFileInput[]
  ) => boolean | void | Promise<boolean | void>;
  accordDisabledReason?: string;
  /** The Accord button's tooltip while it does something else than open the
   *  Accord (it opens the Agents list to add one). */
  accordHint?: string;
  onOpenAccord?: () => void;
  /** What a dictation belongs to (a chat, or a thread in it); changing it
   *  drops a dictation in progress. Defaults to the chat. */
  dictationSession?: string;
  /** The sessions view: the member's controls (model, effort, permission
   *  mode, Codex's Plan mode, where it runs), each with its own menu, in the
   *  context strip above the text (Plan mode goes to the footer by Send). */
  footerChip?: React.ReactNode;
  /** The context strip's left side: the chat's folder and branch. */
  contextLead?: React.ReactNode;
  /** The sessions view: Stop for the main session's run, in the send
   *  button's place while there is nothing to send. */
  stop?: ChatComposerStop;
  /** The sessions view: while its member writes a reply. */
  sendNow?: ChatComposerSendNow;
  /** The chat's main composer: it takes the keyboard when its chat asked
   *  for it before it was opened (composer-focus-request.ts). */
  takesFocusRequests?: boolean;
  /** The sessions view: a status line under the composer (the main
   *  session's background tasks). */
  below?: React.ReactNode;
}
