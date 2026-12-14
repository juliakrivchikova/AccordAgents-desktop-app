import { useMemo, useRef, useState, type UIEvent } from "react";
import { XCircleIcon } from "@phosphor-icons/react";

import type { GitRepoInfo } from "../../../shared/types";
import { validateChatStartupDrafts } from "./chat-participant-drafts";
import { isNewChatMainSessionOption } from "./chat-main-session-draft";
import { CliReadinessSetupPanel } from "./cli-readiness-setup-panel";
import { ChatComposerAttachmentChips } from "./chat-composer-attachment-chips";
import { ChatComposerMenus } from "./chat-composer-menus";
import { draftStartsWithPluginMention } from "./chat-composer-draft-utils";
import { renderSlashHighlightedDraft } from "./chat-composer-draft-highlights";
import { useComposerDictation } from "./speech-to-text-button";
import { DICTATION_SESSION_ATTRIBUTE } from "./dictation-target";
import { extractDroppedFiles, useChatComposerImages } from "./use-chat-composer-images";
import { useChatComposerMentions } from "./use-chat-composer-mentions";
import { NewChatModelChip } from "./new-chat-model-chip";
import { NewChatRecent } from "./new-chat-recent";
import { NewChatFromClis } from "../cli-import/new-chat-from-clis";
import { ComposerBranchMenu, ComposerContextStrip, ComposerFooterSlot } from "./composer-context";
import { FOLDER_BUSY_REASON, folderBusy, normalizeProjectPath, projectLabelForPath } from "../../../shared/newChat";
import { useComposerNoticeClearance } from "./use-composer-notice-clearance";
import { FolderPicker } from "./new-chat-folder-picker";
import { ParticipantPicker } from "./new-chat-participant-picker";
import { NewChatComposerToolbar } from "./new-chat-composer-toolbar";
import { handleNewChatPromptKeyDown } from "./new-chat-prompt-keydown";
import { useNewChatPromptEffects } from "./use-new-chat-prompt-effects";
import { useNewChatMainSession } from "./use-new-chat-main-session";
import type { NewChatScreenProps } from "./new-chat-screen-props";

const ACCORDAGENTS_MARK_URL = new URL("../../assets/accordagents-mark.png", import.meta.url).href;

export function NewChatScreen(props: NewChatScreenProps): JSX.Element {
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  useComposerNoticeClearance(dockRef);
  // A branch switch answers for the folder it was asked for: kept only while
  // that folder is still the one on screen.
  const repoPathRef = useRef(props.repoPath);
  repoPathRef.current = props.repoPath;
  const onScreen = (info: GitRepoInfo): boolean => normalizeProjectPath(info.repoPath) === normalizeProjectPath(repoPathRef.current);
  const keepRepoInfo = (info: GitRepoInfo): void => {
    if (onScreen(info)) props.onRepoInfoChange?.(info);
  };
  const shownRepoInfo = props.repoInfo && normalizeProjectPath(props.repoInfo.repoPath) === normalizeProjectPath(props.repoPath) ? props.repoInfo : undefined;
  const [footerSlot, setFooterSlot] = useState<HTMLElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const images = useChatComposerImages(undefined, {
    pendingImages: props.pendingImages,
    setPendingImages: props.onPendingImagesChange
  });
  const {
    readyKinds,
    sessionsView,
    providerOptions,
    mainProvider,
    mainKind,
    mainProviderKey,
    chosenProviderInEffect,
    chosenProviderGone,
    assistantNote,
    mainSessionParticipant,
    mainSessionDraft,
    mainSessionRemote,
    savedParticipantOptions,
    mentionParticipants,
    prospectiveParticipantDrafts,
    changeMainSession,
    chooseMainProvider
  } = useNewChatMainSession(props);
  const searchSource = useMemo(
    () => ({
      type: "pre-chat" as const,
      repoPath: props.repoPath.trim() || undefined,
      participants: prospectiveParticipantDrafts,
      assistantProviderKind: mainKind
    }),
    [mainKind, props.repoPath, prospectiveParticipantDrafts]
  );
  const mentions = useChatComposerMentions({
    draft: props.prompt,
    initialPluginMentions: props.initialPluginMentions,
    initialSkillMentions: props.initialSkillMentions,
    mentionSeedKey: props.prefillRequestKey,
    searchSource,
    onDraftChange: props.onPromptChange,
    participants: mentionParticipants,
    savedPrompts: props.settings.chatSavedPrompts,
    selectedFileMentions: props.selectedFileMentions,
    selectedPluginMentions: props.selectedPluginMentions,
    selectedSkillMentions: props.selectedSkillMentions,
    onSelectedFileMentionsChange: props.onSelectedFileMentionsChange,
    onSelectedPluginMentionsChange: props.onSelectedPluginMentionsChange,
    onSelectedSkillMentionsChange: props.onSelectedSkillMentionsChange,
    onMentionInserted: (participant) => {
      if (!isNewChatMainSessionOption(participant)) {
        props.onSelectedParticipantIdsChange((current) => new Set(current).add(participant.id));
      }
    }
  });
  const validation = validateChatStartupDrafts(
    prospectiveParticipantDrafts,
    props.settings.chatRoleConfigs,
    props.agents,
    props.settings.chatBehaviorRules,
    props.settings.providers,
    props.settings.cliProviderHosts
  );
  const dictation = useComposerDictation({
    session: "new-chat",
    getTextarea: () => promptRef.current,
    draft: props.prompt,
    onDraftChange: props.onPromptChange
  });
  const startSnapshot = {
    onStart: props.onStart,
    fileMentions: mentions.selectedFileMentions,
    skillMentions: mentions.selectedSkillMentions,
    readyImageInputs: images.readyImageInputs,
    readyFileInputs: images.readyFileInputs,
    hasInvalidImages: images.hasInvalidImages,
    busy: props.busy,
    validation,
    mainKind,
    mainProviderKey,
    prompt: props.prompt,
    repoPath: props.repoPath,
    selectedParticipantIds: props.selectedParticipantIds
  };
  const latestStartRef = useRef(startSnapshot);
  latestStartRef.current = startSnapshot;
  const hasPrompt = props.prompt.trim().length > 0;
  const canSubmit = Boolean(mainKind) && (hasPrompt || dictation.hasPendingSpeech || images.readyImages.length > 0 || mentions.selectedSkillMentions.length > 0) && !images.hasInvalidImages && !props.busy && !dictation.sending && !validation;
  const hasLeadingPluginToken = draftStartsWithPluginMention(props.prompt, mentions.selectedPluginMentions);
  const needsProviderSetup = readyKinds.length === 0;

  useNewChatPromptEffects({
    promptRef,
    prompt: props.prompt,
    prefillPrompt: props.prefillPrompt,
    prefillRequestKey: props.prefillRequestKey,
    pendingCaretRef: mentions.pendingCaretRef
  });

  function syncHighlightScroll(event: UIEvent<HTMLTextAreaElement>): void {
    if (!highlightRef.current) {
      return;
    }
    highlightRef.current.scrollTop = event.currentTarget.scrollTop;
    highlightRef.current.scrollLeft = event.currentTarget.scrollLeft;
  }

  async function startChat(): Promise<void> {
    if (!canSubmit) return;
    if (dictation.phase === "starting") dictation.cancel();
    let contentOverride: string | undefined;
    if (dictation.hasPendingSpeech) {
      const repoPathAtStart = latestStartRef.current.repoPath;
      const participantsAtStart = latestStartRef.current.selectedParticipantIds;
      const providerKeyAtStart = latestStartRef.current.mainProviderKey;
      const resolved = await dictation.resolveForSend();
      if (!resolved.proceed) return;
      if (
        latestStartRef.current.repoPath !== repoPathAtStart ||
        latestStartRef.current.mainProviderKey !== providerKeyAtStart ||
        !sameStringSet(latestStartRef.current.selectedParticipantIds, participantsAtStart)
      ) return;
      contentOverride = resolved.draft;
    }
    const current = latestStartRef.current;
    if (!current.mainKind || current.hasInvalidImages || current.busy || current.validation) return;
    const effectiveDraft = (contentOverride ?? current.prompt).trim();
    if (!effectiveDraft && current.readyImageInputs.length === 0 && current.readyFileInputs.length === 0 && current.skillMentions.length === 0) return;
    const started = await current.onStart(current.fileMentions, current.readyImageInputs, current.skillMentions, current.readyFileInputs, contentOverride);
    if (started === false) return;
  }

  return (
    <div className={["new-chat-screen", needsProviderSetup ? "has-cli-readiness" : ""].filter(Boolean).join(" ")} data-testid="new-chat-screen">
      <div className="new-chat-center">
        {needsProviderSetup ? (
          <CliReadinessSetupPanel
            agents={props.agents}
            settings={props.settings}
            checking={props.agents.some((agent) => agent.checking)}
            onRefresh={props.onRefreshAgents}
            onOpenSettings={props.onOpenProviderSettings}
          />
        ) : (
          <>
            <img className="new-chat-mark" src={ACCORDAGENTS_MARK_URL} alt="" aria-hidden="true" draggable="false" />
            <h1 className="new-chat-title">{props.repoPath ? `New chat in ${projectLabelForPath(props.repoPath)}` : "New chat"}</h1>
            <p className="new-chat-hint">Describe the task. / runs a command, # adds a file.</p>
            {props.repoPath && props.onOpenChat && <NewChatRecent summaries={props.summaries} repoPath={props.repoPath} onOpen={props.onOpenChat} />}
            {props.repoPath && props.onOpenChat && <NewChatFromClis key={props.repoPath} repoPath={props.repoPath} onOpen={props.onOpenChat} />}
          </>
        )}
      </div>

      {/* The composer stands where the chat keeps its own, with the same
          strip, so nothing moves when the chat starts. */}
      <div ref={dockRef} className="new-chat-dock" hidden={needsProviderSetup}>
        {props.repoInfo && !props.repoInfo.isRepo && props.repoInfo.error && (
          <div className="repo-status new-chat-repo-status bad">
            <XCircleIcon size={16} aria-hidden />
            {props.repoInfo.error}
          </div>
        )}

        {readyKinds.length > 0 && validation && <div className="inline-error new-chat-error">{validation}</div>}
        {!needsProviderSetup && chosenProviderGone && mainProvider && (
          <p className="new-chat-assistant-note" data-testid="new-chat-assistant-note">
            {`The provider chosen on the model chip is not ready now: this chat would start on ${mainProvider.label || mainProvider.kind}.`}
          </p>
        )}
        {!needsProviderSetup && !chosenProviderGone && assistantNote && !chosenProviderInEffect && (
          <p className="new-chat-assistant-note" data-testid="new-chat-assistant-note">{assistantNote}</p>
        )}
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
        <ComposerContextStrip lead={(
          <>
            <FolderPicker
              repoPath={props.repoPath}
              settings={props.settings}
              onRepoPathChange={props.onRepoPathChange}
              onRepoBlur={props.onRepoBlur}
              onSelectRepo={props.onSelectRepo}
            />
            {/* The folder on screen only (a stale one from before Browse
                must not be switched), and only for a main session on this
                computer: a machine's copy is not this checkout. */}
            {!mainSessionRemote && (
              <ComposerBranchMenu repo={shownRepoInfo} onRepoChange={keepRepoInfo} onSwitched={(info) => { if (onScreen(info)) props.onBranchSwitch?.(); }}
                lockedReason={folderBusy(props.summaries, props.repoPath) ? FOLDER_BUSY_REASON : undefined} />
            )}
          </>
        )}>
          {sessionsView ? (mainProvider && mainSessionDraft && (
            <NewChatModelChip
              draft={mainSessionDraft}
              provider={mainProvider}
              providers={providerOptions}
              onProviderChange={chooseMainProvider}
              onChange={changeMainSession}
            />
          )) : <ParticipantPicker
            mainSessionParticipant={mainSessionParticipant}
            savedParticipantOptions={savedParticipantOptions}
            cliProviderHosts={props.settings.cliProviderHosts}
            selectedParticipantIds={props.selectedParticipantIds}
            selectedParticipantRuntimeOverrides={props.selectedParticipantRuntimeOverrides}
            renderParticipantAvatar={props.renderParticipantAvatar}
            participantRoleLabel={props.participantRoleLabel}
            onSelectedParticipantIdsChange={props.onSelectedParticipantIdsChange}
            onSelectedParticipantRuntimeOverridesChange={props.onSelectedParticipantRuntimeOverridesChange}
          />}
        </ComposerContextStrip>
        <ChatComposerAttachmentChips
          pendingImages={images.pendingImages}
          removeFileMention={mentions.removeFileMention}
          removePendingImage={images.removePendingImage}
          removeSkillMention={mentions.removeSkillMention}
          selectedFileMentions={mentions.selectedFileMentions}
          selectedSkillMentions={mentions.selectedSkillMentions}
        />
        <div className={["chat-input-wrap", "new-chat-input-wrap", mentions.showSkillHighlights ? "has-skill-highlights" : ""].filter(Boolean).join(" ")} {...{ [DICTATION_SESSION_ATTRIBUTE]: "new-chat" }}>
          <ChatComposerMenus
            fileIndex={mentions.fileIndex}
            insertFileMention={mentions.insertFileMention}
            insertMention={mentions.insertMention}
            mentionIndex={mentions.mentionIndex}
            mentionOptions={mentions.mentionOptions}
            participantRoleLabel={props.participantRoleLabel}
            renderParticipantAvatar={props.renderParticipantAvatar}
            slashMenu={mentions.slashMenu}
            visibleFileOptions={mentions.visibleFileOptions}
          />
          <textarea
            ref={promptRef}
            className={[
              "new-chat-prompt",
              mentions.showSkillHighlights ? "skill-highlight-textarea" : "",
              hasLeadingPluginToken ? "has-leading-plugin-token" : ""
            ].filter(Boolean).join(" ")}
            value={props.prompt}
            // What was sent at Enter is what the chat starts with.
            readOnly={props.busy}
            placeholder="What are you working on?"
            rows={1}
            data-testid="new-chat-prompt"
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
            onKeyDown={(event) => handleNewChatPromptKeyDown(event, mentions, startChat)}
            onBlur={() => window.setTimeout(() => {
              mentions.setMentionQuery(undefined);
              mentions.setFileQuery(undefined);
              mentions.setSkillQuery(undefined);
            }, 120)}
          />
          {mentions.showSkillHighlights && (
            <div ref={highlightRef} className="chat-draft-highlight" aria-hidden="true">
              {renderSlashHighlightedDraft(props.prompt, mentions.selectedSkillMentions, mentions.selectedPluginMentions)}
            </div>
          )}
        </div>
        <NewChatComposerToolbar
          busy={props.busy}
          canSubmit={canSubmit}
          images={images}
          dictation={dictation}
          mainSessionDraft={mainSessionDraft}
          mainProvider={mainProvider}
          agents={props.agents}
          settings={props.settings}
          participantRoleLabel={props.participantRoleLabel}
          setFooterSlot={setFooterSlot}
          onStopStart={props.onStopStart}
          onStartAccord={props.onStartAccord}
          onStartChat={() => void startChat()}
        />
        </div>
        </ComposerFooterSlot.Provider>
      </div>

    </div>
  );
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}
