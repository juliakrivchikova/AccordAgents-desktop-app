import type { MemoryWrittenKind } from "../../../shared/memory";
import { noteTitle, splitFrontMatter } from "./entryText";

/**
 * How Claude Code and Codex keep what they remember on their own, read as
 * entries (one note each). Checked against Claude Code 2.1.332 and Codex
 * 0.171.0 on 2026-11-27.
 *
 * Claude Code's auto memory: `<config>/projects/<folder>/memory/`, where
 * `<config>` is CLAUDE_CONFIG_DIR (or `~/.claude`) and `<folder>` the git
 * repository's folder (worktrees share it) with every character that is not
 * a letter or a digit written as "-". One topic file per memory, with front
 * matter (`name`, `description`, `type`: user, feedback, project or
 * reference; in newer files under `metadata:`), and a `MEMORY.md` index of
 * lines `- [Title](file.md) — hook`.
 *
 * Codex's memories: `<CODEX_HOME>/memories/` (`~/.codex` by default).
 * `MEMORY.md` is its handbook of `# Task Group: …` blocks, each naming the
 * folder it applies to (`applies_to: cwd=…`); `memory_summary.md` the
 * profile and preferences it gives every session. The rest (raw memories,
 * rollout summaries, notes waiting to be merged) is what Codex itself merges
 * into those two, so it is not read again here.
 */

export interface ReadEntry {
  kind: MemoryWrittenKind;
  title: string;
  /** As written (secrets are taken out after). */
  body: string;
  tags: string[];
}

/** A file's line in a Claude Code memory folder's `MEMORY.md`:
 *  `- [link](file.md) — hook`. */
export interface ClaudeIndexLine {
  link: string;
  hook?: string;
}

const CLAUDE_INDEX_LOADED_LINES = 200;
const CLAUDE_INDEX_LOADED_CHARS = 25_000;

/** The part of MEMORY.md Claude Code puts into a session by itself: its
 *  first 200 lines, at most 25,000 characters (Claude Code 2.1.335 drops
 *  the rest each time it loads the index); the topic files it reads only
 *  when it looks. */
export function claudeLoadedIndex(index: string): string {
  return index.trim().split(/\r?\n/).slice(0, CLAUDE_INDEX_LOADED_LINES).join("\n").slice(0, CLAUDE_INDEX_LOADED_CHARS);
}

/** The lines a Claude Code memory folder's `MEMORY.md` gives its files. */
export function claudeIndex(index: string): Map<string, ClaudeIndexLine> {
  const lines = new Map<string, ClaudeIndexLine>();
  for (const line of index.split(/\r?\n/)) {
    const match = /^\s*[-*]\s*\[([^\]]+)\]\(\s*(?:\.\/)?([^)\s]+)\s*\)(.*)$/.exec(line);
    if (!match) continue;
    const file = match[2];
    if (file.includes("/") || !/\.md$/i.test(file) || lines.has(file)) continue;
    const hook = plainText(match[3].replace(/^\s*[—–:-]+/, ""));
    lines.set(file, { link: match[1].trim(), ...(hook ? { hook } : {}) });
  }
  return lines;
}

/** One Claude Code memory file as an entry; undefined when it holds nothing. */
export function claudeMemoryEntry(fileName: string, text: string, indexLine: ClaudeIndexLine | undefined): ReadEntry | undefined {
  const { fields, content } = splitFrontMatter(text);
  const type = (fields.type ?? "").toLowerCase();
  const description = (fields.description ?? "").trim();
  const name = (fields.name ?? "").trim();
  const body = [description && !content.includes(description) ? description : "", content.trim()].filter(Boolean).join("\n\n");
  if (!body.trim()) return undefined;
  const title = entryTitle(fileName, indexLine, name, description);
  // feedback / user: how the User wants members to work, and who she is.
  const preference = type === "feedback" || type === "user";
  // An article, also a memory of where one piece of work stands: no task
  // status is kept as a note any more (the User, 2026-12-03).
  return { kind: "article", title: noteTitle(title), body, tags: preference ? ["preference"] : [] };
}

/**
 * The title for people: the index's link text unless it is only the file's
 * name, the name the memory was written under when it reads as a title, the
 * index line's hook, the description, then whatever name there is. An index
 * that links a file by its own name (`[feedback_plan_first.md](feedback_plan_first.md)`
 * or `[feedback_plan_first](…)`) gives no title.
 */
function entryTitle(fileName: string, indexLine: ClaudeIndexLine | undefined, name: string, description: string): string {
  const stem = fileName.replace(/\.md$/i, "");
  const link = indexLine?.link.trim() ?? "";
  const bare = (text: string) => text.toLowerCase().replace(/\.md$/, "").replace(/[\s._-]+/g, "");
  // The name as it is, or with its dashes and dots: not "Reply in Russian"
  // for reply-in-russian.md, nor "Preferences" for preferences.md.
  const linkIsName = link === fileName || link === stem || (!/\s/.test(link) && /[._-]/.test(link) && bare(link) === bare(stem));
  return (linkIsName ? "" : link) || (looksLikeTitle(name) ? name : "") || indexLine?.hook || description || name ||
    stem.replace(/[-_]+/g, " ");
}

/** A line of Markdown as plain words: links as their text, no emphasis or code marks. */
function plainText(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`+/g, "")
    .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\w*])/g, "$1$2")
    .replace(/(^|[^\w])_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** A name written for people ("Reply in Russian"), not a slug ("reply-in-russian"). */
function looksLikeTitle(name: string): boolean {
  return Boolean(name) && !/^[a-z0-9_.-]+$/.test(name);
}

export interface CodexTaskGroup extends ReadEntry {
  /** `MEMORY.md#<task group>`, the same on every device. */
  name: string;
  /** The folder it applies to, when it names one. */
  cwd?: string;
}

/** Codex's handbook, one entry per `# Task Group:` block. */
export function codexTaskGroups(text: string): CodexTaskGroup[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const groups: CodexTaskGroup[] = [];
  const seen = new Map<string, number>();
  let current: { title: string; lines: string[] } | undefined;
  const close = () => {
    if (!current) return;
    const body = current.lines.join("\n").trim();
    const title = noteTitle(current.title);
    if (title && body) {
      const count = (seen.get(title) ?? 0) + 1;
      seen.set(title, count);
      const cwd = /^applies_to:\s*cwd=([^;\n]+)/m.exec(body)?.[1]?.trim();
      groups.push({ name: `MEMORY.md#${title}${count > 1 ? ` (${count})` : ""}`, kind: "runbook", title, body, tags: [], ...(cwd ? { cwd } : {}) });
    }
    current = undefined;
  };
  for (const line of lines) {
    const heading = /^#\s+Task Group:\s*(.+?)\s*$/.exec(line);
    if (heading) {
      close();
      current = { title: heading[1], lines: [line] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  close();
  return groups;
}

/** Codex's summary of the User (profile, preferences, tips), without its
 *  list of what is in the handbook (the handbook's entries are their own). */
export function codexSummaryEntry(text: string): ReadEntry | undefined {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines[0]?.trim() === "v1") lines.shift();
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const heading = /^(#{1,2})\s+(.+?)\s*$/.exec(line);
    if (heading) skipping = /^what'?s in memory$/i.test(heading[2]);
    if (!skipping) kept.push(line);
  }
  const body = kept.join("\n").trim();
  if (!body) return undefined;
  return { kind: "article", title: "Codex memory summary: the User's profile, preferences and tips", body, tags: ["preference"] };
}
