import type {
  ChatParticipant, ChatProviderKind, ProviderSwitchTargetLimits, ProviderSwitchUnavailableReason, ProviderSwitchVerdict, SessionInsertKind,
  SessionInsertsSummary, SessionPictureSize, SessionSnapshotMeasure
} from "./types";
import { type AppText, appSentence } from "./i18n/appText";

/*
 * Which provider-and-model pairs a member's session can move to
 * (docs/design/provider-switch). The User's rules: the whole session moves,
 * with nothing compacted or cut, so a target is offered only when the session
 * fits below the point where the target's CLI compacts on its own. There is no
 * exact counter, so the size is estimated with a margin (the User, 2026-12-29:
 * count closer to the real size; decisions-for-review.md item 7).
 */

/** What a session takes in a target, in tokens. */
interface SessionTokenRates {
  /** The CLI's own instructions and tools, and the app's. */
  own: number;
  /** A byte of text (UTF-8), and of the target's own reasoning. */
  perByte: number;
  /** A picture; without its size, the most one takes there. */
  picture: (size: SessionPictureSize | undefined) => number;
}

/**
 * Measured against the tokens the CLIs recorded in real sessions, with a
 * margin: no recorded request took more than its estimate
 * (docs/design/provider-switch/session-size.md has the numbers behind these).
 */
const SESSION_TOKEN_RATES: Record<ChatProviderKind, SessionTokenRates> = {
  "claude-code": { own: 125_000, perByte: 0.5, picture: (size) => Math.min(4_784, patches(size, 28)) },
  "codex-cli": { own: 60_000, perByte: 0.35, picture: (size) => Math.min(12_000, 1.2 * patches(size, 32)) },
  "gemini-cli": { own: 80_000, perByte: 0.5, picture: () => 4_500 },
  // Not measured on Russian and code yet: the rates of the most demanding of the other three.
  "grok-cli": { own: 60_000, perByte: 0.5, picture: () => 12_000 }
};

/** An item's framing (role, ids, separators) in the target's request. */
const ITEM_TOKENS = 100;

/** The squares of `side` pixels a picture is counted in. */
function patches(size: SessionPictureSize | undefined, side: number): number {
  return size ? Math.ceil(size.width / side) * Math.ceil(size.height / side) : Infinity;
}

/** The tokens the session takes in the target with its next request, estimated with a margin. */
export function providerSwitchTokenEstimate(measure: SessionSnapshotMeasure, kind: ChatProviderKind): number {
  const rates = SESSION_TOKEN_RATES[kind];
  const pictures = measure.imageSizes.reduce((sum, size) => sum + rates.picture(size), 0);
  return Math.ceil(rates.own + (measure.textBytes + measure.reasoningBytes) * rates.perByte + measure.items * ITEM_TOKENS + pictures);
}

export function providerSwitchVerdict(
  measure: SessionSnapshotMeasure,
  kind: ChatProviderKind,
  limits: ProviderSwitchTargetLimits
): ProviderSwitchVerdict {
  const neededTokens = providerSwitchTokenEstimate(measure, kind);
  const limitTokens = limits.autoCompactTokens;
  const verdict = (reason?: ProviderSwitchUnavailableReason): ProviderSwitchVerdict => ({
    available: !reason,
    ...(reason ? { reason } : {}),
    neededTokens, ...(limitTokens !== undefined ? { limitTokens } : {}), movedBytes: measure.textBytes
  });
  if (measure.images > 0 && !limits.acceptsImages) return verdict("images-not-accepted");
  if (limits.imageTypes && measure.imageTypes.some((type) => !limits.imageTypes!.includes(type))) return verdict("images-not-accepted");
  if (measure.images > 0 && limits.picturesDroppedAboveBytes !== undefined && requestBytesBound(measure) > limits.picturesDroppedAboveBytes) {
    return verdict("images-too-large");
  }
  if (limits.maxToolResultBytes !== undefined && measure.longestToolResultBytes > limits.maxToolResultBytes) return verdict("result-too-long");
  if (limitTokens === undefined) return verdict("limit-unknown");
  if (neededTokens >= limitTokens) return verdict("too-large");
  return verdict();
}

/** The session's part of a request: its text, and its pictures as base64. */
function requestBytesBound(measure: SessionSnapshotMeasure): number {
  return measure.textBytes + measure.reasoningBytes + Math.ceil((measure.imageBytes * 4) / 3);
}

function thousands(tokens: number): string {
  return `${Math.ceil(tokens / 1000).toLocaleString("en-US")}k`;
}

/** The reason the menu shows next to a model it does not offer. */
export function providerSwitchReasonText(verdict: Pick<ProviderSwitchVerdict, "reason" | "neededTokens" | "limitTokens">): AppText | undefined {
  switch (verdict.reason) {
    case undefined:
      return undefined;
    case "too-large":
      return appSentence(`Needs up to ~${thousands(verdict.neededTokens)} tokens; ${verdict.limitTokens !== undefined ? thousands(verdict.limitTokens) : "unknown"} fit before it compacts`);
    case "limit-unknown":
      return "Its context limit is not known";
    case "images-not-accepted":
      return "Does not take the session's pictures";
    case "images-too-large":
      return "The session's pictures are too big for it";
    case "result-too-long":
      return "Would cut a long tool result in the session";
    case "format-changed":
      return "Its CLI keeps sessions in a new format the app cannot write yet";
    case "target-unsupported":
      return "Sessions cannot be moved into it yet";
    case "session-missing":
      return "The session's record is not on this device";
    case "compaction-encrypted":
      return "The session was compacted by Codex: its earlier part cannot be read";
    case "compaction-pending":
      return "Available after the next turn: the session has just been compacted";
    case "truncated-result":
      return "Its CLI holds part of the session cut short: it cannot be moved whole";
    case "unsupported-item":
      return "The session holds a part that cannot be moved whole";
    case "unreadable":
      return "The session's record could not be read";
    case "elsewhere":
      return "The session runs on another device";
    case "busy":
      return "Available once it is done: it is working now";
  }
}

/** Whether the User chooses what happens to a session's inserts: not when
 *  the only ones are tools it loaded, which go as their names (decided
 *  2026-12-18 with the User's estimates: she would take that anyway). */
export function insertsNeedChoice(inserts: Pick<SessionInsertsSummary, "counts">): boolean {
  return (Object.keys(inserts.counts) as SessionInsertKind[]).some((kind) => kind !== "loaded-tool" && (inserts.counts[kind] ?? 0) > 0);
}

/** How many parts the inserts are, as the dialog and the chat's line count them. */
export function insertsTotal(counts: Partial<Record<SessionInsertKind, number>>): number {
  return Object.values(counts).reduce<number>((sum, count) => sum + (count ?? 0), 0);
}

/** The order the dialog, the chat's line and the first turn's note list the inserts in. */
export const INSERT_KIND_ORDER: readonly SessionInsertKind[] = ["queued-message", "skill", "file", "loaded-tool", "note", "web-search", "agent-message", "attachment"];

/** The inserts as the switch dialog names them (mockups/inserts-choice.html). */
const INSERT_KIND_LABELS: Record<SessionInsertKind, [string, string]> = {
  "queued-message": ["message sent while it worked", "messages sent while it worked"], skill: ["skill", "skills"], file: ["file", "files"],
  "loaded-tool": ["tool", "tools"], note: ["note", "notes"], "web-search": ["web search", "web searches"], "agent-message": ["subagent message", "subagent messages"],
  attachment: ["attachment", "attachments"]
};

/** "2 messages sent while it worked · 1 skill · 5 notes" */
export function insertsPartsLine(counts: Partial<Record<SessionInsertKind, number>>): AppText {
  return appSentence(INSERT_KIND_ORDER.flatMap((kind) => {
    const count = counts[kind] ?? 0;
    return count > 0 ? [`${count} ${INSERT_KIND_LABELS[kind][count === 1 ? 0 : 1]}`] : [];
  }).join(" · "));
}

/** Kinds of which the record keeps only a part: what goes without the rest. */
const PARTIAL_INSERT_PHRASES: Partial<Record<SessionInsertKind, [string, string]>> = {
  "web-search": ["the search without its results", "searches without their results"],
  "agent-message": ["the subagent message without its encrypted part", "subagent messages without their encrypted parts"],
  attachment: ["the attachment without its content", "attachments without their contents"]
};

/** What goes not word for word when the inserts move as text (decisions-for-review.md item 26), or undefined when all go in their words. */
export function insertsApproximateText(inserts: Pick<SessionInsertsSummary, "counts" | "approximate">, from: string): AppText | undefined {
  const phrases = INSERT_KIND_ORDER.filter((kind) => inserts.approximate.includes(kind)).map((kind) => {
    const one = (inserts.counts[kind] ?? 0) === 1;
    const [label, labels] = INSERT_KIND_LABELS[kind];
    return PARTIAL_INSERT_PHRASES[kind]?.[one ? 0 : 1] ?? (one ? `the ${label} as ${from}'s record keeps it` : `${labels} as ${from}'s record keeps them`);
  });
  return phrases.length > 0 ? appSentence(`Not word for word: ${phrases.join(", ")}.`) : undefined;
}

/** How much text moved, about 4 bytes a token: roughly, not a limit; the switch's dialog and its chat line say the same. */
export const movedTokensText = (movedBytes: number): AppText => appSentence(`~${Math.max(1, Math.round(movedBytes / 4000))}k tokens`);

/** The provider a member ran on at `at` (an ISO time): its provider then, as
 *  its switches left it (providerHistory), so a reply keeps the provider
 *  that wrote it. */
export function memberProviderAt(
  member: Pick<ChatParticipant, "kind" | "hostLabel" | "providerHistory">,
  at: string
): Pick<ChatParticipant, "kind" | "hostLabel"> {
  const span = member.providerHistory?.find((item) => at < item.until);
  return span ? { kind: span.kind, hostLabel: span.hostLabel } : { kind: member.kind, hostLabel: member.hostLabel };
}
