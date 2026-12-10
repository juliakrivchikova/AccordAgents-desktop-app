import { realpath, stat } from "node:fs/promises";
import path from "node:path";

import { normalizeProjectRelativePath, PROJECT_TREE_FILTER_LIMIT, PROJECT_TREE_PAGE_SIZE, projectFileQuery } from "../../shared/projectTree";
import type {
  ProjectTreeCloseRequest,
  ProjectTreeEvent,
  ProjectTreeFilterRequest,
  ProjectTreeFilterResult,
  ProjectTreeGitState,
  ProjectTreeIgnoredRequest,
  ProjectTreeListError,
  ProjectTreeListing,
  ProjectTreeListRequest
} from "../../shared/types";
import type { FilePreviewChatLookup } from "./filePreview";
import { folderReadError, readFolderEntries } from "./projectTree/folderListing";
import { FolderWatchers, watchFolderWithNode, type FolderChange, type FolderTarget, type WatchFolder } from "./projectTree/folderWatchers";
import { readGitRootInfo, readGitStatus, readIgnoredNames, type GitRootInfo, type GitRunner } from "./projectTree/gitMarks";
import { ProjectFilter } from "./projectTree/projectFilter";
import { isPathInside } from "./repoFile";

/** A chat's project folder is read from storage at most this often per chat (as the file panel does). */
const PROJECT_CACHE_MS = 10_000;
/** Git marks are asked for again this long after the last change seen. */
const GIT_SETTLE_MS = 1_000;

export interface ProjectTreeDependencies {
  chats: FilePreviewChatLookup;
  git: GitRunner;
  /** The @ search's file list (cached until git's index changes). */
  repoFiles: (root: string) => Promise<string[]>;
  /** Files came or went: the @ search's list is read again next time. */
  forgetRepoFiles: (root: string) => void;
  emit: (event: ProjectTreeEvent) => void;
  log?: (event: string, payload: Record<string, unknown>) => void;
  watch?: WatchFolder;
  debounceMs?: number;
  gitSettleMs?: number;
  filterWorkerPath?: string;
  now?: () => number;
}

class ProjectTreeFailure extends Error {
  constructor(readonly code: ProjectTreeListError, message: string) {
    super(message);
  }
}

function clampLimit(value: unknown, fallback: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(1, Math.min(max, Math.floor(value))) : fallback;
}

/** A name from the window, as one entry of a folder (a folder's ends in "/"). */
function isEntryName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1024 && !value.includes("\0") && !value.slice(0, -1).includes("/");
}

/**
 * The project files tree of the chat's side panel (docs/design/project-files):
 * folders read one at a time as they are opened, watched while open, git's
 * marks after the first rows, and a filter over the project's files. Every
 * path is resolved inside the chat's project folder; nothing is written.
 */
export class ProjectTreeService {
  private readonly folders: FolderWatchers;
  private readonly filterRuns: ProjectFilter;
  private readonly projects = new Map<string, { repoPath?: string; at: number }>();
  private readonly gitRoots = new Map<string, Promise<GitRootInfo>>();
  private readonly gitWatches = new Map<string, { close(): void }>();
  private readonly gitTimers = new Map<string, NodeJS.Timeout>();
  private readonly now: () => number;

  constructor(private readonly deps: ProjectTreeDependencies) {
    this.now = deps.now ?? Date.now;
    this.folders = new FolderWatchers({
      read: (target) => readFolderEntries(target.absoluteDir, target.root),
      emit: (change) => this.folderChanged(change),
      onActivity: (root) => this.gitSoon(root),
      watch: deps.watch,
      debounceMs: deps.debounceMs
    });
    this.filterRuns = new ProjectFilter({
      isRepo: async (root) => (await this.gitRoot(root)).repo,
      repoFiles: deps.repoFiles
    }, deps.filterWorkerPath);
  }

  async list(request: ProjectTreeListRequest): Promise<ProjectTreeListing> {
    const dir = typeof request?.dir === "string" ? request.dir : "";
    let target: FolderTarget;
    try {
      target = await this.target(request?.conversationId, request?.dir);
    } catch (error) {
      if (error instanceof ProjectTreeFailure) return { ok: false, dir, error: error.code, message: error.message };
      throw error;
    }
    try {
      const entries = await this.folders.list(target, request.watch === true);
      const limit = clampLimit(request.limit, PROJECT_TREE_PAGE_SIZE, Number.MAX_SAFE_INTEGER);
      const offset = typeof request.offset === "number" && Number.isFinite(request.offset) ? Math.max(0, Math.floor(request.offset)) : 0;
      return {
        ok: true,
        root: target.root,
        dir: target.dir,
        entries: offset || entries.length > limit ? entries.slice(offset, offset + limit) : entries,
        total: entries.length
      };
    } catch (error) {
      return { ok: false, root: target.root, dir: target.dir, ...folderReadError(error) };
    }
  }

  /** A folder opened with `watch` was closed in the tree. Needs no disk: a folder gone since still closes. */
  close(request: ProjectTreeCloseRequest): void {
    const dir = normalizeProjectRelativePath(request?.dir);
    const root = typeof request?.root === "string" ? request.root : "";
    if (dir === undefined || !root) return;
    this.folders.close(dir ? path.join(root, ...dir.split("/")) : root);
  }

  /** The tree of this project closed: its folders, git watch and file lists are let go. */
  closeProject(root: unknown): void {
    if (typeof root !== "string" || !root) return;
    this.folders.closeAll(root);
    this.stopGit(root);
    this.gitRoots.delete(root);
    if (this.folders.size === 0) this.filterRuns.stop();
    this.deps.log?.("project-tree.closed", this.stats());
  }

  /** The window came back: open folders are read again and git asked again, in case events were lost. */
  async refresh(conversationId: unknown): Promise<void> {
    const root = await this.projectRoot(conversationId).catch(() => undefined);
    if (!root) return;
    this.folders.refresh(root);
    this.gitSoon(root, 0);
  }

  async git(conversationId: unknown): Promise<ProjectTreeGitState> {
    const root = await this.projectRoot(conversationId);
    const info = await this.gitRoot(root);
    if (!info.repo) return { root, repo: false, changes: {} };
    if (info.gitDir && this.folders.hasRoot(root)) this.watchGit(root, info.gitDir);
    const status = await readGitStatus(this.deps.git, root, info.prefix);
    return { root, repo: true, ...(status.branch ? { branch: status.branch } : {}), changes: status.changes };
  }

  async ignored(request: ProjectTreeIgnoredRequest): Promise<string[]> {
    const target = await this.target(request?.conversationId, request?.dir);
    if (!(await this.gitRoot(target.root)).repo) return [];
    const names = Array.isArray(request.names) ? request.names.filter(isEntryName).slice(0, PROJECT_TREE_PAGE_SIZE) : [];
    return readIgnoredNames(this.deps.git, target.root, target.dir, names);
  }

  async filter(request: ProjectTreeFilterRequest): Promise<ProjectTreeFilterResult> {
    const root = await this.projectRoot(request?.conversationId);
    const query = typeof request?.query === "string" ? request.query.slice(0, 256) : "";
    const limit = clampLimit(request?.limit, PROJECT_TREE_FILTER_LIMIT, PROJECT_TREE_FILTER_LIMIT);
    if (request.fresh === true) {
      // A file made in a folder the tree has closed sent no event, and git's index did not change for it.
      this.deps.forgetRepoFiles(root);
      this.filterRuns.forget(root);
    }
    const outcome = await this.filterRuns.filter(root, projectFileQuery(query, process.platform), limit);
    return { root, query, ...outcome };
  }

  /** The window reloaded, crashed or closed: nothing of its tree is needed any more. */
  releaseAll(): void {
    this.folders.closeAll();
    for (const root of [...this.gitWatches.keys(), ...this.gitTimers.keys()]) this.stopGit(root);
    this.gitRoots.clear();
    this.filterRuns.stop();
  }

  /** What the tree holds now (the debug log reads it when a tree closes). */
  stats(): { folders: number; watching: number; gitWatches: number; filterThread: boolean } {
    return {
      folders: this.folders.size,
      watching: this.folders.watching,
      gitWatches: this.gitWatches.size,
      filterThread: this.filterRuns.running
    };
  }

  /** The chat's project folder, as a real path; a failure the panel shows when there is none. */
  private async projectRoot(conversationId: unknown): Promise<string> {
    const id = typeof conversationId === "string" ? conversationId.trim() : "";
    if (!id) throw new Error("A conversation is required.");
    let project = this.projects.get(id);
    if (!project || this.now() - project.at >= PROJECT_CACHE_MS) {
      const chat = await this.deps.chats.conversationRepoPath(id);
      if (!chat) throw new Error("Conversation not found.");
      project = { repoPath: chat.repoPath?.trim() || undefined, at: this.now() };
      this.projects.set(id, project);
    }
    if (!project.repoPath) throw new ProjectTreeFailure("no-project", "This chat has no project folder.");
    const root = await realpath(project.repoPath).catch(() => undefined);
    const info = root ? await stat(root).catch(() => undefined) : undefined;
    if (!root || !info?.isDirectory()) throw new ProjectTreeFailure("root-missing", "Folder not found.");
    return root;
  }

  /** A folder of the project from its relative path: lexically inside it, and really there after links. */
  private async target(conversationId: unknown, rawDir: unknown): Promise<FolderTarget> {
    const dir = normalizeProjectRelativePath(rawDir);
    if (dir === undefined) throw new ProjectTreeFailure("invalid", "That folder path is not valid.");
    const root = await this.projectRoot(conversationId);
    const absoluteDir = dir ? path.join(root, ...dir.split("/")) : root;
    if (!isPathInside(root, absoluteDir)) throw new ProjectTreeFailure("outside", "That folder is outside the project.");
    let real: string;
    try {
      real = await realpath(absoluteDir);
    } catch (error) {
      const failure = folderReadError(error);
      throw new ProjectTreeFailure(failure.error, failure.message);
    }
    if (!isPathInside(root, real)) throw new ProjectTreeFailure("outside", "That folder is outside the project.");
    return { root, dir, absoluteDir };
  }

  private gitRoot(root: string): Promise<GitRootInfo> {
    let info = this.gitRoots.get(root);
    if (!info) {
      info = readGitRootInfo(this.deps.git, root);
      this.gitRoots.set(root, info);
    }
    return info;
  }

  private folderChanged(change: FolderChange): void {
    const { absoluteDir: _absoluteDir, ...event } = change;
    this.filterRuns.forget(change.root);
    this.deps.forgetRepoFiles(change.root);
    this.deps.emit({ kind: "folder", ...event });
  }

  /** git's own folder changed (a commit, an add, a checkout): the marks may differ. */
  private watchGit(root: string, gitDir: string): void {
    if (this.gitWatches.has(root)) return;
    try {
      const watch = this.deps.watch ?? watchFolderWithNode;
      this.gitWatches.set(root, watch(gitDir, () => this.gitSoon(root)));
    } catch {
      // No watch on git's folder: the marks follow file changes only.
    }
  }

  private gitSoon(root: string, delay = this.deps.gitSettleMs ?? GIT_SETTLE_MS): void {
    const timer = this.gitTimers.get(root);
    if (timer) clearTimeout(timer);
    this.gitTimers.set(root, setTimeout(() => {
      this.gitTimers.delete(root);
      if (this.folders.hasRoot(root)) this.deps.emit({ kind: "git", root });
    }, delay));
  }

  private stopGit(root: string): void {
    this.gitWatches.get(root)?.close();
    this.gitWatches.delete(root);
    const timer = this.gitTimers.get(root);
    if (timer) clearTimeout(timer);
    this.gitTimers.delete(root);
  }
}
