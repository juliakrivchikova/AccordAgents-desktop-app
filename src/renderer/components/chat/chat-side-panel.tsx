import { useCallback, useMemo } from "react";

import { Delayed } from "@/components/ui/delayed";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { AppSettings, ChatMessage, Conversation, FileCommentPlace, LocalFileOpenAction } from "../../../shared/types";
import { artifactMembersForConversation } from "../../../shared/artifacts";
import { fileBasename } from "../../../shared/filePreview";
import { ArtifactsPanel } from "../artifacts/artifacts-panel";
import type { ArtifactsState } from "../artifacts/use-artifacts";
import type { CommentedChange } from "../comments/use-file-comments";
import type { FileLinkRef } from "../content/local-file-link";
import { BrowserPanel } from "../browser/browser-panel";
import { FileChangesReviewPanel, RecordedFilePanel } from "../files/file-changes-panel";
import { FilePanel, PanelFrame, type PanelBackAction } from "../files/file-panel";
import type { AttachmentPanelContext, FileChangesPanelContext } from "../files/file-panel-context";
import type { FileChangeStep } from "../files/file-panel-toolbar";
import { fileChangeAt, replyFileChanges } from "../files/reply-file-changes";
import type { SharedSidePanelResize } from "../primitives";
import { ProjectFilesPanel, remoteMemberHandles } from "../project-files/project-files-panel";
import { runsOnThisComputer } from "./chat-cli-readiness";
import { formatChatTime } from "./chat-format";
import { chatParticipants } from "./chat-message-metadata";
import { useSessionsViewLabel } from "./chat-sessions-links";
import { formatReplyAuthor, useResolvedChangesMessages } from "../side-panel/use-side-latest-changes";

/** How the chat's side panel is opened on a file: a link in a message, an attached file, a reply's changes. */
export function useChatSidePanel({ artifacts }: { artifacts: ArtifactsState }): {
  openInPanel: (ref: FileLinkRef) => void;
  attachmentContext: Pick<React.ContextType<typeof AttachmentPanelContext>, "beginFileAttachmentOpen" | "openFileAttachment">;
  changesContext: React.ContextType<typeof FileChangesPanelContext>;
} {
  const openInPanel = useCallback((ref: FileLinkRef) => {
    if (ref.inProjectFiles) {
      artifacts.openProjectFiles({ path: ref.path });
      return;
    }
    artifacts.openFile({
      path: ref.absolutePath ?? ref.path,
      line: ref.line,
      column: ref.column,
      returnThreadRootId: ref.returnThreadRootId
    });
  }, [artifacts.openFile, artifacts.openProjectFiles]);

  const attachmentContext = useMemo(() => ({
    beginFileAttachmentOpen: () => artifacts.beginFileOpen(),
    openFileAttachment: artifacts.openFile
  }), [artifacts.beginFileOpen, artifacts.openFile]);

  const changesContext = useMemo(() => ({
    openFileChange: (target: { messageId: string; path: string; returnThreadRootId?: string }) =>
      artifacts.openFile({ path: target.path, changesOf: target.messageId, returnThreadRootId: target.returnThreadRootId }),
    openChangesReview: artifacts.openChanges,
    openCommented: ({ path, displayPath, changeOf, lines }: FileCommentPlace) => artifacts.openFile({
      path,
      press: Date.now(),
      ...(changeOf ? { changesOf: changeOf } : {
        line: lines[0]?.new,
        // An attached file is stored under another name.
        ...(fileBasename(path) === fileBasename(displayPath) ? {} : { displayTitle: displayPath })
      })
    })
  }), [artifacts.openChanges, artifacts.openFile]);

  return { openInPanel, attachmentContext, changesContext };
}

/** The reply a comment on its change belongs to, and the member it is for. */
function commentedChange({ id, participantId }: ChatMessage): CommentedChange {
  return { messageId: id, ...(participantId ? { author: participantId } : {}) };
}

/** Who made a reply's changes and when: "board, 14:32". */
function replyByline(message: ChatMessage, conversation: Conversation, viewLabel: (label: string) => string): string {
  const who = formatReplyAuthor(message, chatParticipants(conversation), viewLabel);
  return [who, formatChatTime(message.createdAt)].filter(Boolean).join(", ");
}

function unresolvedChangesFrame(props: {
  title: string;
  resolving: boolean;
  back?: PanelBackAction;
  sharedResize?: SharedSidePanelResize;
  onClose: () => void;
}): JSX.Element {
  return (
    <PanelFrame title={props.title} back={props.back} sharedResize={props.sharedResize} onClose={props.onClose}>
      <p className="file-panel-message" data-testid="file-panel-unresolved-changes" data-state={props.resolving ? "loading" : "missing"}>
        {props.resolving
          ? <Delayed>{t("Loading changes…")}</Delayed>
          : t("This reply is not loaded. Scroll the chat back to it and open its changes again.")}
      </p>
    </PanelFrame>
  );
}

export function ChatSidePanel(props: {
  conversation: Conversation;
  settings: AppSettings;
  artifacts: ArtifactsState;
  /** Off-page reply resolved by findLatestFileChangesMessage so review opens cleanly. */
  resolvedChangesMessage?: ChatMessage;
  /** What the panel showed before (useChatPanelBack). */
  back?: PanelBackAction;
  sharedResize?: SharedSidePanelResize;
  openFileOutside: (ref: FileLinkRef, action: LocalFileOpenAction) => void;
}): JSX.Element {
  useLocale();
  const { artifacts, back } = props;
  const viewLabel = useSessionsViewLabel();
  const target = artifacts.fileTarget;
  const activeChangesId = target?.kind === "changes" ? target.messageId : target?.kind === "file" ? target.changesOf : undefined;
  const { messages: messagesWithResolved, resolving: resolvingChanges } = useResolvedChangesMessages(
    props.conversation.id, props.conversation.messages, props.resolvedChangesMessage, activeChangesId
  );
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
        back={back}
        sharedResize={props.sharedResize}
        openFileOutside={props.openFileOutside}
      />
    );
  }
  if (target?.kind === "browser") {
    return <BrowserPanel key={props.conversation.id} conversationId={props.conversation.id} onClose={artifacts.closePanel} back={back} sharedResize={props.sharedResize} />;
  }
  if (target?.kind === "changes") {
    const reply = replyFileChanges(messagesWithResolved, target.messageId);
    if (!reply) {
      return unresolvedChangesFrame({ title: t("Changes"), resolving: resolvingChanges, back, sharedResize: props.sharedResize, onClose: artifacts.closePanel });
    }
    return (
      <FileChangesReviewPanel
        key={target.messageId}
        changes={reply.changes}
        of={commentedChange(reply.message)}
        byline={replyByline(reply.message, props.conversation, viewLabel)}
        onOpenFile={(path) => artifacts.openFile({ path, changesOf: target.messageId, returnThreadRootId: target.returnThreadRootId })}
        onClose={artifacts.closePanel}
        back={back}
        sharedResize={props.sharedResize}
      />
    );
  }
  const changesOf = target?.kind === "file" ? target.changesOf : undefined;
  const reply = changesOf ? replyFileChanges(messagesWithResolved, changesOf) : undefined;
  if (target?.kind === "file" && changesOf && !reply) {
    // Never fall through to the local file reader before confirming whether a restored changesOf reply came from a cloud run.
    return unresolvedChangesFrame({ title: t("File"), resolving: resolvingChanges, back, sharedResize: props.sharedResize, onClose: artifacts.closePanel });
  }
  const at = reply && target?.kind === "file" ? fileChangeAt(reply.changes, target.path) : undefined;
  const change: FileChangeStep | undefined = reply && at ? {
    ...at,
    of: commentedChange(reply.message),
    count: reply.changes.files.length,
    step: (delta) => {
      const next = reply.changes.files[at.index + delta];
      if (next && target?.kind === "file") artifacts.openFile({ path: next.path, changesOf, returnThreadRootId: target.returnThreadRootId, replaces: true });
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
      onBack={back?.onClick}
      sharedResize={props.sharedResize}
      onClose={artifacts.closePanel}
    />
  );
}
