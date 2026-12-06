import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PaperclipIcon } from "@phosphor-icons/react";

import { IconButton, ResizableTextarea } from "@/renderer/components/primitives";
import { AccordMergeIcon } from "./accord-merge-icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type {
  ChatFileInput,
  ChatImageInput,
  ChatParticipant,
  ChatSavedPromptConfig,
  ChatSkillMention,
  RepoFileMention
} from "../../../shared/types";
import { ChatComposerAttachmentChips } from "./chat-composer-attachment-chips";
import {
  CHAT_COMPOSER_TEXTAREA_STYLE,
  draftStartsWithPluginMention,
  serializeComposerDraft,
  type DraftPluginMention
} from "./chat-composer-draft-utils";
import { renderSlashHighlightedDraft } from "./chat-composer-draft-highlights";
import { ChatActiveRunPopover, type ChatActiveRunParticipantRow } from "./chat-active-run-popover";
import { ChatComposerMenus } from "./chat-composer-menus";
import { ChatComposerSendButton, type ChatComposerStop } from "./chat-composer-send-button";
import {
  extractDroppedFiles,
  revokePendingImageUrls,
  useChatComposerImages
} from "./use-chat-composer-images";
import { useChatComposerMentions } from "./use-chat-composer-mentions";
import { useChatComposerSuggestions, type ChatComposerSuggestion } from "./use-chat-composer-suggestions";
import { useComposerNoticeClearance } from "./use-composer-notice-clearance";
import { SpeechToTextButton, useComposerDictation } from "./speech-to-text-button";
import { DICTATION_SESSION_ATTRIBUTE } from "./dictation-target";
import { ComposerContextStrip, ComposerFooterSlot } from "./composer-context";
import { onComposerFocusRequest, takeComposerFocusRequest } from "../../app/composer-focus-request";
import { draftKey, isEmptyDraftList, useStoredDraft } from "../../app/composer-draft-store";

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

/** Enter with nothing typed this soon after a message went is the same press. */
const SEND_AGAIN_MS = 800;

const NO_SKILLS: ChatSkillMention[] = [];
const NO_PLUGINS: DraftPluginMention[] = [];
const NO_FILES: RepoFileMention[] = [];

/** The picks a composer keeps with its draft when its owner does not. */
function useStoredPicks(composerKey: string | undefined): ChatComposerPicks {
  const key = (part: "skills" | "plugins" | "files"): string | undefined => composerKey === undefined ? undefined : draftKey(part, composerKey);
  const [skillMentions, onSkillMentionsChange] = useStoredDraft(key("skills"), NO_SKILLS, isEmptyDraftList);
  const [pluginMentions, onPluginMentionsChange] = useStoredDraft(key("plugins"), NO_PLUGINS, isEmptyDraftList);
  const [fileMentions, onFileMentionsChange] = useStoredDraft(key("files"), NO_FILES, isEmptyDraftList);
  return { skillMentions, onSkillMentionsChange, pluginMentions, onPluginMentionsChange, fileMentions, onFileMentionsChange };
}

export function ChatComposer(props: ChatComposerProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null);
  const [footerSlot, setFooterSlot] = React.useState<HTMLElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  useComposerNoticeClearance(rootRef);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const latestSendNowRef = useRef(props.sendNow);
  latestSendNowRef.current = props.sendNow;
  const sentAtRef = useRef(0);
  const storedPicks = useStoredPicks(props.picks ? undefined : props.draftKey);
  const searchSource = useMemo(
    () => ({
      type: "conversation" as const,
      conversationId: props.conversationId,
      repoPath: props.repoPath
    }),
    [props.conversationId, props.repoPath]
  );
  const picks = props.picks ?? storedPicks;
  const mentions = useChatComposerMentions({
    draft: props.draft,
    searchSource,
    onDraftChange: props.onDraftChange,
    participants: props.participants,
    savedPrompts: props.savedPrompts,
    selectedSkillMentions: picks.skillMentions,
    onSelectedSkillMentionsChange: picks.onSkillMentionsChange,
    selectedPluginMentions: picks.pluginMentions,
    onSelectedPluginMentionsChange: picks.onPluginMentionsChange,
    selectedFileMentions: picks.fileMentions,
    onSelectedFileMentionsChange: picks.onFileMentionsChange
  });
  const images = useChatComposerImages(props.draftKey);
  const suggestions = useChatComposerSuggestions(props.suggestions, props.draft);
  const dictationSession = props.dictationSession ?? props.conversationId;
  const dictation = useComposerDictation({
    session: dictationSession,
    getTextarea: () => textareaRef.current ?? rootRef.current?.querySelector("textarea") ?? null,
    draft: props.draft,
    onDraftChange: props.onDraftChange
  });
  const latestOnSendRef = useRef(props.onSend);
  latestOnSendRef.current = props.onSend;
  const latestDraftKeyRef = useRef(props.draftKey);
  latestDraftKeyRef.current = props.draftKey;
  const latestSessionRef = useRef(dictationSession);
  latestSessionRef.current = dictationSession;
  const picksSnapshot = {
    fileMentions: mentions.selectedFileMentions,
    skillMentions: mentions.selectedSkillMentions,
    pluginMentions: mentions.selectedPluginMentions,
    pendingImages: images.pendingImages,
    readyImageInputs: images.readyImageInputs,
    readyFileInputs: images.readyFileInputs,
    hasInvalidImages: images.hasInvalidImages,
    setSelectedFileMentions: mentions.setSelectedFileMentions,
    setSelectedSkillMentions: mentions.setSelectedSkillMentions,
    setSelectedPluginMentions: mentions.setSelectedPluginMentions,
    setPendingImages: images.setPendingImages
  };
  const latestPicksRef = useRef(picksSnapshot);
  latestPicksRef.current = picksSnapshot;
  const canSend = !dictation.sending && !images.hasInvalidImages && (
    Boolean(props.draft.trim()) ||
    dictation.hasPendingSpeech ||
    images.readyImages.length > 0 ||
    mentions.selectedSkillMentions.length > 0
  );
  // Stop takes the button's place only for a truly empty draft: a picture
  // still loading or active voice dictation is something to send.
  const draftEmpty = !props.draft.trim() &&
    !dictation.hasPendingSpeech &&
    !dictation.sending &&
    images.pendingImages.length === 0 &&
    mentions.selectedSkillMentions.length === 0;
  const hasLeadingPluginToken = draftStartsWithPluginMention(props.draft, mentions.selectedPluginMentions);
  const accordTooltip = props.accordDisabledReason ?? props.accordHint ?? "Start an Accord: reach agreement among chat members";
  const activeRunCount = props.activeRunCount ?? 0;
  const activeRunParticipantRows = props.activeRunParticipantRows ?? [];

  useEffect(() => {
    if (!props.takesFocusRequests) return undefined;
    const take = (): void => {
      if (takeComposerFocusRequest(props.conversationId)) textareaRef.current?.focus();
    };
    take();
    // Asked while this chat is already on screen (its fork's notice: Open).
    return onComposerFocusRequest(take);
  }, [props.conversationId, props.takesFocusRequests]);

  useLayoutEffect(() => {
    const pendingCaret = mentions.pendingCaretRef.current;
    if (!pendingCaret || pendingCaret.value !== props.draft) {
      return;
    }
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    const position = Math.min(pendingCaret.position, textarea.value.length);
    textarea.focus();
    textarea.setSelectionRange(position, position);
    mentions.pendingCaretRef.current = undefined;
  }, [mentions.pendingCaretRef, props.draft]);

  function syncHighlightScroll(event: React.UIEvent<HTMLTextAreaElement>): void {
    if (!highlightRef.current) {
      return;
    }
    highlightRef.current.scrollTop = event.currentTarget.scrollTop;
    highlightRef.current.scrollLeft = event.currentTarget.scrollLeft;
  }

  async function submit(now: boolean, held: boolean): Promise<void> {
    if (held) return;
    // The reply written when the key was pressed is the one that makes way,
    // if it is still being written.
    const sendNow = props.sendNow;
    // The key pressed again as a message goes sends nothing more.
    const pressedOnPurpose = Date.now() - sentAtRef.current > SEND_AGAIN_MS;
    if (canSend) sentAtRef.current = Date.now();
    const sent = await sendDraft();
    if (sent) sentAtRef.current = Date.now();
    if (!sendNow || latestSendNowRef.current?.runId !== sendNow.runId) return;
    if ((sent && now) || (draftEmpty && sendNow.waiting && pressedOnPurpose)) sendNow.onSendNow();
  }

  async function sendDraft(): Promise<boolean> {
    if (!canSend) {
      return false;
    }
    if (dictation.phase === "starting") {
      dictation.cancel();
    }
    let draftToSend = props.draft;
    if (dictation.hasPendingSpeech) {
      const draftKeyAtStart = latestDraftKeyRef.current;
      const sessionAtStart = latestSessionRef.current;
      const resolved = await dictation.resolveForSend();
      if (!resolved.proceed) {
        return false;
      }
      if (latestDraftKeyRef.current !== draftKeyAtStart || latestSessionRef.current !== sessionAtStart) {
        return false;
      }
      draftToSend = resolved.draft;
    }
    const current = latestPicksRef.current;
    if (current.hasInvalidImages) {
      return false;
    }
    const serialized = serializeComposerDraft(draftToSend);
    const hasContent = Boolean(serialized.trim()) ||
      current.readyImageInputs.length > 0 ||
      current.readyFileInputs.length > 0 ||
      current.skillMentions.length > 0;
    if (!hasContent) {
      return false;
    }
    const fileMentionsToSend = current.fileMentions;
    const skillMentionsToSend = current.skillMentions;
    const pluginMentionsToRestore = current.pluginMentions;
    const pendingImagesToSend = current.pendingImages;
    const imageInputs = current.readyImageInputs;
    const fileInputs = current.readyFileInputs;
    current.setSelectedFileMentions([]);
    current.setSelectedSkillMentions([]);
    current.setPendingImages([]);
    const sent = await latestOnSendRef.current(fileMentionsToSend, imageInputs, skillMentionsToSend, serialized, fileInputs);
    if (sent === false) {
      current.setSelectedFileMentions(fileMentionsToSend);
      current.setSelectedSkillMentions(skillMentionsToSend);
      current.setSelectedPluginMentions(pluginMentionsToRestore);
      current.setPendingImages(pendingImagesToSend);
      return false;
    }
    revokePendingImageUrls(pendingImagesToSend);
    return true;
  }

  return (
    <div
      ref={rootRef}
      className={["chat-composer", props.className].filter(Boolean).join(" ")}
      data-testid={props.testId}
      {...{ [DICTATION_SESSION_ATTRIBUTE]: props.dictationSession ?? props.conversationId ?? "" }}
    >
      {props.status && <div className="chat-composer-status">{props.status}</div>}
      <ComposerFooterSlot.Provider value={footerSlot}>
      <div
        className="chat-composer-shell"
        data-drag-over={dragOver ? "true" : undefined}
        onDragOver={(event) => {
          if (Array.from(event.dataTransfer.types).includes("Files")) {
            event.preventDefault();
            if (!dragOver) setDragOver(true);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragOver(false);
          }
        }}
        onDrop={(event) => {
          setDragOver(false);
          const { files, directoryNames } = extractDroppedFiles(event.dataTransfer);
          if (files.length > 0 || directoryNames.length > 0) {
            event.preventDefault();
            void images.addFiles(files, directoryNames);
          }
        }}
      >
        {props.footerChip && <ComposerContextStrip lead={props.contextLead}>{props.footerChip}</ComposerContextStrip>}
        <ChatComposerAttachmentChips
          pendingImages={images.pendingImages}
          removeFileMention={mentions.removeFileMention}
          removePendingImage={images.removePendingImage}
          removeSkillMention={mentions.removeSkillMention}
          selectedFileMentions={mentions.selectedFileMentions}
          selectedSkillMentions={mentions.selectedSkillMentions}
        />
        <div className={["chat-input-wrap", mentions.showSkillHighlights ? "has-skill-highlights" : ""].filter(Boolean).join(" ")}>
        <ChatComposerMenus
          artifactOptions={mentions.visibleArtifactOptions}
          fileIndex={mentions.fileIndex}
          insertArtifactMention={mentions.insertArtifactMention}
          insertFileMention={mentions.insertFileMention}
          insertMention={mentions.insertMention}
          mentionIndex={mentions.mentionIndex}
          mentionOptions={mentions.mentionOptions}
          participantRoleLabel={props.participantRoleLabel}
          renderParticipantAvatar={props.renderParticipantAvatar}
          slashMenu={mentions.slashMenu}
          visibleFileOptions={mentions.visibleFileOptions}
        />
        <ResizableTextarea
          ref={textareaRef}
          value={props.draft}
          className={[
            "border-0 bg-transparent text-sm leading-normal shadow-none focus-visible:border-0 focus-visible:ring-0 dark:bg-transparent",
            mentions.showSkillHighlights ? "skill-highlight-textarea" : "",
            hasLeadingPluginToken ? "has-leading-plugin-token" : ""
          ].filter(Boolean).join(" ")}
          spellCheck={!mentions.showSkillHighlights}
          onChange={(event) => mentions.updateDraft(event.target.value)}
          onScroll={syncHighlightScroll}
          onPaste={(event) => {
            const { files, directoryNames } = extractDroppedFiles(event.clipboardData);
            if (files.length > 0 || directoryNames.length > 0) {
              event.preventDefault();
              void images.addFiles(files, directoryNames);
            }
          }}
          style={CHAT_COMPOSER_TEXTAREA_STYLE}
          onKeyDown={(event) => {
            if (mentions.visibleHashOptionCount > 0 && event.key === "ArrowDown") {
              event.preventDefault();
              mentions.setFileIndex((current) => (current + 1) % mentions.visibleHashOptionCount);
              return;
            }
            if (mentions.visibleHashOptionCount > 0 && event.key === "ArrowUp") {
              event.preventDefault();
              mentions.setFileIndex((current) => (current - 1 + mentions.visibleHashOptionCount) % mentions.visibleHashOptionCount);
              return;
            }
            if (mentions.visibleHashOptionCount > 0 && (event.key === "Enter" || event.key === "Tab")) {
              event.preventDefault();
              mentions.insertHashOptionAtIndex(mentions.fileIndex);
              return;
            }
            if (mentions.slashNavCount > 0 && event.key === "ArrowDown") {
              event.preventDefault();
              mentions.moveSlashActive(1);
              return;
            }
            if (mentions.slashNavCount > 0 && event.key === "ArrowUp") {
              event.preventDefault();
              mentions.moveSlashActive(-1);
              return;
            }
            if (mentions.slashNavCount > 0 && (event.key === "Enter" || event.key === "Tab")) {
              event.preventDefault();
              mentions.activateSlashNavAtIndex(mentions.slashActiveIndex);
              return;
            }
            if (mentions.slashSearching && (event.key === "Enter" || event.key === "Tab")) {
              // Until the search answers, Enter would send the "/query" being typed.
              event.preventDefault();
              return;
            }
            if (mentions.mentionOptions.length > 0 && event.key === "ArrowDown") {
              event.preventDefault();
              mentions.setMentionIndex((current) => (current + 1) % mentions.mentionOptions.length);
              return;
            }
            if (mentions.mentionOptions.length > 0 && event.key === "ArrowUp") {
              event.preventDefault();
              mentions.setMentionIndex((current) => (current - 1 + mentions.mentionOptions.length) % mentions.mentionOptions.length);
              return;
            }
            if (mentions.mentionOptions.length > 0 && (event.key === "Enter" || event.key === "Tab")) {
              event.preventDefault();
              mentions.insertMention(mentions.mentionOptions[mentions.mentionIndex] ?? mentions.mentionOptions[0]);
              return;
            }
            const suggestionKey = suggestions.handleKey(event);
            if (suggestionKey) {
              event.preventDefault();
              if (suggestionKey === "accept" && suggestions.offered) {
                mentions.pendingCaretRef.current = { value: suggestions.offered, position: suggestions.offered.length };
                props.onDraftChange(suggestions.offered);
              }
              return;
            }
            if (event.key === "Escape") {
              mentions.setMentionQuery(undefined);
              mentions.setFileQuery(undefined);
              mentions.setSkillQuery(undefined);
              return;
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void submit(event.metaKey || event.ctrlKey, event.repeat);
            }
          }}
          onBlur={() => window.setTimeout(() => {
            mentions.setMentionQuery(undefined);
            mentions.setFileQuery(undefined);
            mentions.setSkillQuery(undefined);
          }, 120)}
          rows={props.rows ?? 1}
          maxHeight={props.maxHeight ?? 160}
          placeholder={suggestions.offered ?? props.placeholder}
        />
        {mentions.showSkillHighlights && (
          <div ref={highlightRef} className="chat-draft-highlight" aria-hidden="true">
            {renderSlashHighlightedDraft(props.draft, mentions.selectedSkillMentions, mentions.selectedPluginMentions)}
          </div>
        )}
        </div>
        <div className="chat-composer-toolbar">
          <div className="chat-composer-tools">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                void images.addFiles(files);
              }}
            />
            <IconButton label="Attach files" tooltip="Attach files" icon={PaperclipIcon} onClick={() => fileInputRef.current?.click()} />
            {props.onOpenAccord && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="composer-accord-tooltip-trigger">
                    <IconButton
                      label="Start Accord"
                      icon={AccordMergeIcon}
                      disabled={Boolean(props.accordDisabledReason)}
                      data-testid="chat-accord-button"
                      onClick={props.onOpenAccord}
                    />
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top">{accordTooltip}</TooltipContent>
              </Tooltip>
            )}
            {(activeRunCount > 0 || (props.waitingTaskCount ?? 0) > 0) && props.onStopAllRuns && (
              <ChatActiveRunPopover
                activeRunCount={activeRunCount}
                waitingForUser={props.runsWaitForUser}
                waitingTaskCount={props.waitingTaskCount}
                onStopWaiting={props.onStopWaiting}
                activeRunParticipantRows={activeRunParticipantRows}
                renderParticipantAvatar={props.renderParticipantAvatar}
                participantRoleLabel={props.participantRoleLabel}
                onStopAllRuns={props.onStopAllRuns}
                onStopParticipantRuns={props.onStopParticipantRuns}
                onJumpToParticipantLastMessage={props.onJumpToParticipantLastMessage}
              />
            )}
          </div>
          <div className="chat-composer-actions">
            {suggestions.offered && (
              <span className="chat-composer-hint" data-testid="chat-composer-suggestion-hint">
                <kbd>Tab</kbd> to use
                {suggestions.count > 1 && <><em>·</em><kbd>↑</kbd><kbd>↓</kbd> {suggestions.position} of {suggestions.count}</>}
              </span>
            )}
            <span ref={setFooterSlot} className="chat-composer-footer-slot" />
            <SpeechToTextButton dictation={dictation} />
            <ChatComposerSendButton canSend={canSend} draftEmpty={draftEmpty} isRunning={props.isRunning || dictation.sending} onSend={() => void sendDraft()} stop={props.stop} />
          </div>
        </div>
      </div>
      </ComposerFooterSlot.Provider>
      {props.below}
    </div>
  );
}
