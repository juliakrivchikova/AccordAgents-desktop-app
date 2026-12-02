import { constants } from "node:fs";
import { open, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  AGENT_ENVIRONMENT_SAVED_VALUE_MAX_CHARS, agentEnvironmentNameChangesHowProgramsStart, assertAgentEnvironmentKeyAllowed
} from "../../../../shared/agentEnvironment";
import {
  environmentSaveReplaces, environmentSaveSummary, isChatEnvironmentSaveRequest, type ChatEnvironmentSaveRequest, type EnvironmentNameState,
  type EnvironmentSaveResult
} from "../../../../shared/environmentSave";
import { normalizeChatAgentMode, normalizeChatAgentPermissions, savesEnvironmentVariablesItself } from "../../../../shared/agentPermissions";
import { saveEnvironmentWithoutAskingOn } from "../../../../shared/newChatDefaults";
import type { ChatAppToolApproval, ChatParticipant, Conversation } from "../../../../shared/types";
import { APP_ENVIRONMENT_SAVE_TOOL } from "../../appMcp";
import { chatAppToolApprovals, newAppToolApproval, upsertAppToolApproval } from "../approvals/approvalRecords";
import { chatParticipants, participantForRun } from "../members/identity";
import { createChatMessage } from "../store/messages";
import type { ChatAppMcpActor } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";

/** Settings → Environment as a member's host reaches it: the computer keeps
 *  it; a machine sends a save there through the User's server. */
export interface ChatEnvironmentHost {
  /** A new name is saved; an existing or deleted one only with `replace`
   *  (the User approved it on a card), its state otherwise. */
  save(name: string, value: string, replace: boolean): Promise<EnvironmentSaveResult>;
  /** Where the name stands in Settings → Environment, as the computer that
   *  keeps it sees it (a machine asks it): for the card's words, and, before
   *  an approved save, to know the computer is there to take it. */
  state(name: string): Promise<EnvironmentNameState>;
}

const REASON_MAX_CHARS = 500;
/** Bytes read at most: the value limit in UTF-8, a little more for the
 *  newlines that are dropped. */
const READ_MAX_BYTES = AGENT_ENVIRONMENT_SAVED_VALUE_MAX_CHARS * 4 + 16;

/**
 * `app_environment_save`: a member puts a value its own command wrote into a
 * file into Settings → Environment, without the value ever passing through
 * its model (the User, 2026-12-01). A new name is saved at once while her
 * switch lets the member (savesNewVariablesWithoutCard, the User,
 * 2026-12-02); otherwise, and always for replacing a name that exists, one
 * she deleted, or one that changes how programs start or which account they
 * use, it asks the User on a card that shows the name only, and the file is
 * read again when she approves. The value is never in a tool result, a chat
 * message, a card, a debug log or the server's feed: only the name is.
 */
export class EnvironmentSaves {
  environmentHost?: ChatEnvironmentHost;

  constructor(
    private readonly chat: Pick<ChatModules, "host" | "store">,
    private readonly deps: Pick<ChatDependencies, "debugLogs" | "settings">
  ) {}

  /** Whether a member saves a new variable without a card: while the User's
   *  switch (Settings → General → New chats → Save environment variables
   *  without asking) is on, in every chat, any member (the main session too)
   *  whose mode runs commands without asking her, as it runs now (a member
   *  the main session made: never beyond it). A machine reads the switch as
   *  the computer last published it. */
  async savesNewVariablesWithoutCard(conversation: Conversation, member: ChatParticipant): Promise<boolean> {
    const running = participantForRun(conversation, member);
    return savesEnvironmentVariablesItself(normalizeChatAgentMode(running.agentMode), normalizeChatAgentPermissions(running.permissions)) &&
      saveEnvironmentWithoutAskingOn((await this.deps.settings.getPublicSettings()).newChatDefaults);
  }

  setEnvironmentHost(host: ChatEnvironmentHost | undefined): void {
    this.environmentHost = host;
  }

  async environmentToolFromApp(actor: ChatAppMcpActor, rawRequest: unknown): Promise<Record<string, unknown>> {
    const host = this.requireHost();
    await this.chat.store.waitForQueuedSave(actor.conversationId);
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    const requester = chatParticipants(conversation).find((participant) => participant.id === actor.participantId);
    if (!requester) throw new Error("The requesting member is no longer in this chat.");
    this.chat.host.assertOwnsParticipant(requester);
    const input = parseRequest(rawRequest);
    const file = await resolveValueFile(input.fromFile, conversation.repoPath);
    const changesHowProgramsStart = agentEnvironmentNameChangesHowProgramsStart(input.name);
    let state: EnvironmentNameState;
    if (!changesHowProgramsStart && await this.savesNewVariablesWithoutCard(conversation, requester)) {
      const value = await readValueFile(file, conversation.repoPath);
      const result = await host.save(input.name, value, false);
      if (result === "saved" || result === "replaced") {
        await this.saved(conversation, requester, input.name, file, input.deleteFile === true, result);
        return { ok: true, status: "saved", name: input.name, summary: `Saved ${input.name} to Settings → Environment. Members get it when their next turn starts; a scheduled task gets it at each run when it names it in environmentNames.` };
      }
      state = result;
    } else {
      // Asked on a card: the file is checked now too, so the member hears at
      // once what is wrong with it; its value is read again when the User
      // approves.
      await readValueFile(file, conversation.repoPath);
      state = await host.state(input.name);
    }
    const request: ChatEnvironmentSaveRequest = {
      kind: "environment-save",
      name: input.name,
      fromFile: file,
      ...(input.deleteFile ? { deleteFile: true } : {}),
      state,
      changesHowProgramsStart,
      ...(input.reason ? { reason: input.reason } : {})
    };
    const summary = environmentSaveSummary(request);
    let approval!: ChatAppToolApproval;
    await this.chat.store.withChatMutation(conversation, async () => {
      approval = newAppToolApproval(conversation, requester, APP_ENVIRONMENT_SAVE_TOOL, "permissions.request", request, summary, "pending");
      upsertAppToolApproval(conversation, approval);
      // An older card of this member for the same name asked about a file
      // it no longer means.
      for (const older of chatAppToolApprovals(conversation)) {
        if (older.id === approval.id || older.status !== "pending" || older.toolName !== APP_ENVIRONMENT_SAVE_TOOL ||
          older.requesterParticipantId !== requester.id || !isChatEnvironmentSaveRequest(older.request) || older.request.name !== input.name) continue;
        upsertAppToolApproval(conversation, { ...older, status: "cancelled", error: "Replaced by a newer request.", updatedAt: new Date().toISOString() });
      }
      conversation.messages.push(createChatMessage("system", `Settings → Environment approval needed from @${requester.handle}: ${summary}.`, undefined, {
        threadId: "system"
      }));
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
    });
    return {
      ok: true,
      status: "pending_user_approval",
      approvalId: approval.id,
      name: input.name,
      summary,
      note: "The User decides on a card that shows the name only. The app reads the file again when she approves: keep it until then."
    };
  }

  /** What an approved card needs before anything is claimed: its value,
   *  read now from its file (nothing kept it while the card waited), and
   *  where the name stands now, which also tells that the computer keeping
   *  Settings → Environment is there to take it (a machine asks it). Throws,
   *  and the card stays pending, when the file is gone or no longer
   *  readable, the computer cannot be reached, or a card that said Save
   *  would now replace a value saved since it was asked. */
  async prepareApproved(conversation: Conversation, request: ChatEnvironmentSaveRequest): Promise<{ value: string; state: EnvironmentNameState }> {
    const host = this.requireHost();
    assertAgentEnvironmentKeyAllowed(request.name);
    const value = await readValueFile(await resolveValueFile(request.fromFile, conversation.repoPath), conversation.repoPath);
    const state = await host.state(request.name);
    // A card that did not say it replaces never replaces: the name was saved
    // since it was asked (another member's card, the Environment page).
    if (!environmentSaveReplaces(request) && environmentSaveReplaces({ state })) {
      throw new Error(`${request.name} was saved to Settings → Environment after this card was asked, so approving it would replace that value. Decline this card; the member can ask again to replace it.`);
    }
    return { value, state };
  }

  /** Saves an approved card's value, replacing what is there (a variable
   *  that was off until a new value is saved is on again, as after a save on
   *  the page); the line the chat shows. */
  async saveApproved(conversation: Conversation, approval: ChatAppToolApproval, request: ChatEnvironmentSaveRequest, prepared: { value: string; state: EnvironmentNameState }): Promise<string> {
    const result = await this.requireHost().save(request.name, prepared.value, true);
    if (request.deleteFile) await deleteValueFile(request.fromFile, conversation.repoPath, this.deps);
    const asked = `as @${approval.requesterHandle} asked`;
    if (result !== "replaced") return `Saved ${request.name} to Settings → Environment, ${asked}.`;
    return prepared.state === "switched-off"
      ? `Replaced ${request.name} in Settings → Environment, ${asked}; it is on again.`
      : `Replaced ${request.name} in Settings → Environment, ${asked}.`;
  }

  private requireHost(): ChatEnvironmentHost {
    if (!this.environmentHost) throw new Error("Saving into Settings → Environment is not available on this host yet.");
    return this.environmentHost;
  }

  private async saved(conversation: Conversation, requester: ChatParticipant, name: string, file: string, deleteFile: boolean, result: "saved" | "replaced"): Promise<void> {
    if (deleteFile) await deleteValueFile(file, conversation.repoPath, this.deps);
    await this.chat.store.withChatMutation(conversation, async () => {
      conversation.messages.push(createChatMessage("system", `@${requester.handle} ${result === "replaced" ? "replaced" : "saved"} ${name} ${result === "replaced" ? "in" : "to"} Settings → Environment.`, undefined, {
        threadId: "system"
      }));
      conversation.updatedAt = new Date().toISOString();
      await this.chat.store.saveConversation(conversation);
    });
  }
}

function parseRequest(raw: unknown): { name: string; fromFile: string; deleteFile?: boolean; reason?: string } {
  const request = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const name = assertAgentEnvironmentKeyAllowed(request.name);
  const fromFile = typeof request.fromFile === "string" ? request.fromFile.trim() : "";
  if (!fromFile) throw new Error("fromFile names the file that holds the value.");
  if (request.deleteFile !== undefined && typeof request.deleteFile !== "boolean") throw new Error("deleteFile is true or false.");
  const reason = typeof request.reason === "string" ? request.reason.trim().slice(0, REASON_MAX_CHARS) : undefined;
  return { name, fromFile, ...(request.deleteFile === true ? { deleteFile: true } : {}), ...(reason ? { reason } : {}) };
}

/** The folders a value file may be in: the chat's project folder on this
 *  host and the temporary folder, where a member's own command writes. */
async function allowedRoots(repoPath: string | undefined): Promise<string[]> {
  const candidates = [repoPath, tmpdir(), "/tmp"].filter((item): item is string => Boolean(item && item.trim()));
  const roots: string[] = [];
  for (const candidate of candidates) {
    const resolved = await realpath(candidate).catch(() => undefined);
    if (resolved && !roots.includes(resolved)) roots.push(resolved);
  }
  return roots;
}

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** The file, resolved (links followed) and checked: a regular file inside
 *  the project folder or the temporary folder. */
export async function resolveValueFile(fromFile: string, repoPath: string | undefined): Promise<string> {
  const named = path.isAbsolute(fromFile) ? fromFile : repoPath ? path.join(repoPath, fromFile) : "";
  if (!named) throw new Error("This chat has no project folder: name the file by its absolute path in the temporary folder.");
  let resolved: string;
  try {
    resolved = await realpath(named);
  } catch {
    throw new Error(`There is no file ${fromFile}.`);
  }
  const roots = await allowedRoots(repoPath);
  if (!roots.some((root) => inside(root, resolved))) {
    throw new Error("The file must be in your project folder or the temporary folder.");
  }
  return resolved;
}

/** Opened without following a link and without waiting for a writer (a
 *  pipe would hold the read forever). */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** The value: the file's text without trailing newlines, as a shell's
 *  `$(command)` gives it. Never logged, never returned to the member.
 *  Only a file the member's own command could have written for this: a
 *  regular file of this computer's user with no other name (a hard link
 *  would let a file outside the allowed folders through), still at the
 *  checked path once open. */
async function readValueFile(file: string, repoPath: string | undefined): Promise<string> {
  const handle = await open(file, OPEN_FLAGS).catch(() => {
    throw new Error("The file cannot be read.");
  });
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error("fromFile is not a regular file.");
    if (stats.nlink !== 1) throw new Error("The file has another name (a hard link): write the value into a new file.");
    if (typeof process.getuid === "function" && stats.uid !== process.getuid()) throw new Error("The file belongs to another user of this computer.");
    const named = await stat(file).catch(() => undefined);
    if (!named || named.ino !== stats.ino || named.dev !== stats.dev || await resolveValueFile(file, repoPath).catch(() => "") !== file) {
      throw new Error("The file changed while it was read: write the value into a new file.");
    }
    if (stats.size > READ_MAX_BYTES) throw new Error(`The value is longer than ${AGENT_ENVIRONMENT_SAVED_VALUE_MAX_CHARS} characters.`);
    const buffer = Buffer.alloc(stats.size);
    const { bytesRead } = await handle.read(buffer, 0, stats.size, 0);
    const value = buffer.subarray(0, bytesRead).toString("utf8").replace(/(\r?\n)+$/, "");
    if (!value) throw new Error("The file is empty: the command wrote no value.");
    if (value.includes("\u0000")) throw new Error("The value has a NUL character, which an environment variable cannot hold.");
    if (value.length > AGENT_ENVIRONMENT_SAVED_VALUE_MAX_CHARS) throw new Error(`The value is longer than ${AGENT_ENVIRONMENT_SAVED_VALUE_MAX_CHARS} characters.`);
    return value;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** Removes the value file once its value is saved; a file that is gone or
 *  outside the allowed folders now is left alone. */
async function deleteValueFile(file: string, repoPath: string | undefined, deps: Pick<ChatDependencies, "debugLogs">): Promise<void> {
  try {
    const resolved = await resolveValueFile(file, repoPath);
    await rm(resolved, { force: true });
  } catch (error) {
    void deps.debugLogs.write("chat.environment-save.delete-file-failed", { message: error instanceof Error ? error.message : String(error) });
  }
}
