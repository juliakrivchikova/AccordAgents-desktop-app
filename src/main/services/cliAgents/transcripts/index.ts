import type { SnapshotImportDifferences } from "../../../../shared/sessionSnapshot";
import type { ChatProviderKind } from "../../../../shared/types";
import { agyTranscriptAdapter, createAgyTranscriptAdapter } from "./agy";
import { claudeTranscriptAdapter } from "./claude";
import { codexTranscriptAdapter } from "./codex";
import { grokTranscriptAdapter } from "./grok";
import type { TranscriptAdapter } from "./types";

export type { TranscriptAdapter, TranscriptExportInput, TranscriptImportInput, TranscriptImportResult, TranscriptLocation } from "./types";

const ADAPTERS: Record<ChatProviderKind, TranscriptAdapter> = {
  "claude-code": claudeTranscriptAdapter,
  "codex-cli": codexTranscriptAdapter,
  "gemini-cli": agyTranscriptAdapter,
  "grok-cli": grokTranscriptAdapter
};

export function transcriptAdapterFor(kind: ChatProviderKind): TranscriptAdapter {
  return ADAPTERS[kind];
}

/** The sqlite3 the app runs (its bundled one on Windows): Antigravity keeps its sessions in SQLite. */
export function useSqliteExecutableForTranscripts(executable: string): void {
  ADAPTERS["gemini-cli"] = createAgyTranscriptAdapter({ sqliteExecutable: executable });
}

/** What each CLI's record makes differ from the snapshot it was given, losing nothing (step 0): the import check allows these. */
const IMPORT_DIFFERENCES: Record<ChatProviderKind, SnapshotImportDifferences> = {
  "claude-code": { argumentsAsJson: true },
  "codex-cli": { resultErrorFlag: true, compactionSummaryFlag: true },
  "gemini-cli": { parallelResultOrder: true, joinedTextParts: true, argumentsAsJson: true, compactionSummaryFlag: true },
  "grok-cli": { resultErrorFlag: true, joinedTextParts: true }
};

export function importDifferences(kind: ChatProviderKind): SnapshotImportDifferences {
  return IMPORT_DIFFERENCES[kind];
}

/** Codex pins a thread to the backend it was made on, and its import runs
 *  without the member's added-provider settings: such a target would run on
 *  OpenAI. */
export function importSupported(kind: ChatProviderKind, hostId: string | undefined): boolean {
  return !(kind === "codex-cli" && hostId);
}

/** Codex takes history through its app-server's own call (thread/inject_items);
 *  the others only through their session files, written for the CLI versions
 *  those were checked against (decisions-for-review.md item 6). */
export function importNeedsVerifiedVersion(kind: ChatProviderKind): boolean {
  return kind !== "codex-cli";
}

/** The bare version a CLI's `--version` names ("2.1.337 (Claude Code)", "codex-cli 0.177.4"). */
export function bareCliVersion(reported: string | undefined): string | undefined {
  return reported?.match(/\d+\.\d+\.\d+/)?.[0];
}
