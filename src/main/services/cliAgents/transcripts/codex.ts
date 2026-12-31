import { rm } from "node:fs/promises";
import { SESSION_SNAPSHOT_FORMAT, type SessionExportResult } from "../../../../shared/types";
import { codexHome } from "../../cliImport/codexAppProjects";
import { resolveCommandPath } from "../../command";
import { withCodexAppServerOneOff, type CodexAppServerOneOff } from "../codex/appServerOneOff";
import { asRecord, delay, stringField } from "../runs/records";
import { codexInjectItems, codexSnapshotItems } from "./codexItems";
import { codexBlock, codexModelHistory, findCodexRollout, readCodexRolloutLines, type JsonRecord } from "./codexRollout";
import { codexCutsOutput, codexToolResultPolicy } from "./codexTruncation";
import type { TranscriptAdapter, TranscriptExportInput, TranscriptImportInput, TranscriptImportResult, TranscriptLocation } from "./types";

export {
  CODEX_TOOL_RESULT_MEMORY_LIMIT_BYTES,
  CODEX_UNKNOWN_MODEL_TOOL_RESULT_MEMORY_LIMIT_BYTES
} from "./codexTruncation";

/** The pictures Codex 0.177.4 keeps byte for byte when they are injected. It
 *  writes a GIF as a PNG of its own: the session read back would not match. */
export const CODEX_PICTURE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp"];

const CODEX_EXECUTABLE = "codex";
const IMPORT_TIMEOUT_MS = 120_000;
const DISCARD_TIMEOUT_MS = 60_000;
const PERSIST_ATTEMPTS = 25;
const PERSIST_RETRY_MS = 200;

/**
 * Codex's session is its thread's rollout; a session comes into Codex through
 * its app-server's own `thread/inject_items`, into a new thread and with no
 * turn (docs/design/provider-switch/step0-codex.md, probes/codex/). Added
 * providers run on the same Codex, so they share this adapter.
 *
 * Codex keeps no error flag on a tool result (a failure is only its text): a
 * switch's check of an import into Codex ignores that flag.
 */
export const codexTranscriptAdapter: TranscriptAdapter = {
  kind: "codex-cli",
  exportSession: exportCodexSession,
  importSession: importCodexSession,
  discardSession: discardCodexSession
};

async function exportCodexSession(input: TranscriptExportInput): Promise<SessionExportResult> {
  const file = await findCodexRollout(input.env, input.sessionId);
  if (!file) {
    return codexBlock("session-missing", "The Codex thread's record is not on this device.");
  }
  const lines = await readCodexRolloutLines(file);
  if (!lines) {
    return codexBlock("unreadable", "The Codex thread's record could not be read.");
  }
  const history = codexModelHistory(lines);
  if (!history.ok) {
    return history;
  }
  const policy = await codexToolResultPolicy(codexHome(input.env), history.model);
  const mapped = codexSnapshotItems(history.entries, policy, input.inserts, history.cliVersion);
  if (!mapped.ok) {
    return mapped;
  }
  return {
    ok: true,
    snapshot: {
      format: SESSION_SNAPSHOT_FORMAT,
      source: {
        kind: "codex-cli",
        sessionId: input.sessionId,
        ...(history.model ? { model: history.model } : {}),
        ...(input.cliVersion ? { cliVersion: input.cliVersion } : {})
      },
      items: mapped.items
    },
    ...(mapped.inserts ? { inserts: mapped.inserts } : {}),
    ...(mapped.unknownKinds ? { unknownKinds: mapped.unknownKinds } : {})
  };
}

/**
 * A new thread, then the items, with no turn: no model call and no tool runs.
 * Returns once Codex's rollout holds every item, so the member's next turn
 * resumes all of it; a thread that did not take them is deleted.
 */
async function importCodexSession(input: TranscriptImportInput): Promise<TranscriptImportResult> {
  if (input.snapshot.format !== SESSION_SNAPSHOT_FORMAT) {
    throw new Error("The session snapshot is of a format Codex's import does not know.");
  }
  const items = codexInjectItems(input.snapshot.items);
  if (items.length === 0) throw new Error("The session holds nothing for Codex to take.");
  const executable = input.executable ?? await resolveCommandPath(CODEX_EXECUTABLE, input.env);
  const launch = { executable, env: input.env, purpose: "session import", timeoutMs: IMPORT_TIMEOUT_MS };
  return await withCodexAppServerOneOff(launch, async (server) => {
    const started = asRecord(await server.request("thread/start", threadStartParams(input)));
    const thread = asRecord(started?.thread);
    const threadId = thread ? stringField(thread, "id") : undefined;
    if (!started || !thread || !threadId) {
      throw new Error("codex app-server started no thread");
    }
    try {
      const policy = await codexToolResultPolicy(codexHome(input.env), stringField(started, "model"));
      if (items.some((item) => "output" in item && codexCutsOutput(item.output, policy))) {
        throw new Error("Codex would hold a tool result of this session cut short.");
      }
      await server.request("thread/inject_items", { threadId, items });
      await waitForImportedHistory(input, threadId, input.snapshot.items.length);
    } catch (error) {
      await deleteThread(server, threadId);
      throw error;
    }
    return { sessionId: threadId };
  });
}

/** The params AccordAgents starts a member's thread with
 *  (appServerParams.ts), at the narrowest access: the member's own resume
 *  sets its mode, sandbox and instructions. */
function threadStartParams(input: TranscriptImportInput): JsonRecord {
  return {
    model: input.model ?? null,
    cwd: input.cwd,
    approvalPolicy: "never",
    approvalsReviewer: null,
    sandbox: "read-only",
    config: { web_search: "disabled" },
    developerInstructions: null,
    ephemeral: false,
    experimentalRawEvents: false,
    persistExtendedHistory: false
  };
}

/** Codex 0.177.4 writes injected items to the rollout before it answers
 *  `thread/inject_items`; read back until the rollout holds them all. */
async function waitForImportedHistory(input: TranscriptImportInput, threadId: string, expectedItems: number): Promise<void> {
  for (let attempt = 0; attempt < PERSIST_ATTEMPTS; attempt += 1) {
    const exported = await exportCodexSession({ sessionId: threadId, cwd: input.cwd, env: input.env });
    if (!exported.ok && exported.block.code !== "session-missing") {
      throw new Error(`The imported Codex thread cannot be read back: ${exported.block.code}`);
    }
    if (exported.ok && exported.snapshot.items.length === expectedItems) {
      return;
    }
    await delay(PERSIST_RETRY_MS);
  }
  throw new Error("Codex did not write the imported items to its thread.");
}

/** Through Codex's own `thread/delete` (its index and its rollout); the file
 *  itself when Codex cannot be asked. Codex is found on the PATH of the
 *  environment given, the member's turns' own (providerSwitch.ts runEnvOf). */
async function discardCodexSession(location: TranscriptLocation): Promise<void> {
  if (!(await findCodexRollout(location.env, location.sessionId))) return;
  await resolveCommandPath(CODEX_EXECUTABLE, location.env)
    .then((executable) => withCodexAppServerOneOff({ executable, env: location.env, purpose: "session discard", timeoutMs: DISCARD_TIMEOUT_MS },
      (server) => deleteThread(server, location.sessionId)))
    .catch(() => undefined);
  const left = await findCodexRollout(location.env, location.sessionId);
  if (left) await rm(left, { force: true });
}

async function deleteThread(server: CodexAppServerOneOff, threadId: string): Promise<void> {
  await server.request("thread/delete", { threadId }).catch(() => undefined);
}
