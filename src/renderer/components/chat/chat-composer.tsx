import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { PaperclipIcon } from "@phosphor-icons/react";

import { IconButton, ResizableTextarea } from "@/renderer/components/primitives";
import { t, useLocale } from "@/renderer/lib/i18n";
import { withPickedElements } from "../../../shared/pickedElements";
import { AccordMergeIcon } from "./accord-merge-icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChatComposerAttachmentChips } from "./chat-composer-attachment-chips";
import {
  CHAT_COMPOSER_TEXTAREA_STYLE,
  draftStartsWithPluginMention,
  serializeComposerDraft
} from "./chat-composer-draft-utils";
import { renderSlashHighlightedDraft } from "./chat-composer-draft-highlights";
import { ChatActiveRunPopover } from "./chat-active-run-popover";
import { ChatComposerMenus } from "./chat-composer-menus";
import { ChatComposerSendButton } from "./chat-composer-send-button";
import {
  extractDroppedFiles,
  revokePendingImageUrls,
  pickedElementsOf,
  useChatComposerImages
} from "./use-chat-composer-images";
import { useChatComposerMentions } from "./use-chat-composer-mentions";
import { useChatComposerSuggestions } from "./use-chat-composer-suggestions";
import { useComposerNoticeClearance } from "./use-composer-notice-clearance";
import { SpeechToTextButton, useComposerDictation } from "./speech-to-text-button";
import { DICTATION_SESSION_ATTRIBUTE } from "./dictation-target";
import { ComposerContextStrip, ComposerFooterSlot } from "./composer-context";
import { useComposerFocusRequests } from "./use-composer-focus-requests";
import type { ChatComposerProps } from "./chat-composer-types";
import { handleComposerKeyDown } from "./chat-composer-keyboard";
import { useStoredPicks } from "./use-stored-composer-picks";

export type { ChatComposerPicks, ChatComposerProps, ChatComposerSendNow } from "./chat-composer-types";

/** Enter with nothing typed this soon after a message went is the same press. */
const SEND_AGAIN_MS = 800;


export function ChatComposer(props: ChatComposerProps): JSX.Element {
  useLocale();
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
  const accordTooltip = t(props.accordDisabledReason ?? props.accordHint ?? "Start an Accord: reach agreement among chat members");
  const activeRunCount = props.activeRunCount ?? 0;
  const activeRunParticipantRows = props.activeRunParticipantRows ?? [];

  useComposerFocusRequests(textareaRef, props.conversationId, props.takesFocusRequests);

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
    const serialized = withPickedElements(serializeComposerDraft(draftToSend), pickedElementsOf(current.pendingImages));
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
      // What she added while it was being sent stays after them.
      current.setPendingImages((added) => [...pendingImagesToSend, ...added]);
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
      data-in-use={dictation.phase !== "idle" || undefined}
      {...{ [DICTATION_SESSION_ATTRIBUTE]: props.dictationSession ?? props.conversationId ?? "" }}
    >
      {props.status}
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
          onFileIndexChange={mentions.setFileIndex}
          onMentionIndexChange={mentions.setMentionIndex}
          participantRoleLabel={props.participantRoleLabel}
          renderParticipantAvatar={props.renderParticipantAvatar}
          slashMenu={mentions.slashMenu}
          visibleFileOptions={mentions.visibleFileOptions}
        />
        <ResizableTextarea
          ref={textareaRef}
          data-kept=""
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
          onKeyDown={(event) => handleComposerKeyDown(event, { mentions, suggestions, onDraftChange: props.onDraftChange, submit })}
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
            <IconButton label={t("Attach files")} tooltip={t("Attach files")} icon={PaperclipIcon} onClick={() => fileInputRef.current?.click()} />
            {props.onOpenAccord && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="composer-accord-tooltip-trigger">
                    <IconButton
                      label={t("Start Accord")}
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
                <kbd>Tab</kbd> {t("to use")}
                {suggestions.count > 1 && <><em>·</em><kbd>↑</kbd><kbd>↓</kbd> {t("{position} of {count}", { position: suggestions.position, count: suggestions.count })}</>}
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
