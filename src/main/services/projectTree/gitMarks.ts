import { joinProjectPath } from "../../../shared/projectTree";
import type { ProjectTreeGitStatus } from "../../../shared/types";

/** Runs git in a folder; a non-zero exit is a result, not an error. */
export type GitRunner = (cwd: string, args: string[], input?: string) => Promise<{ stdout: string; exitCode: number | null }>;

export interface GitRootInfo {
  repo: boolean;
  /** git's own folder (a worktree's has its own index and HEAD). */
  gitDir?: string;
  /** Where the project folder is in its repository ("" at the top, else "a/b/"). */
  prefix: string;
}

// The tree only reads: never take the index lock a member's git command needs.
const READ_ONLY = ["--no-optional-locks"];

export async function readGitRootInfo(git: GitRunner, root: string): Promise<GitRootInfo> {
  const result = await git(root, [...READ_ONLY, "rev-parse", "--absolute-git-dir", "--show-prefix"]).catch(() => undefined);
  if (!result || result.exitCode !== 0) return { repo: false, prefix: "" };
  const [gitDir = "", prefix = ""] = result.stdout.split("\n").map((line) => line.trim());
  return { repo: Boolean(gitDir), gitDir: gitDir || undefined, prefix };
}

export async function readGitStatus(
  git: GitRunner,
  root: string,
  prefix: string
): Promise<{ branch?: string; changes: Record<string, ProjectTreeGitStatus> }> {
  const result = await git(root, [
    ...READ_ONLY, "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=normal", "--", "."
  ]);
  if (result.exitCode !== 0) return { changes: {} };
  return parseGitStatus(result.stdout, prefix);
}

/** The status letter a porcelain v2 change shows in the tree; undefined for a file no longer on disk. */
function statusFor(xy: string): ProjectTreeGitStatus | undefined {
  if (xy.includes("D")) return undefined;
  return xy.includes("A") ? "U" : "M";
}

/**
 * `git status --porcelain=v2 -z --branch`: the branch, and each changed path
 * under the project folder, relative to it. Paths in porcelain output are
 * relative to the repository, so the project folder's prefix is cut off.
 */
export function parseGitStatus(output: string, prefix: string): { branch?: string; changes: Record<string, ProjectTreeGitStatus> } {
  const records = output.split("\0");
  const changes: Record<string, ProjectTreeGitStatus> = {};
  let branch: string | undefined;
  const add = (repoPath: string, status: ProjectTreeGitStatus | undefined): void => {
    if (!status || !repoPath.startsWith(prefix)) return;
    const own = repoPath.slice(prefix.length);
    if (own) changes[own] = status;
  };
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;
    if (record.startsWith("# branch.head ")) {
      const head = record.slice("# branch.head ".length);
      branch = head === "(detached)" ? undefined : head;
      continue;
    }
    switch (record[0]) {
      case "1":
        add(fieldsAfter(record, 8), statusFor(record.slice(2, 4)));
        break;
      case "2":
        add(fieldsAfter(record, 9), statusFor(record.slice(2, 4)));
        index += 1; // the path it came from follows as its own record
        break;
      case "u":
        add(fieldsAfter(record, 10), "M");
        break;
      case "?":
        add(record.slice(2), "U");
        break;
      default:
        break;
    }
  }
  return { branch, changes };
}

/** The rest of a record after its first `count` space-separated fields (a path may have spaces). */
function fieldsAfter(record: string, count: number): string {
  let at = 0;
  for (let field = 0; field < count; field += 1) {
    at = record.indexOf(" ", at) + 1;
    if (at === 0) return "";
  }
  return record.slice(at);
}

/**
 * Which of a folder's entries git ignores (names of folders end in "/").
 * Tracked files are never ignored, as git itself says.
 */
export async function readIgnoredNames(git: GitRunner, root: string, dir: string, names: readonly string[]): Promise<string[]> {
  if (!names.length) return [];
  const paths = names.map((name) => joinProjectPath(dir, name));
  const result = await git(root, [...READ_ONLY, "check-ignore", "-z", "--stdin"], `${paths.join("\0")}\0`).catch(() => undefined);
  // 0: some are ignored, 1: none is; anything else (not a repository) marks nothing.
  if (!result || (result.exitCode !== 0 && result.exitCode !== 1)) return [];
  const ignored = new Set(result.stdout.split("\0").filter(Boolean));
  return names.filter((_name, index) => ignored.has(paths[index]));
}
