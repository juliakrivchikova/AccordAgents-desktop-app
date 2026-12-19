import { useCallback, useMemo, useRef } from "react";

import type { AppSettings, ChatMessage, Conversation, LocalFileOpenAction } from "../../../shared/types";
import { artifactMembersForConversation } from "../../../shared/artifacts";
import { ArtifactsPanel } from "../artifacts/artifacts-panel";
import type { ArtifactsState } from "../artifacts/use-artifacts";
import type { FileLinkRef } from "../content/local-file-link";
import { FileChangesReviewPanel, RecordedFilePanel } from "../files/file-changes-panel";
import { AttachmentPanel, FilePanel, PanelFrame } from "../files/file-panel";
import { AttachmentPanelContext, FileChangesPanelContext, type ChatAttachmentOpenItem } from "../files/file-panel-context";
import type { FileChangeStep } from "../files/file-panel-toolbar";
import { fileChangeAt, replyFileChanges } from "../files/reply-file-changes";
import type { SharedSidePanelResize } from "../primitives";
import { ProjectFilesPanel, remoteMemberHandles } from "../project-files/project-files-panel";
import { runsOnThisComputer } from "./chat-cli-readiness";
import { formatChatTime } from "./chat-format";
import { chatParticipants } from "./chat-message-metadata";
import { useSessionsViewLabel } from "./chat-sessions-links";
import { capturePanelScrollAnchor } from "./chat-virtual-panel-helpers";
import type { ThreadRestoreAnchor } from "./use-chat-right-panel";

/**
 * What the chat's side panel shows (artifacts, a local file or an attached
 * image) and the way back to a thread a file was opened from. The panel and a
 * thread share the place on the right, so opening a file from a thread replaces
 * it, and "Back to thread" brings the same thread back where it was.
 */
export function useChatSidePanel(props: {
  artifacts: ArtifactsState;
  /** The chat view's root element (the thread's scroll position is read from it). */
  root: () => HTMLElement | null;
  selectThread: (rootId: string | undefined) => void;
  restoreThread?: (rootId: string, anchor: ThreadRestoreAnchor) => void;
}): {
  openInPanel: (ref: FileLinkRef) => void;
  attachmentContext: React.ContextType<typeof AttachmentPanelContext>;
  changesContext: React.ContextType<typeof FileChangesPanelContext>;
  backToThread?: () => void;
} {
  const { artifacts, root, selectThread, restoreThread } = props;
  const threadScroll = useRef<{ rootId: string; anchor: ThreadRestoreAnchor } | undefined>();

  const rememberThread = useCallback((rootId: string | undefined) => {
    if (!rootId) return;
    const body = root()?.querySelector<HTMLElement>(".chat-thread-body") ?? null;
    const anchor = capturePanelScrollAnchor(body);
    threadScroll.current = anchor ? { rootId, anchor } : undefined;
  }, [root]);

  const openInPanel = useCallback((ref: FileLinkRef) => {
    if (ref.inProjectFiles) {
      artifacts.openProjectFiles({ path: ref.path });
      return;
    }
    rememberThread(ref.returnThreadRootId);
    artifacts.openFile({
      path: ref.absolutePath ?? ref.path,
      line: ref.line,
      column: ref.column,
      returnThreadRootId: ref.returnThreadRootId
    });
  }, [artifacts.openFile, artifacts.openProjectFiles, rememberThread]);

  const attachmentContext = useMemo(() => ({
    openAttachment: (target: Parameters<ArtifactsState["openAttachment"]>[0]) => {
      rememberThread(target.returnThreadRootId);
      artifacts.openAttachment(target);
    },
    beginFileAttachmentOpen: () => artifacts.beginFileOpen(),
    openFileAttachment: (target: { path: string; displayTitle?: string; returnThreadRootId?: string; conversationId?: string; requestToken?: number }) => {
      rememberThread(target.returnThreadRootId);
      artifacts.openFile(target);
    }
  }), [artifacts.beginFileOpen, artifacts.openAttachment, artifacts.openFile, rememberThread]);

  const changesContext = useMemo(() => ({
    openFileChange: (target: { messageId: string; path: string; returnThreadRootId?: string }) => {
      rememberThread(target.returnThreadRootId);
      artifacts.openFile({ path: target.path, changesOf: target.messageId, returnThreadRootId: target.returnThreadRootId });
    },
    openChangesReview: (target: { messageId: string; returnThreadRootId?: string }) => {
      rememberThread(target.returnThreadRootId);
      artifacts.openChanges(target);
    }
  }), [artifacts.openChanges, artifacts.openFile, rememberThread]);

  const returnThreadRootId = artifacts.fileTarget?.returnThreadRootId;
  const backToThread = returnThreadRootId ? () => {
    const saved = threadScroll.current?.rootId === returnThreadRootId ? threadScroll.current.anchor : undefined;
    artifacts.closePanel();
    if (saved && restoreThread) {
      restoreThread(returnThreadRootId, saved);
    } else {
      selectThread(returnThreadRootId);
    }
  } : undefined;

  return { openInPanel, attachmentContext, changesContext, backToThread };
}

/** Who made a reply's changes and when, as the chat names them: "board · 14:32". */
function replyByline(message: ChatMessage, conversation: Conversation, viewLabel: (label: string) => string): string {
  const handle = chatParticipants(conversation).find((participant) => participant.id === message.participantId)?.handle;
  const who = viewLabel(handle ? `@${handle}` : message.participantLabel ?? "").replace(/^@/, "");
  return [who, formatChatTime(message.createdAt)].filter(Boolean).join(" · ");
}

export function ChatSidePanel(props: {
  conversation: Conversation;
  settings: AppSettings;
  artifacts: ArtifactsState;
  backToThread?: () => void;
  backToSidePanel?: () => void;
  sharedResize?: SharedSidePanelResize;
  openFileOutside: (ref: FileLinkRef, action: LocalFileOpenAction) => void;
  openAttachmentOutside?: (item: ChatAttachmentOpenItem, action: LocalFileOpenAction) => void;
}): JSX.Element {
  const { artifacts } = props;
  const viewLabel = useSessionsViewLabel();
  const target = artifacts.fileTarget;
  const back = props.backToThread
    ? { label: "Back to thread", onClick: props.backToThread }
    : props.backToSidePanel
      ? { label: "Back to side panel", onClick: props.backToSidePanel }
      : undefined;
  if (target?.kind === "project") {
    return (
      <ProjectFilesPanel
        key={props.conversation.id}
        conversationId={props.conversation.id}
        repoPath={props.conversation.repoPath ?? ""}
        remoteHandles={remoteMemberHandles(chatParticipants(props.conversation), runsOnThisComputer)}
        file={target.path ? { path: target.path, line: target.line, column: target.column } : undefined}
        onShowFile={(path) => artifacts.openProjectFiles(path ? { path } : undefined)}
        onClose={artifacts.closePanel}
        sharedResize={props.sharedResize}
        openFileOutside={props.openFileOutside}
      />
    );
  }
  if (target?.kind === "changes") {
    const reply = replyFileChanges(props.conversation.messages, target.messageId);
    if (!reply) {
      return (
        <PanelFrame title="Changes" back={back} sharedResize={props.sharedResize} onClose={artifacts.closePanel}>
          <p className="file-panel-message">This reply is not loaded. Scroll the chat back to it and open its changes again.</p>
        </PanelFrame>
      );
    }
    return (
      <FileChangesReviewPanel
        key={target.messageId}
        changes={reply.changes}
        byline={replyByline(reply.message, props.conversation, viewLabel)}
        onOpenFile={(path) => artifacts.openFile({ path, changesOf: target.messageId, returnThreadRootId: target.returnThreadRootId })}
        onClose={artifacts.closePanel}
        back={back}
        sharedResize={props.sharedResize}
      />
    );
  }
  const changesOf = target?.kind === "file" ? target.changesOf : undefined;
  const reply = changesOf ? replyFileChanges(props.conversation.messages, changesOf) : undefined;
  const at = reply && target?.kind === "file" ? fileChangeAt(reply.changes, target.path) : undefined;
  const change: FileChangeStep | undefined = reply && at ? {
    ...at,
    count: reply.changes.files.length,
    step: (delta) => {
      const next = reply.changes.files[at.index + delta];
      if (next && target?.kind === "file") artifacts.openFile({ path: next.path, changesOf, returnThreadRootId: target.returnThreadRootId });
    }
  } : undefined;
  if (target?.kind === "file" && change && reply?.cloud) {
    return <RecordedFilePanel key={`${target.path}:${changesOf}`} change={change} onClose={artifacts.closePanel} back={back} sharedResize={props.sharedResize} />;
  }
  if (target?.kind === "file") {
    return (
      <FilePanel
        // One panel per file: another line of the same file moves the editor, it does not reload.
        // Another reply's change of it (or none) is another panel: the file before differs.
        key={`${target.path}:${change ? changesOf : ""}`}
        conversationId={props.conversation.id}
        target={target}
        onClose={artifacts.closePanel}
        back={back}
        sharedResize={props.sharedResize}
        openOutside={props.openFileOutside}
        change={change}
      />
    );
  }
  if (target?.kind === "attachment") {
    return (
      <AttachmentPanel
        key={target.attachmentId}
        target={target}
        onOpenOutside={props.openAttachmentOutside ? (action) => props.openAttachmentOutside?.({
          attachmentId: target.attachmentId,
          kind: "image",
          filename: target.filename,
          dataUrl: target.dataUrl,
          description: target.description,
          returnThreadRootId: target.returnThreadRootId
        }, action) : undefined}
        onClose={artifacts.closePanel}
        back={back}
        sharedResize={props.sharedResize}
      />
    );
  }
  return (
    <ArtifactsPanel
      conversationId={props.conversation.id}
      members={artifactMembersForConversation(props.conversation)}
      participants={chatParticipants(props.conversation)}
      artifacts={artifacts.artifacts}
      loading={artifacts.loading}
      selectedId={artifacts.selectedId}
      focus={artifacts.focus}
      createRequest={artifacts.createRequest}
      takeFocus={artifacts.takeFocus}
      onSelect={artifacts.selectArtifact}
      onBack={props.backToSidePanel}
      sharedResize={props.sharedResize}
      onClose={artifacts.closePanel}
    />
  );
}
