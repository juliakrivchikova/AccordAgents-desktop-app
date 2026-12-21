import { createHash } from "node:crypto";
import path from "node:path";
import { shellQuotePosix } from "../../shared/shellQuote";

/**
 * Where a project's copy lives on a machine and what it holds: the same tree
 * the copy over rsync held, now sent through the User's server
 * (projectCopy/, agreement «единый механизм…», 2.5).
 */
export const REMOTE_MIRROR_DIRNAME = "mirrors";

// Heavy build and dependency directories are left out of a copy. Build
// outputs are top-level only so source packages named "build" are copied;
// dependency and cache noise is left out at any depth.
const ANY_DEPTH_MIRROR_EXCLUDES = [
  "node_modules", ".DS_Store", ".venv", "venv", "__pycache__"
] as const;
const TOP_LEVEL_MIRROR_EXCLUDES = [
  "out", "dist", "build", ".next", ".nuxt", ".svelte-kit", ".turbo",
  ".gradle", "target", ".pytest_cache", ".mypy_cache", "coverage", ".cache",
  ".idea", ".vs", ".wrangler", ".qa-user-data", ".playwright-mcp", ".worktrees",
  "screenshots", "signed"
] as const;
const ANY_DEPTH_MIRROR_EXCLUDE_SET = new Set<string>(ANY_DEPTH_MIRROR_EXCLUDES);
const TOP_LEVEL_MIRROR_EXCLUDE_SET = new Set<string>(TOP_LEVEL_MIRROR_EXCLUDES);
const UP_SYNC_EXCLUDE_ARGS = [
  "--include=/.agents/skills/***",
  "--include=/.claude/skills/***",
  ...ANY_DEPTH_MIRROR_EXCLUDES.map((entry) => `--exclude=${entry}`),
  ...TOP_LEVEL_MIRROR_EXCLUDES.map((entry) => `--exclude=/${entry}/***`)
];
const UP_SYNC_PROTECT_FILTERS = [
  "--filter=P .git/worktrees/***",
  "--filter=P .git/objects/***",
  "--filter=P .git/refs/***",
  "--filter=P .git/packed-refs"
];

export function remoteMirrorSlug(localPath: string): string {
  const resolved = path.resolve(localPath);
  const base = path.basename(resolved).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 40) || "project";
  // Windows paths ignore case: C:\Proj and c:\proj are one project.
  const hash = createHash("sha256").update(process.platform === "win32" ? resolved.toLowerCase() : resolved).digest("hex").slice(0, 10);
  return `${base}-${hash}`;
}

/** What the up-sync's rsync filters leave out, by entry type as rsync reads
 *  them: a top-level `--exclude=/build/***` names the folder, never a file
 *  called build. */
export function isMirrorEntrySkipped(relativeDir: string, name: string, isDirectory: boolean): boolean {
  return isMirrorEntryExcluded(relativeDir, name) && (isDirectory || ANY_DEPTH_MIRROR_EXCLUDE_SET.has(name));
}

function isMirrorEntryExcluded(relativeDir: string, name: string): boolean {
  const candidate = relativeDir ? `${relativeDir}/${name}` : name;
  if (
    candidate === ".agents/skills" || candidate.startsWith(".agents/skills/") ||
    candidate === ".claude/skills" || candidate.startsWith(".claude/skills/")
  ) {
    return false;
  }
  return ANY_DEPTH_MIRROR_EXCLUDE_SET.has(name) ||
    (!relativeDir && TOP_LEVEL_MIRROR_EXCLUDE_SET.has(name));
}

/** The line ends a Linux checkout gives the files git tracks in `repoPath`. */
export function linuxLineEndingsScript(repoPath: string): string {
  return [
    "set -e",
    "export LC_ALL=C",
    `cd ${shellQuotePosix(repoPath)}`,
    "[ -e .git ] || exit 0",
    'work=$(mktemp -d); trap \'rm -rf "$work"\' EXIT',
    // Read as her computer reads them: line endings aside, these differ.
    'git -c core.autocrlf=true diff --name-only -z | sort -z > "$work/changed"',
    'git ls-files --eol -z | while IFS= read -r -d "" line; do',
    '  case "$line" in',
    '    *"eol=crlf"*) ;;',
    "    \"i/lf \"*\"w/crlf \"*) printf '%s\\0' \"${line#*$'\\t'}\" ;;",
    "  esac",
    'done | sort -z > "$work/crlf"',
    "xargs -0 -r sed -i 's/\\r$//' -- < \"$work/crlf\"",
    'comm -z -23 "$work/crlf" "$work/changed" > "$work/same"',
    'if [ -s "$work/same" ]; then git --literal-pathspecs add --pathspec-from-file="$work/same" --pathspec-file-nul; fi'
  ].join("\n");
}

/** What a copy holds, as rsync options: the reference the copy through the
 *  server is checked against (projectCopy/extract.test.ts). */
export function mirrorUpSyncRsyncOptions(contentMode: "repository" | "exact" = "repository"): string[] {
  return contentMode === "exact"
    ? ["-az", "--delete"]
    : ["-az", "--delete", "--delete-excluded", ...UP_SYNC_PROTECT_FILTERS, ...UP_SYNC_EXCLUDE_ARGS];
}
