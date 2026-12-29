import type { ChatProviderKind } from "./providers";
import type { ChatReasoningEffort } from "./members";

/**
 * A member's session as its CLI holds it now, in one neutral form that every
 * provider's adapter reads from and writes to (docs/design/provider-switch).
 * It carries exactly what the source CLI's model sees at this moment: after a
 * compaction, the compaction's result and what it kept, never what it pushed
 * out. Nothing is summarized or cut: a part the adapter cannot carry over
 * whole blocks the switch instead (SessionTransferBlock).
 */
export const SESSION_SNAPSHOT_FORMAT = "accord-session-snapshot/v1";

export type SessionSnapshotPart =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; dataBase64: string };

/** A reasoning item the source CLI keeps signed or encrypted. No other
 *  provider can read or take it (step 0), so it is kept only for a return to
 *  the provider that wrote it, as that provider wrote it. */
export interface SessionSnapshotReasoning {
  type: "reasoning";
  provider: ChatProviderKind;
  /** The added provider it ran through (Z.ai over Claude Code): signed by
   *  another backend than the CLI's own, so only that one takes it back.
   *  Set by the switch, which knows the member's binding. */
  hostId?: string;
  /** The CLI's own record of it, unchanged. */
  native: unknown;
}

export type SessionSnapshotItem =
  | {
      type: "message";
      role: "user" | "assistant";
      parts: SessionSnapshotPart[];
      /** The text a compaction left in the session in place of what it
       *  pushed out (Claude's compact summary): the model reads it as the
       *  source CLI put it. */
      compactionSummary?: true;
    }
  | {
      type: "tool_call";
      /** The source CLI's id of the call; results find their call by it. */
      id: string;
      name: string;
      /** The call's arguments exactly as the model wrote them: a JSON text
       *  for function tools, the raw text for a freeform tool. */
      arguments: string;
    }
  | {
      type: "tool_result";
      callId: string;
      isError?: true;
      content: SessionSnapshotPart[];
    }
  | SessionSnapshotReasoning;

export interface SessionSnapshotSource {
  kind: ChatProviderKind;
  hostId?: string;
  sessionId: string;
  model?: string;
  /** The source CLI's version as it reported it (`--version`). */
  cliVersion?: string;
}

export interface SessionSnapshot {
  format: typeof SESSION_SNAPSHOT_FORMAT;
  source: SessionSnapshotSource;
  items: SessionSnapshotItem[];
}

/** Why a session cannot move now: the switch does not start, and the menu says why. */
export type SessionTransferBlockCode =
  /** The source CLI's session is not on this device (or not where its CLI keeps it). */
  | "session-missing"
  /** A compaction left its result encrypted: what the model holds of the
   *  turns before it cannot be read (Codex). The User decided (2026-12-18):
   *  such a session does not switch. */
  | "compaction-encrypted"
  /** The source CLI compacted and has not yet written what it now holds
   *  (Antigravity until its next turn). */
  | "compaction-pending"
  /** The source CLI sends its model less than its record holds (Codex cuts
   *  long tool results in memory; Grok leaves pictures out of a request over
   *  its 50 MiB cap): exactly what the model holds cannot be read. */
  | "truncated-result"
  /** The conversation itself cannot be told from the record (a rollback, a
   *  compaction of an older form). A record or item of a kind the app does not
   *  know is no such thing: it is an insert (decisions-for-review.md item 37). */
  | "unsupported-item"
  /** The source CLI's record could not be read as its format is known. */
  | "unreadable"
  /** The session runs on another device: the switch is made on the device that holds it. */
  | "elsewhere"
  /** The member is working (a turn, a compaction, a restart, a move, background
   *  tasks): its CLI may still be writing the session. */
  | "busy";

export interface SessionTransferBlock {
  code: SessionTransferBlockCode;
  /** One short sentence for the log and the menu's reason; never session content. */
  detail?: string;
}

/**
 * The source CLI's own inserts into its session: parts it keeps in its own
 * form, which no other CLI has as they are (Claude Code's attachments and
 * loaded tools, Codex's web searches). The User decided (2026-12-18): a
 * session that cannot move strictly only because of them moves when the User
 * chooses to carry them as text or to leave them out (decisions-for-review.md
 * item 22). A part of a kind the app does not know goes the same way, as a
 * note (item 37).
 */
export type SessionInsertKind =
  /** Messages that reached the member while it was working (the User's, or another session's). */
  | "queued-message"
  /** Skills it used before a compaction, given again after it. */
  | "skill"
  /** Files the CLI read again for it after a compaction (or that the User named). */
  | "file"
  /** Tools it loaded on demand (a tool search's result). */
  | "loaded-tool"
  /** Notes the CLI added: a file changed on disk, a background task ended, a file read before a compaction, anything of a kind the app does not know. */
  | "note"
  /** Web searches it ran (Codex). */
  | "web-search"
  /** Messages exchanged with a subagent of its CLI (Codex). */
  | "agent-message"
  /** What no other CLI can open: a PDF, a sound, a picture its record does not hold. As text only what the record says about it. */
  | "attachment";

/** What the export does with the inserts: carry them as text (the words the
 *  source CLI's model got where its record proves them, else what its record
 *  keeps of them, marked so), or leave them out. Without a mode they stop the
 *  export. */
export type SessionInsertsMode = "text" | "drop";

export interface SessionInsertsSummary {
  /** Per kind, in units the User counts: messages, notes and searches one by
   *  one, skills, files and tools by name. */
  counts: Partial<Record<SessionInsertKind, number>>;
  /** Kinds present of which as text some go not word for word (the User,
   *  2026-12-19, decisions-for-review.md item 26): their words are not in the
   *  CLI's record of what it sent, or the record keeps less than its model
   *  got (a Codex web search's results, a Codex subagent's encrypted message). */
  approximate: SessionInsertKind[];
  /** A hash of the inserts found: a switch asked for on other inserts (the
   *  session changed while the User chose) is refused. */
  fingerprint: string;
}

/** A kind of record or item in a CLI's session the app does not know: where it
 *  stands and its name ("attachment.new_kind"), never what it holds. */
export interface SessionUnknownKind {
  kind: string;
  /** The CLI's version as the session's record names it; the installed one's where the record names none. */
  cliVersion?: string;
}

export type SessionExportResult =
  | { ok: true; snapshot: SessionSnapshot; inserts?: SessionInsertsSummary; unknownKinds?: SessionUnknownKind[] }
  | { ok: false; block: SessionTransferBlock };

/** Size of a snapshot as the target will be sent it, for the menu. */
/** A picture's size in pixels. */
export interface SessionPictureSize {
  width: number;
  height: number;
}

export interface SessionSnapshotMeasure {
  /** UTF-8 bytes of every text the model reads (messages, arguments, results). */
  textBytes: number;
  items: number;
  images: number;
  imageBytes: number;
  /** Each picture's size, undefined where it was not read. */
  imageSizes: Array<SessionPictureSize | undefined>;
  /** The media types of its pictures, each once. */
  imageTypes: string[];
  /** The longest single tool result, in UTF-8 bytes of its text. */
  longestToolResultBytes: number;
  /** UTF-8 bytes of the reasoning items' own records (kept only for the provider that wrote them). */
  reasoningBytes: number;
}

export interface ProviderSwitchTarget {
  kind: ChatProviderKind;
  /** The added provider (CliProviderHost) the member will run through; absent = the CLI's own sign-in. */
  hostId?: string;
  model: string;
  reasoningEffort?: ChatReasoningEffort;
}

/** What a target CLI and model can hold, as step 0 measured it. */
export interface ProviderSwitchTargetLimits {
  /** Tokens of context at which the target's CLI compacts on its own;
   *  undefined when not known, and then the model is not offered. */
  autoCompactTokens?: number;
  acceptsImages: boolean;
  /** The media types the target keeps as they are, when it drops the others (Grok) or writes them anew (Codex). */
  imageTypes?: readonly string[];
  /** The target leaves a session's pictures out once its request (the
   *  session's text and pictures as sent, its own part reserved) is bigger
   *  than this (Grok: 50 MiB less 1 MiB). */
  picturesDroppedAboveBytes?: number;
  /** A tool result longer than this (UTF-8 bytes) is cut by the target in what its model sees (Codex). */
  maxToolResultBytes?: number;
}

export type ProviderSwitchUnavailableReason =
  | "limit-unknown"
  | "too-large"
  | "images-not-accepted"
  | "images-too-large"
  | "result-too-long"
  /** The target CLI's own newest records show a format other than the one the app writes. */
  | "format-changed"
  /** The target cannot take a session yet (Codex through an added provider:
   *  its import would start the session on OpenAI). */
  | "target-unsupported"
  | SessionTransferBlockCode;

export interface ProviderSwitchVerdict {
  available: boolean;
  reason?: ProviderSwitchUnavailableReason;
  /** Upper bound of what the target will hold right after the move. */
  neededTokens: number;
  limitTokens?: number;
  /** The session's text as it goes, what the chat's line says moved (movedTokensText). */
  movedBytes?: number;
}

export interface ProviderSwitchTargetVerdict {
  target: ProviderSwitchTarget;
  /** The move with the session's inserts as they go without asking: none,
   *  or only loaded tools (as their names). With inserts to choose for, the
   *  one of the recommended choice (text, else leaving them out). */
  verdict: ProviderSwitchVerdict;
  /** With inserts to choose for: each choice's own verdict (the sizes differ). */
  byInserts?: Partial<Record<SessionInsertsMode, ProviderSwitchVerdict>>;
  /** The move continues the member's session from before its last move
   *  (it has had no turn since): no inserts to choose for. */
  restore?: true;
}

/** What a target would be: offered or not, and why (shared/providerSwitch.ts). */
export interface ChatProviderSwitchCheck {
  /** The member's binding as checked: a switch asked for on another is refused. */
  generation: number;
  /** Why its session cannot move at all now (it holds a part that cannot move whole, it runs elsewhere). */
  source?: SessionTransferBlock;
  /** The source CLI's inserts, when the User is to choose what happens to them. */
  inserts?: SessionInsertsSummary;
  verdicts: ProviderSwitchTargetVerdict[];
}

export interface CheckChatProviderSwitchRequest {
  conversationId: string;
  participantId: string;
  targets: ProviderSwitchTarget[];
}

export interface SwitchChatParticipantProviderRequest {
  conversationId: string;
  participantId: string;
  /** One per User's choice: a lost answer is read again by it, never redone. */
  operationId: string;
  /** The generation the menu checked (ChatProviderSwitchCheck.generation). */
  expectedGeneration: number;
  target: ProviderSwitchTarget;
  /** The User's choice for the session's inserts (ChatProviderSwitchCheck.inserts), with their fingerprint as shown. */
  inserts?: { mode: SessionInsertsMode; fingerprint: string };
}
