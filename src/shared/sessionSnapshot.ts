import type {
  ChatProviderKind,
  SessionPictureSize,
  SessionSnapshot,
  SessionSnapshotItem,
  SessionSnapshotMeasure,
  SessionSnapshotPart
} from "./types";

const encoder = new TextEncoder();

function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

export function base64Bytes(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

function partsTextBytes(parts: SessionSnapshotPart[]): number {
  return parts.reduce((sum, part) => sum + (part.type === "text" ? utf8Bytes(part.text) : 0), 0);
}

/** Targets that take a call's arguments only as a JSON object. */
const OBJECT_ARGUMENT_TARGETS: ReadonlySet<ChatProviderKind> = new Set(["claude-code", "gemini-cli"]);

/** Targets that hold one text and the pictures after it, and where: Antigravity
 *  everywhere, Grok in a tool result (a user's message keeps its order there). */
const PICTURES_LAST_TARGETS: Partial<Record<ChatProviderKind, ReadonlySet<SessionSnapshotItem["type"]>>> = {
  "gemini-cli": new Set(["message", "tool_result"]),
  "grok-cli": new Set(["tool_result"])
};

/** The snapshot as a target is given it: reasoning of another provider
 *  (or of the same CLI through another added provider) is left out, as no
 *  provider takes another's (step 0) and the User decided on 2026-12-18 to
 *  move a session without it; the target's own is kept. A call whose
 *  arguments are plain text (Codex's code and patch calls) goes to a target
 *  that takes only objects as `{"input": <that text>}`: the words as they
 *  were, in the form it takes (the User, 2026-12-19: move the most possible).
 *  Pictures go last where the target holds them so (`withPicturesLast`). */
export function snapshotForTarget(snapshot: SessionSnapshot, kind: ChatProviderKind, hostId?: string): SessionSnapshot {
  const wrap = OBJECT_ARGUMENT_TARGETS.has(kind);
  const picturesLast = PICTURES_LAST_TARGETS[kind];
  return {
    ...snapshot,
    items: snapshot.items
      .filter((item) => item.type !== "reasoning" || (item.provider === kind && (item.hostId ?? "") === (hostId ?? "")))
      .map((item) => (wrap && item.type === "tool_call" && !isJsonObject(item.arguments) ? { ...item, arguments: JSON.stringify({ input: item.arguments }) } : item))
      .map((item) => (picturesLast?.has(item.type) ? withPicturesLast(item) : item))
  };
}

function withPicturesLast(item: SessionSnapshotItem): SessionSnapshotItem {
  if (item.type === "message") return { ...item, parts: picturesAfterText(item.parts) };
  return item.type === "tool_result" ? { ...item, content: picturesAfterText(item.content) } : item;
}

/**
 * The parts as one text and the pictures after it, in their order. Where a
 * picture stood before or between texts, words in its place say so: the step a
 * screenshot belongs to is told by nothing else. Parts whose pictures already
 * come last stay as they are, so a session moved on gets no second pointer.
 */
function picturesAfterText(parts: SessionSnapshotPart[]): SessionSnapshotPart[] {
  const firstPicture = parts.findIndex((part) => part.type === "image");
  if (firstPicture < 0 || !parts.slice(firstPicture).some((part) => part.type === "text" && part.text !== "")) return parts;
  const pictures = parts.filter((part) => part.type === "image");
  // Words of the text's own that read as a pointer: this one is then named apart.
  const words = parts.map((part) => (part.type === "text" ? part.text : "")).join("\n").toLowerCase();
  let name = "picture";
  while (words.includes(`[${name} `)) name = `moved ${name}`;
  let number = 0;
  const text = parts.map((part) => (part.type === "text" ? part.text : `\n[${name} ${++number} of ${pictures.length} was here; the pictures follow this text in order]\n`)).join("");
  return [{ type: "text", text }, ...pictures];
}

function isJsonObject(text: string): boolean {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return false; }
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `pictureSize` reads a picture's size in pixels from its data (base64); without it the sizes stay unknown. */
export function measureSnapshot(snapshot: SessionSnapshot, pictureSize?: (dataBase64: string) => SessionPictureSize | undefined): SessionSnapshotMeasure {
  const measure: SessionSnapshotMeasure = {
    textBytes: 0, items: 0, images: 0, imageBytes: 0, imageSizes: [], imageTypes: [], longestToolResultBytes: 0, reasoningBytes: 0
  };
  for (const item of snapshot.items) {
    measure.items += 1;
    if (item.type === "reasoning") {
      measure.reasoningBytes += utf8Bytes(JSON.stringify(item.native) ?? "");
      continue;
    }
    if (item.type === "tool_call") {
      measure.textBytes += utf8Bytes(item.name) + utf8Bytes(item.arguments);
      continue;
    }
    const parts = item.type === "message" ? item.parts : item.content;
    const textBytes = partsTextBytes(parts);
    measure.textBytes += textBytes;
    if (item.type === "tool_result") measure.longestToolResultBytes = Math.max(measure.longestToolResultBytes, textBytes);
    for (const part of parts) {
      if (part.type !== "image") continue;
      measure.images += 1;
      measure.imageBytes += base64Bytes(part.dataBase64);
      measure.imageSizes.push(pictureSize?.(part.dataBase64));
      if (!measure.imageTypes.includes(part.mimeType)) measure.imageTypes.push(part.mimeType);
    }
  }
  return measure;
}

type CanonicalItem =
  | { type: "message"; role: string; parts: string[]; compactionSummary: boolean }
  | { type: "tool_call"; call: number; name: string; arguments: string }
  | { type: "tool_result"; call: number; isError: boolean; content: string[] }
  | { type: "reasoning"; provider: string };

function canonicalParts(parts: SessionSnapshotPart[]): string[] {
  return parts.map((part) => (part.type === "text" ? `text:${part.text}` : `image:${part.mimeType}:${part.dataBase64}`));
}

/** Call ids are the source CLI's: a target may give the same calls new ids
 *  (and split an id a source used twice), so each call is numbered in turn
 *  and a result goes with the latest call of its id. */
function canonicalItems(items: SessionSnapshotItem[]): CanonicalItem[] {
  const latestCall = new Map<string, number>();
  let calls = 0;
  return items.map((item): CanonicalItem => {
    switch (item.type) {
      case "message":
        return { type: "message", role: item.role, parts: canonicalParts(item.parts), compactionSummary: item.compactionSummary === true };
      case "tool_call":
        latestCall.set(item.id, calls);
        return { type: "tool_call", call: calls++, name: item.name, arguments: item.arguments };
      case "tool_result":
        return { type: "tool_result", call: latestCall.get(item.callId) ?? -1, isError: item.isError === true, content: canonicalParts(item.content) };
      case "reasoning":
        return { type: "reasoning", provider: item.provider };
    }
  });
}

export interface SnapshotMismatch {
  /** Index of the first item that differs (or where one list ends). */
  index: number;
  /** What differs, without content: for the log. */
  what: string;
}

/** Differences a target is known to make on import that lose nothing of the session (step 0). */
export interface SnapshotImportDifferences {
  /** Codex and Grok keep no error flag on a tool result. */
  resultErrorFlag?: boolean;
  /** Antigravity puts parallel results in the order of their calls. */
  parallelResultOrder?: boolean;
  /** Grok and Antigravity hold one text per message and result: adjacent text parts are joined, and no text is an empty one. */
  joinedTextParts?: boolean;
  /** Codex and Antigravity keep no mark on a compaction summary another CLI wrote: they hold it as the message it is. */
  compactionSummaryFlag?: boolean;
  /** Claude Code and Antigravity keep a call's input as an object: its JSON comes back with their spacing. */
  argumentsAsJson?: boolean;
}

/**
 * Compares what a target holds after an import (its record read back) with
 * what was imported, but for the differences `ignore` names.
 */
export function compareSnapshots(
  expected: SessionSnapshot,
  actual: SessionSnapshot,
  ignore: SnapshotImportDifferences = {}
): SnapshotMismatch | undefined {
  let left = canonicalItems(expected.items);
  let right = canonicalItems(actual.items);
  if (ignore.joinedTextParts) {
    left = left.map(withJoinedText);
    right = right.map(withJoinedText);
  }
  if (ignore.argumentsAsJson) {
    left = left.map(withParsedArguments);
    right = right.map(withParsedArguments);
  }
  if (ignore.compactionSummaryFlag) {
    left = left.map((item) => (item.type === "message" ? { ...item, compactionSummary: false } : item));
    right = right.map((item) => (item.type === "message" ? { ...item, compactionSummary: false } : item));
  }
  if (ignore.resultErrorFlag) {
    left = left.map((item) => (item.type === "tool_result" ? { ...item, isError: false } : item));
    right = right.map((item) => (item.type === "tool_result" ? { ...item, isError: false } : item));
  }
  if (ignore.parallelResultOrder) {
    left = resultsInCallOrder(left);
    right = resultsInCallOrder(right);
  }
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const a = left[index];
    const b = right[index];
    if (!a || !b) return { index, what: a ? "missing-after-import" : "extra-after-import" };
    if (JSON.stringify(a) !== JSON.stringify(b)) return { index, what: a.type === b.type ? `${a.type}-differs` : `${a.type}-became-${b.type}` };
  }
  return undefined;
}

function withParsedArguments(item: CanonicalItem): CanonicalItem {
  if (item.type !== "tool_call") return item;
  try {
    return { ...item, arguments: JSON.stringify(JSON.parse(item.arguments)) };
  } catch {
    return item;
  }
}

function withJoinedText(item: CanonicalItem): CanonicalItem {
  if (item.type === "message") return { ...item, parts: joinedText(item.parts) };
  if (item.type === "tool_result") return { ...item, content: joinedText(item.content) };
  return item;
}

function joinedText(parts: string[]): string[] {
  const joined: string[] = [];
  for (const part of parts) {
    if (part === "text:") continue;
    const last = joined.at(-1);
    if (part.startsWith("text:") && last?.startsWith("text:")) joined[joined.length - 1] = last + part.slice("text:".length);
    else joined.push(part);
  }
  return joined;
}

/** Sorts each run of consecutive results by the order of their calls. */
function resultsInCallOrder(items: CanonicalItem[]): CanonicalItem[] {
  const sorted = [...items];
  let start = 0;
  while (start < sorted.length) {
    if (sorted[start].type !== "tool_result") {
      start += 1;
      continue;
    }
    let end = start;
    while (end < sorted.length && sorted[end].type === "tool_result") end += 1;
    const run = sorted.slice(start, end) as Array<Extract<CanonicalItem, { type: "tool_result" }>>;
    run.sort((a, b) => a.call - b.call);
    sorted.splice(start, run.length, ...run);
    start = end;
  }
  return sorted;
}
