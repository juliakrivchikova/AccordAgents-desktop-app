import { readdir } from "node:fs/promises";
import path from "node:path";
import { runCommand } from "../command";
import { claudeProjectFolderName } from "../memberSessionFiles";

/** One of the User's projects as this device has it: her path for it (as
 *  her chats name it) and the folder it is in here (the same on the
 *  computer; the machine's copy on a cloud machine). */
export interface DeviceProject {
  projectPath: string;
  localPath: string;
}

/** How long a folder's git repository is remembered. */
const ROOT_REMEMBERED_MS = 60 * 60_000;
/** How long a folder's listing is waited for (a network disk can stop
 *  answering without failing). */
const LIST_TIMEOUT_MS = 5_000;
/** How deep inside a project a Claude Code folder is looked for on disk (a
 *  folder name over 200 characters is not followed anyway). */
const WITHIN_MAX_DEPTH = 32;

/** A Claude Code memory folder inside one of the User's projects: the
 *  project, and where in it (its folder name's tail: `apps-tool` for
 *  `apps/tool`, the same on every device). */
export interface ClaudeFolderWithin {
  projectPath: string;
  within: string;
}

/** The folder of the git repository a folder is in (its main checkout for a
 *  worktree), as Claude Code names its memory after it; undefined outside one. */
export async function gitRepositoryRoot(dir: string): Promise<string | undefined> {
  const result = await runCommand("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"], { timeoutMs: 5_000 }).catch(() => undefined);
  const common = result?.exitCode === 0 ? result.stdout.trim() : "";
  return common && path.basename(common) === ".git" ? path.dirname(common) : undefined;
}

/** Which of the User's projects a CLI's memory belongs to. */
export class ProjectFolders {
  private readonly roots = new Map<string, { root?: string; at: number }>();
  /** Listings under way: a folder that does not answer is asked once, not
   *  again at every look (each would hold one of the process's few file
   *  system threads). */
  private readonly listing = new Map<string, Promise<string[]>>();

  constructor(
    private readonly repositoryRoot: (dir: string) => Promise<string | undefined> = gitRepositoryRoot,
    private readonly now: () => number = Date.now,
    private readonly subfolders: (dir: string) => Promise<string[]> = folderNames,
    private readonly listTimeoutMs = LIST_TIMEOUT_MS
  ) {}

  /** Claude Code's memory folder names, each with the project it belongs to:
   *  a project's own folder first, then the repository it is in (a
   *  worktree's memory is its repository's). */
  async claudeFolders(projects: readonly DeviceProject[]): Promise<Map<string, string>> {
    const folders = new Map<string, string>();
    for (const project of projects) {
      const name = claudeProjectFolderName(project.localPath);
      if (name && !folders.has(name)) folders.set(name, project.projectPath);
    }
    for (const project of projects) {
      const root = await this.root(project.localPath);
      const name = root ? claudeProjectFolderName(root) : undefined;
      if (name && !folders.has(name)) folders.set(name, project.projectPath);
    }
    return folders;
  }

  /**
   * A Claude Code memory folder no project gives its name to, inside one of
   * them (a subfolder, a repository nested in it): the deepest project whose
   * folder holds it (as projectFor does for a Codex cwd; not the rest of a
   * project's repository). A folder name stands for "/" and for every
   * character that is not a letter or a digit alike, so a project whose name
   * merely starts the same (`/work/tool` for `/work/tool-box/x`) is not
   * taken: the folder must be on disk inside it.
   */
  async claudeFolderWithin(folder: string, projects: readonly DeviceProject[]): Promise<ClaudeFolderWithin | undefined> {
    const bases: { name: string; dir: string; projectPath: string }[] = [];
    for (const project of projects) {
      const dir = project.localPath.replace(/(?<=.)[\\/]+$/, "");
      const name = claudeProjectFolderName(dir);
      if (name && folder.length > name.length + 1 && folder.startsWith(`${name}-`)) bases.push({ name, dir, projectPath: project.projectPath });
    }
    // The deepest first; two folders of one name (`/a/b-c`, `/a/b/c`) in one order.
    bases.sort((a, b) => b.name.length - a.name.length || byCodePoint(a.projectPath, b.projectPath));
    // A project that cannot be looked in does not stop the others; only when
    // none holds the folder is the failure said.
    let failure: unknown;
    for (const base of bases) {
      const within = folder.slice(base.name.length + 1);
      try {
        if (await this.holds(base.dir, within, 0)) return { projectPath: base.projectPath, within };
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
    return undefined;
  }

  /** Whether a folder under `dir` has the name tail `encoded` (a folder
   *  that is not there holds nothing; any other failure is thrown). */
  private async holds(dir: string, encoded: string, depth: number): Promise<boolean> {
    if (depth >= WITHIN_MAX_DEPTH) return false;
    // Not there, or not to be read (a lasting answer, as macOS privacy
    // settings give): holds nothing. A disk not answering is thrown.
    const children = await this.list(dir).catch((error: NodeJS.ErrnoException) => {
      if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error?.code ?? "")) return [] as string[];
      throw error;
    });
    // A folder that cannot be read does not stop the others being looked in;
    // only when none holds it is the failure said.
    let failure: unknown;
    for (const child of children) {
      const name = child.replace(/[^a-zA-Z0-9]/g, "-");
      if (!name) continue;
      if (encoded === name) return true;
      if (!encoded.startsWith(`${name}-`)) continue;
      try {
        if (await this.holds(path.join(dir, child), encoded.slice(name.length + 1), depth + 1)) return true;
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
    return false;
  }

  /** A folder's folders, waited for a few seconds at most. */
  private list(dir: string): Promise<string[]> {
    let reading = this.listing.get(dir);
    if (!reading) {
      const started = this.subfolders(dir);
      reading = started;
      this.listing.set(dir, started);
      started.then(() => this.listing.delete(dir), () => this.listing.delete(dir));
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`${dir} did not answer`), { code: "ETIMEDOUT" })), this.listTimeoutMs);
      timer.unref?.();
    });
    return Promise.race([reading, timeout]).finally(() => clearTimeout(timer));
  }

  /** The project a folder is in (the deepest one holding it). */
  projectFor(projects: readonly DeviceProject[], dir: string): string | undefined {
    const wanted = path.resolve(dir);
    let best: DeviceProject | undefined;
    for (const project of projects) {
      const local = path.resolve(project.localPath);
      if ((wanted === local || wanted.startsWith(`${local}${path.sep}`)) && (!best || local.length > path.resolve(best.localPath).length)) best = project;
    }
    return best?.projectPath;
  }

  private async root(dir: string): Promise<string | undefined> {
    const known = this.roots.get(dir);
    if (known && this.now() - known.at < ROOT_REMEMBERED_MS) return known.root;
    const root = await this.repositoryRoot(dir).catch(() => undefined);
    this.roots.set(dir, { root, at: this.now() });
    return root;
  }
}

/** Paths in one order on every device (not the locale's). */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The folders in a folder (not links). */
async function folderNames(dir: string): Promise<string[]> {
  return (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/** The projects of the chats this device keeps, each as its chats name it
 *  (the scope members' project notes are kept under). */
export function projectsOfChats(repoPaths: readonly string[]): DeviceProject[] {
  const seen = new Set<string>();
  const projects: DeviceProject[] = [];
  for (const repoPath of repoPaths) {
    if (typeof repoPath !== "string" || !repoPath.trim() || seen.has(repoPath)) continue;
    seen.add(repoPath);
    projects.push({ projectPath: repoPath, localPath: repoPath.trim().replace(/[\\/]+$/g, "") || repoPath.trim() });
  }
  return projects;
}

/** A cloud machine's projects: the copies the computer published for it
 *  (her path → the copy here), and the chats here whose project is not a
 *  copy (the computer's own path, where the machine has the same folder). */
export function projectsOfMachine(published: Record<string, string>, repoPaths: readonly string[]): DeviceProject[] {
  const projects: DeviceProject[] = Object.entries(published)
    .filter(([projectPath, localPath]) => projectPath.trim() && localPath.trim())
    .map(([projectPath, localPath]) => ({ projectPath, localPath }));
  const copies = new Set(Object.values(published));
  for (const project of projectsOfChats(repoPaths)) {
    if (!copies.has(project.projectPath) && !projects.some((known) => known.projectPath === project.projectPath)) projects.push(project);
  }
  return projects;
}
