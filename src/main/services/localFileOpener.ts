import { shell } from "electron";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isLocalFileOpenAction, isRepoFileOpenAction } from "../../shared/fileEditors";
import { normalizeProjectRelativePath } from "../../shared/projectTree";
import type {
  FileOpenTargets,
  InspectLocalFileRequest,
  InspectLocalFileResult,
  LocalFileOpenAction,
  OpenLocalFileRequest,
  OpenLocalFileResult,
  OpenLocalFolderRequest,
  OpenLocalFolderResult,
  RepoFileOpenAction
} from "../../shared/types";
import { FileEditorLauncherService, type FileEditorLauncher } from "./fileEditors";
import type { FilePreviewChatLookup } from "./filePreview";
import { isPathInside, localFileFailureMessage, type LocalFileResolution } from "./repoFile";
import { SettingsService } from "./settings";
import { WorkspaceFileResolver } from "./workspaceFiles";

interface LocalFileShell {
  openPath(filePath: string): Promise<string>;
  showItemInFolder(filePath: string): void;
}

export interface LocalFileOpenerDependencies {
  shell?: LocalFileShell;
  editorLauncher?: FileEditorLauncher;
  resolver?: WorkspaceFileResolver;
}

// Opens a local file reference or chat attachment. This does not grant agents file-read
// access, and outside-workspace links require user confirmation before OS opens.
export class LocalFileOpenerService {
  private readonly fileShell: LocalFileShell;
  private readonly editorLauncher: FileEditorLauncher;
  private readonly resolver: WorkspaceFileResolver;

  constructor(
    private readonly chats: FilePreviewChatLookup,
    private readonly settings: SettingsService,
    deps: LocalFileOpenerDependencies = {}
  ) {
    this.fileShell = deps.shell ?? shell;
    this.editorLauncher = deps.editorLauncher ?? new FileEditorLauncherService();
    this.resolver = deps.resolver ?? new WorkspaceFileResolver();
  }

  // The chat's project folder and its git worktrees are the workspace
  // (WorkspaceFileResolver); the consent check and the open decide the same way
  // as the file panel's read and write.
  private async resolveFor(conversationId: string, rawPath: unknown): Promise<LocalFileResolution & { ok: true }> {
    const chat = await this.chats.conversationRepoPath(conversationId);
    if (!chat) {
      throw new Error("Conversation not found.");
    }
    const resolution = await this.resolver.resolve(chat.repoPath, rawPath);
    if (!resolution.ok) {
      throw new Error(localFileFailureMessage(resolution.reason));
    }
    return resolution;
  }

  async listAvailableTargets(): Promise<FileOpenTargets> {
    return this.editorLauncher.listAvailableTargets();
  }

  async inspectLocalFile(request: InspectLocalFileRequest): Promise<InspectLocalFileResult> {
    const { conversationId } = this.normalizeRequestIdentity(request);
    const resolution = await this.resolveFor(conversationId, request.path);

    return {
      path: request.path,
      absolutePath: resolution.absolutePath,
      insideWorkspace: resolution.insideWorkspace,
      line: typeof request.line === "number" ? request.line : undefined,
      column: typeof request.column === "number" ? request.column : undefined
    };
  }

  async openLocalFile(request: OpenLocalFileRequest): Promise<OpenLocalFileResult> {
    const { conversationId } = this.normalizeRequestIdentity(request);
    const action = this.requireAction(request?.action);
    const resolution = await this.resolveFor(conversationId, request.path);

    let lineNavigationSupported = false;

    if (action === "reveal") {
      this.fileShell.showItemInFolder(resolution.absolutePath);
    } else if (action === "open") {
      await this.openWithDefaultApp(resolution.absolutePath);
    } else {
      const result = await this.editorLauncher.openFile(action, {
        filePath: resolution.absolutePath,
        line: request.line,
        column: request.column
      });
      if (!result.opened) {
        throw new Error(result.message);
      }
      lineNavigationSupported = result.lineNavigationSupported;
    }

    return {
      action,
      path: request.path,
      absolutePath: resolution.absolutePath,
      insideWorkspace: resolution.insideWorkspace,
      line: typeof request.line === "number" ? request.line : undefined,
      column: typeof request.column === "number" ? request.column : undefined,
      lineNavigationSupported
    };
  }

  /**
   * A folder of the chat's project (its project tree, or the project from the
   * sidebar): in an editor as a project, in the file manager, or shown in its
   * parent. Only folders inside the project, after links.
   */
  async openLocalFolder(request: OpenLocalFolderRequest): Promise<OpenLocalFolderResult> {
    const { conversationId } = this.normalizeRequestIdentity(request);
    const action = this.requireAction(request?.action);
    const folder = await this.resolveProjectFolder(conversationId, request.path);
    if (action === "reveal") {
      this.fileShell.showItemInFolder(folder);
    } else if (action === "open") {
      const error = await this.fileShell.openPath(folder);
      if (error) throw new Error(`Could not open the folder: ${error}`);
    } else {
      const result = await this.editorLauncher.openFile(action, { filePath: folder, folder: true });
      if (!result.opened) throw new Error(result.message);
    }
    return { absolutePath: folder };
  }

  private async resolveProjectFolder(conversationId: string, rawPath: unknown): Promise<string> {
    const chat = await this.chats.conversationRepoPath(conversationId);
    if (!chat) throw new Error("Conversation not found.");
    const repoPath = chat.repoPath?.trim();
    if (!repoPath) throw new Error("This chat has no project folder.");
    const relative = normalizeProjectRelativePath(rawPath);
    if (relative === undefined) throw new Error("That folder path is invalid.");
    const root = await realpath(repoPath).catch(() => undefined);
    if (!root) throw new Error("The project folder was not found on this computer.");
    const folder = relative ? path.join(root, ...relative.split("/")) : root;
    const real = await realpath(folder).catch(() => undefined);
    if (!real) throw new Error("That folder no longer exists.");
    if (!isPathInside(root, folder) || !isPathInside(root, real)) throw new Error("That folder is outside the project.");
    if (!(await stat(real)).isDirectory()) throw new Error("That path is not a folder.");
    return folder;
  }

  async setOpenPreference(action: unknown) {
    return this.settings.setRepoFileOpenAction(this.normalizePreference(action) ?? null);
  }

  private normalizePreference(action: unknown): RepoFileOpenAction | undefined {
    return isRepoFileOpenAction(action) ? action : undefined;
  }

  private normalizeRequestIdentity(request: InspectLocalFileRequest | OpenLocalFileRequest | OpenLocalFolderRequest): { conversationId: string } {
    const conversationId = typeof request?.conversationId === "string" ? request.conversationId.trim() : "";
    if (!conversationId) {
      throw new Error("A conversation is required to open a file.");
    }
    return { conversationId };
  }

  private requireAction(action: unknown): LocalFileOpenAction {
    if (!isLocalFileOpenAction(action)) {
      throw new Error("Choose an app or file manager to open this file.");
    }
    return action;
  }

  private async openWithDefaultApp(filePath: string): Promise<void> {
    const error = await this.fileShell.openPath(filePath);
    if (error) {
      throw new Error(`Could not open the file with the default app: ${error}`);
    }
  }
}
