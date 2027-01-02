import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { app, dialog, ipcMain } from "electron";
import type {
  AddArtifactFileInput, CreateArtifactRequest, DiffArtifactRequest, ListArtifactsRequest, ListArtifactDraftsRequest,
  LockArtifactTextRequest, PublishArtifactRequest,
  ReadArtifactRequest, ReadArtifactDraftRequest, ReadChatAttachmentRequest, RemoveArtifactFileRequest, RenameArtifactRequest, ReplaceArtifactDraftRequest, ReviseArtifactRequest, RewordArtifactRequest,
  SaveArtifactDraftRequest, SetArtifactArchivedRequest, SignArtifactRequest, SubmitArtifactDraftRequest,
  UndoArtifactLockRequest, UnlockArtifactTextRequest, UpdateArtifactDraftRosterRequest, WithdrawArtifactDraftRequest, UpdateArtifactAccessRequest,
  AnswerDecisionRequest, DecidePaperChangeRequest, DeclinePaperSignatureRequest, PaperViewRequest, PublishPaperRequest, SetPaperSignableRequest
} from "../../../shared/types";
import { ARTIFACT_USER_MEMBER } from "../../../shared/types";
import { normalizeChatFileFilename } from "../../../shared/chatAttachments";
import { t } from "../../../shared/i18n";
import { UserLocks } from "../../services/userLocks";
import { UserVersions } from "../../services/userVersions";
import type { DesktopApp } from "../desktopApp";
import { confirmUserPresence } from "../userPresence";

export function registerArtifactsIpc(desktopApp: DesktopApp): void {
  // Artifact operations from the renderer act as the human chat member ("user").
  ipcMain.handle("artifacts:list", (_event, request: ListArtifactsRequest) =>
    desktopApp.artifactService.list(ARTIFACT_USER_MEMBER, request?.conversationId ?? ""));

  ipcMain.handle("artifacts:read", (_event, request: ReadArtifactRequest) =>
    desktopApp.artifactService.read(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:chat-of", (_event, artifactId: string) => desktopApp.artifactService.chatOf(String(artifactId)));

  ipcMain.handle("artifacts:diff", (_event, request: DiffArtifactRequest) =>
    desktopApp.artifactService.diff(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:create", (_event, request: CreateArtifactRequest) =>
    desktopApp.artifactService.create(ARTIFACT_USER_MEMBER, request));

  // Nor does the window say that it is she who changes locked text: that is asked here.
  const versions = new UserVersions({
    artifacts: () => desktopApp.artifactService,
    confirm: (name) => confirmUserPresence(t("change locked text in “{name}”", { name }))
  });

  ipcMain.handle("artifacts:revise", (_event, request: ReviseArtifactRequest) => versions.revise(request));

  ipcMain.handle("artifacts:reword", (_event, request: RewordArtifactRequest) => versions.reword(request));

  ipcMain.handle("artifacts:rename", (_event, request: RenameArtifactRequest) =>
    desktopApp.artifactService.rename(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:sign", (_event, request: SignArtifactRequest) =>
    desktopApp.artifactService.sign(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:set-access", (_event, request: UpdateArtifactAccessRequest) =>
    desktopApp.artifactService.updateAccess(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:set-archived", (_event, request: SetArtifactArchivedRequest) =>
    desktopApp.artifactService.setArchived(ARTIFACT_USER_MEMBER, request));

  // Taking a lock off is hers alone: whoever is at the keyboard proves it, but for one she has just set.
  const locks = new UserLocks({
    artifacts: () => desktopApp.artifactService,
    confirm: (name, isPart) => confirmUserPresence(t(isPart ? "unlock text in “{name}”" : "remove a lock in “{name}”", { name }))
  });

  ipcMain.handle("artifacts:lock", (_event, request: LockArtifactTextRequest) => locks.lock(request));

  ipcMain.handle("artifacts:unlock", (_event, request: UnlockArtifactTextRequest) => locks.unlock(request));

  ipcMain.handle("artifacts:undo-lock", (_event, request: UndoArtifactLockRequest) => locks.undo(request));

  ipcMain.handle("artifacts:restored-seen", (_event, request: { conversationId: string; artifactId: string }) =>
    desktopApp.artifactService.seenRestored(request));

  ipcMain.handle("artifacts:files:add", (_event, { file, ...paper }: AddArtifactFileInput) =>
    desktopApp.chatService.paperFiles.add(ARTIFACT_USER_MEMBER, paper, file));

  ipcMain.handle("artifacts:files:remove", (_event, request: RemoveArtifactFileRequest) =>
    desktopApp.artifactService.removeFile(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:files:save", async (_event, request: ReadChatAttachmentRequest): Promise<void> => {
    const { filename, mimeType } = await desktopApp.chatService.storedAttachment(request);
    const options = { defaultPath: path.join(app.getPath("downloads"), normalizeChatFileFilename(filename, mimeType, 0)) };
    const { canceled, filePath } = desktopApp.mainWindow ? await dialog.showSaveDialog(desktopApp.mainWindow, options) : await dialog.showSaveDialog(options);
    if (canceled || !filePath) return;
    const { localPath } = await desktopApp.chatService.resolveChatAttachmentPath(request);
    // Its bytes alone: the app's own copy is read-only.
    await writeFile(filePath, await readFile(localPath));
  });

  ipcMain.handle("papers:answer", (_event, request: AnswerDecisionRequest) => desktopApp.artifactService.answerDecision(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("papers:publish", (_event, request: PublishPaperRequest) => desktopApp.artifactService.publishDraft(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("papers:signable", (_event, request: SetPaperSignableRequest) => desktopApp.artifactService.setSignable(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("papers:decline-signature", (_event, request: DeclinePaperSignatureRequest) => desktopApp.artifactService.declineSignature(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("papers:decide-change", (_event, request: DecidePaperChangeRequest) => desktopApp.artifactService.decideChange(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("papers:view", (_event, request: PaperViewRequest) => desktopApp.artifactService.view(request));

  ipcMain.handle("artifacts:drafts:list", (_event, request: ListArtifactDraftsRequest) =>
    desktopApp.artifactService.listDrafts(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:drafts:read", (_event, request: ReadArtifactDraftRequest) =>
    desktopApp.artifactService.readDraft(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:drafts:save", (_event, request: SaveArtifactDraftRequest) =>
    desktopApp.artifactService.saveDraft(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:drafts:submit", (_event, request: SubmitArtifactDraftRequest) =>
    desktopApp.artifactService.submitDraft(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:drafts:replace", (_event, request: ReplaceArtifactDraftRequest) =>
    desktopApp.artifactService.replaceDraft(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:drafts:withdraw", (_event, request: WithdrawArtifactDraftRequest) =>
    desktopApp.artifactService.withdrawDraft(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:drafts:set-roster", (_event, request: UpdateArtifactDraftRosterRequest) =>
    desktopApp.artifactService.updateDraftRoster(ARTIFACT_USER_MEMBER, request));

  ipcMain.handle("artifacts:publish", (_event, request: PublishArtifactRequest) =>
    desktopApp.artifactService.publish(ARTIFACT_USER_MEMBER, request));
}
