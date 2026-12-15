/** Pure compaction helpers for Antigravity (`agy acp`): summarization-only
 *  prompt framing, material token-shrink tracking, and mid-turn native
 *  auto-compaction detection. */

export const ANTIGRAVITY_COMPACT_GUARD =
  "Summarize the conversation only. Do not call any tools, do not edit files, and do not start the next step; reply briefly once compacted.";

/** Shared relative drop threshold (at least 40% reduction) used for both
 *  manual `/compact` shrink confirmation and mid-turn auto-compaction. */
const COMPACT_SHRINK_MAX_RATIO = 0.6;
const AUTO_COMPACT_MIN_PEAK_TOKENS = 40_000;
const AUTO_COMPACT_MIN_DROP_TOKENS = 30_000;

/** Heading or standalone labeled line that directs upcoming actions. */
const NEXT_STEP_HEADING_RE =
  /^(?:[-*+]\s+|\d+[.)]\s+)?(?:#{1,6}\s*|\*{1,2})?(?:(?:what\s+the\s+)?next\s+(?:steps?|actions?)(?:\s+to\s+take|\s+must\s+do)?|action\s+to\s+take|следующ(?:ий|ие)\s+шаг(?:и)?|дальше\s+сдела(?:й|ть))(?:\*{1,2})?\s*:?\s*$/i;

/** A single line or list item whose own body is a next-step directive. */
const NEXT_STEP_PREFIX_RE =
  /^(?:[-*+]\s+|\d+[.)]\s+)?(?:#{1,6}\s*|\*{1,2})?(?:(?:(?:what\s+the\s+)?next\s+(?:steps?|actions?)(?:\s+to\s+take|\s+must\s+do)?|action\s+to\s+take|следующ(?:ий|ие)\s+шаг(?:и)?|дальше\s+сдела(?:й|ть))(?:\*{1,2})?\s*:\s*|(?:next)(?:\*{1,2})?\s*:\s*|the\s+next\s+step\s+is(?:\s+to)?\s+)/i;

/** Inline next-step clause after start-of-line or sentence separator (`;` or `.`),
 *  allowing dots inside paths/identifiers (`src/foo.ts`) while stopping at a
 *  sentence boundary so following factual sentences stay intact. */
const NEXT_STEP_INLINE_CLAUSE_RE =
  /(^|[.;]\s+)(?:(?:(?:what\s+the\s+)?next\s+(?:steps?|actions?)|action\s+to\s+take|next|следующ(?:ий|ие)\s+шаг(?:и)?|дальше\s+сдела(?:й|ть))\s*:\s*|the\s+next\s+step\s+is(?:\s+to)?\s+)(?:[^.;]|[.;](?=\S))*(?:[.;](?=\s|$)|$)/gi;

const LIST_ITEM_RE = /^(?:[-*+]|\d+[.)])\s+/;
const MARKDOWN_HEADING_RE = /^#{1,6}\s+/;
const FACTUAL_SECTION_RE = /^(?:\*{1,2})?(?:files?|branch|decisions?|user(?:'s)?\s+decisions?|open\s+findings?|findings?|goal|context|constraints?|status|файлы|ветка|решения)(?:\*{1,2})?\s*:/i;
const CONSTRAINT_LINE_RE = /^(?:(?:user|do\s+not|never|keep)\b|пользовател[ья](?![а-яё])|не\s+трога(?:й|ть)(?![а-яё])|сохрани)/i;

function leadingSpaces(line: string): number {
  const match = line.match(/^(\s*)/);
  return match ? match[1].length : 0;
}

function stripInlineNextStepClauses(line: string): string {
  NEXT_STEP_INLINE_CLAUSE_RE.lastIndex = 0;
  if (!NEXT_STEP_INLINE_CLAUSE_RE.test(line)) return line;
  NEXT_STEP_INLINE_CLAUSE_RE.lastIndex = 0;
  return line
    .replace(NEXT_STEP_INLINE_CLAUSE_RE, (_match, lead: string) => (lead.startsWith(".") ? ". " : lead.startsWith(";") ? "; " : ""))
    .replace(/[.;]\s+([.;])(?=\s|$)/g, "$1")
    .replace(/^\s*[.;]\s+/, "")
    .replace(/\s*[.;]\s*$/, (tail) => (tail.includes(".") ? "." : ""))
    .trimEnd();
}

/** Removes imperative "next step" directives from `/compact` focus text while
 *  preserving factual summary details (decisions, files, branch, findings). */
export function stripCompactNextStepDirectives(instructions: string): string {
  const lines = instructions.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  let skipMode: "none" | "after-heading" | "heading-block" | "list" | "nested-list" = "none";
  let skipBaseIndent = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const indent = leadingSpaces(rawLine);
    if (skipMode !== "none") {
      if (!trimmed) {
        if (skipMode === "after-heading") continue;
        skipMode = "none";
        kept.push("");
        continue;
      }
      const withoutBullet = trimmed.replace(LIST_ITEM_RE, "");
      if (MARKDOWN_HEADING_RE.test(trimmed) || FACTUAL_SECTION_RE.test(withoutBullet) || CONSTRAINT_LINE_RE.test(withoutBullet)) {
        skipMode = "none";
      } else if (skipMode === "nested-list") {
        if (indent > skipBaseIndent) continue;
        skipMode = "none";
      } else if (skipMode === "after-heading" || skipMode === "heading-block") {
        // Under a standalone `Next steps:` / `## Next steps` heading, skip both
        // bulleted items and plain command lines until a blank line or new section.
        skipMode = LIST_ITEM_RE.test(trimmed) ? "list" : "heading-block";
        continue;
      } else if (LIST_ITEM_RE.test(trimmed) || indent >= 2) {
        skipMode = "list";
        continue;
      } else {
        skipMode = "none";
      }
    }

    if (!trimmed) {
      kept.push("");
      continue;
    }
    if (NEXT_STEP_HEADING_RE.test(trimmed)) {
      if (LIST_ITEM_RE.test(trimmed)) {
        skipMode = "nested-list";
        skipBaseIndent = indent;
      } else {
        skipMode = "after-heading";
      }
      continue;
    }
    if (NEXT_STEP_PREFIX_RE.test(trimmed)) {
      if (LIST_ITEM_RE.test(trimmed)) {
        skipMode = "nested-list";
        skipBaseIndent = indent;
        continue;
      }
      const remaining = stripInlineNextStepClauses(trimmed);
      if (remaining && remaining !== trimmed) {
        kept.push(remaining);
      } else {
        skipMode = "list";
      }
      continue;
    }

    const cleaned = stripInlineNextStepClauses(rawLine);
    if (cleaned.trim()) kept.push(cleaned);
  }

  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Builds the `/compact` prompt sent to `agy acp`: explicitly limited to
 *  summarization with no tool calls, keeping factual focus instructions. */
export function buildAntigravityCompactPrompt(instructions: string | undefined): string {
  const raw = instructions?.trim();
  const focus = raw ? stripCompactNextStepDirectives(raw) : "";
  if (!focus) return `/compact ${ANTIGRAVITY_COMPACT_GUARD}`;
  return `/compact ${ANTIGRAVITY_COMPACT_GUARD}\n\nFocus to keep:\n${focus}`;
}

export interface CompactionTokenState {
  beforeTokens: number | undefined;
  compactedTokens: number | undefined;
}

/** Tracks pre-compaction baseline and confirmed post-compaction drop during
 *  an `agy acp` `/compact` turn using the shared shrink ratio (<= 60%). */
export function nextCompactionTokenState(
  beforeTokens: number | undefined,
  compactedTokens: number | undefined,
  observedUsed: number
): CompactionTokenState {
  if (!Number.isFinite(observedUsed) || observedUsed <= 0) {
    return { beforeTokens, compactedTokens };
  }
  if (beforeTokens === undefined) {
    return { beforeTokens: observedUsed, compactedTokens };
  }
  if (observedUsed <= beforeTokens * COMPACT_SHRINK_MAX_RATIO) {
    return { beforeTokens, compactedTokens: observedUsed };
  }
  if (compactedTokens === undefined) {
    return { beforeTokens: Math.max(beforeTokens, observedUsed), compactedTokens: undefined };
  }
  return { beforeTokens, compactedTokens };
}

export interface NativeAutoCompactionEvent {
  beforeTokens: number;
  afterTokens: number;
  label: string;
  detail: string;
}

function formatCompactTokenCount(tokens: number): string {
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(Math.round(tokens));
}

/** Detects a native mid-turn auto-compaction drop inside one `agy` turn
 *  (compared strictly against the same turn's peak so manual `/compact`
 *  never triggers a false row on the following turn). */
export function detectNativeAutoCompaction(
  turnPeakUsedTokens: number | undefined,
  observedUsed: number
): NativeAutoCompactionEvent | undefined {
  if (
    turnPeakUsedTokens === undefined ||
    !Number.isFinite(turnPeakUsedTokens) ||
    !Number.isFinite(observedUsed) ||
    turnPeakUsedTokens < AUTO_COMPACT_MIN_PEAK_TOKENS ||
    observedUsed <= 0
  ) {
    return undefined;
  }
  const dropped = turnPeakUsedTokens - observedUsed;
  if (dropped < AUTO_COMPACT_MIN_DROP_TOKENS || observedUsed > turnPeakUsedTokens * COMPACT_SHRINK_MAX_RATIO) {
    return undefined;
  }
  return {
    beforeTokens: turnPeakUsedTokens,
    afterTokens: observedUsed,
    label: "Conversation compacted",
    detail: `Automatic (${formatCompactTokenCount(turnPeakUsedTokens)} -> ${formatCompactTokenCount(observedUsed)} tokens)`
  };
}
