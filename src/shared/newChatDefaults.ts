// How a new chat starts (Settings → General → New chats; the User,
// 2026-11-22: "для нового режима — это просто должна быть секция в settings
// с дефолтными значениями провайдера, модели и вещей типа этой"). The
// provider is `AppSettings.assistantProviderKind`; the rest is here. The
// same values start a chat made on the computer and one made from the phone
// (the computer's New chat offer carries them in its main session), and the
// New chat screen's controls start from them; a choice there is that chat's
// only. Fork to new chat does not use them: the fork keeps the member's own.
// Existing chats keep their own settings.

import { chatAccessModeSet, currentChatAccessId } from "./chatAccessModes";
import { runsOnThisComputerOnly } from "./chatParticipantHome";
import { isChatProviderKind } from "./chatProviders";
import { normalizeChatReasoningEffort } from "./reasoningEffort";
import type {
  ChatAgentPermissions,
  ChatParticipantRequestPermission,
  ChatProviderKind,
  ChatReasoningEffort,
  NewChatDefaults,
  NewChatDefaultsUpdate,
  SubagentProviderEntry
} from "./types";

export type { NewChatDefaults, NewChatDefaultsUpdate };

const VALUE_MAX_LENGTH = 256;

function shortText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text && text.length <= VALUE_MAX_LENGTH ? text : undefined;
}

/** A mode id the CLI has (its current name for one renamed since). */
function accessFor(kind: ChatProviderKind | undefined, value: unknown): string | undefined {
  if (!kind) return undefined;
  const id = currentChatAccessId(kind, shortText(value));
  return id && chatAccessModeSet(kind).options.some((option) => option.id === id) ? id : undefined;
}

/** What is stored, as Settings reads it: anything missing or invalid is the
 *  CLI's own; compaction without asking unless turned off, scheduled tasks
 *  and Environment saves without asking and Accords from any member only
 *  once turned on. */
export function normalizeNewChatDefaults(value: unknown): NewChatDefaults {
  const record = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const kind = isChatProviderKind(record.kind) ? record.kind : undefined;
  const model = kind ? shortText(record.model) : undefined;
  const reasoningEffort = kind ? normalizeChatReasoningEffort(record.reasoningEffort, kind) : undefined;
  const access = accessFor(kind, record.access);
  const homeMachineId = shortText(record.homeMachineId);
  return {
    ...(kind && (model || reasoningEffort || access) ? { kind } : {}),
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(access ? { access } : {}),
    ...(homeMachineId ? { homeMachineId } : {}),
    compactWithoutAsking: record.compactWithoutAsking !== false,
    ...(record.scheduleWithoutAsking === true ? { scheduleWithoutAsking: true as const } : {}),
    ...(record.saveEnvironmentWithoutAsking === true ? { saveEnvironmentWithoutAsking: true as const } : {}),
    ...(record.accordFromAnySession === true ? { accordFromAnySession: true as const } : {})
  };
}

/** The defaults with a change from Settings applied. Model, effort and mode
 *  for another CLI than the stored ones start from that CLI's own. */
export function applyNewChatDefaultsUpdate(current: unknown, update: NewChatDefaultsUpdate): NewChatDefaults {
  const base = normalizeNewChatDefaults(current);
  const touchesCli = update.model !== undefined || update.reasoningEffort !== undefined || update.access !== undefined;
  const kind = touchesCli ? update.kind ?? base.kind : base.kind;
  const sameCli = !touchesCli || (kind !== undefined && kind === base.kind);
  const next: Record<string, unknown> = {
    kind,
    model: sameCli ? base.model : undefined,
    reasoningEffort: sameCli ? base.reasoningEffort : undefined,
    access: sameCli ? base.access : undefined,
    homeMachineId: base.homeMachineId,
    compactWithoutAsking: base.compactWithoutAsking,
    scheduleWithoutAsking: base.scheduleWithoutAsking,
    saveEnvironmentWithoutAsking: base.saveEnvironmentWithoutAsking,
    accordFromAnySession: base.accordFromAnySession
  };
  for (const key of ["model", "reasoningEffort", "access", "homeMachineId"] as const) {
    const value = update[key];
    if (value !== undefined) next[key] = value ?? undefined;
  }
  if (typeof update.compactWithoutAsking === "boolean") next.compactWithoutAsking = update.compactWithoutAsking;
  if (typeof update.scheduleWithoutAsking === "boolean") next.scheduleWithoutAsking = update.scheduleWithoutAsking;
  if (typeof update.saveEnvironmentWithoutAsking === "boolean") next.saveEnvironmentWithoutAsking = update.saveEnvironmentWithoutAsking;
  if (typeof update.accordFromAnySession === "boolean") next.accordFromAnySession = update.accordFromAnySession;
  return normalizeNewChatDefaults(next);
}

/** The defaults with the CLI's model, effort and mode dropped: the provider
 *  changed, so they go back to that CLI's own (where it runs, compaction,
 *  scheduled tasks, Environment saves and Accords stay). */
export function newChatDefaultsForProvider(current: unknown): NewChatDefaults {
  const { homeMachineId, compactWithoutAsking, scheduleWithoutAsking, saveEnvironmentWithoutAsking, accordFromAnySession } = normalizeNewChatDefaults(current);
  return {
    ...(homeMachineId ? { homeMachineId } : {}),
    compactWithoutAsking,
    ...(scheduleWithoutAsking ? { scheduleWithoutAsking } : {}),
    ...(saveEnvironmentWithoutAsking ? { saveEnvironmentWithoutAsking } : {}),
    ...(accordFromAnySession ? { accordFromAnySession } : {})
  };
}

/** Settings → General → New chats → "Any agent can start an Accord", as it
 *  is now: every member of every chat starts one with app_chat_start_accord,
 *  not only the main session (the User, 2026-11-26). Off unless turned on. */
export function accordFromAnySessionOn(defaults: unknown): boolean {
  return normalizeNewChatDefaults(defaults).accordFromAnySession === true;
}

/** Settings → General → New chats → "Manage scheduled tasks without asking",
 *  as it is now. Off unless turned on. */
export function scheduleWithoutAskingOn(defaults: unknown): boolean {
  return normalizeNewChatDefaults(defaults).scheduleWithoutAsking === true;
}

/** Settings → General → New chats → "Save environment variables without
 *  asking", as it is now (the User, 2026-12-02): a member in a mode that runs
 *  commands without asking saves a new variable into Settings → Environment
 *  without a card. Off unless turned on. */
export function saveEnvironmentWithoutAskingOn(defaults: unknown): boolean {
  return normalizeNewChatDefaults(defaults).saveEnvironmentWithoutAsking === true;
}

/** The main session's right to compact its context without a card. */
export function newChatCompactionPermission(defaults: Pick<NewChatDefaults, "compactWithoutAsking"> | undefined): ChatParticipantRequestPermission {
  return defaults?.compactWithoutAsking === false ? "ask" : "allow";
}

/** Settings → General → New chats → "Compact without asking", as it is now:
 *  on unless turned off. */
export function compactWithoutAskingOn(defaults: unknown): boolean {
  return normalizeNewChatDefaults(defaults).compactWithoutAsking;
}

/**
 * A member's compaction right as it runs now: the User's switch decides it
 * in every chat at once (the User, 2026-12-03), as a CLI's permission mode
 * does, and two answers of hers about one member in one chat stand over it,
 * as a CLI's own allow and deny rules stand over its mode. Deny (Not now
 * with "Don't ask again in this chat", or Deny in its settings) always
 * refuses. Compact with "Don't ask again in this chat" on its own card
 * (`allowedOnHerCard`, compactsByHerAnswer) lets it compact without a card
 * with the switch off too. Otherwise: on, without asking; off, on a card.
 * `asItRuns` is the member's stored right as it runs (participantForRun:
 * a member the main session made, never above it).
 */
export function compactionRightNow(
  asItRuns: ChatParticipantRequestPermission,
  switchOn: boolean,
  allowedOnHerCard: boolean
): ChatParticipantRequestPermission {
  if (asItRuns === "deny") return "deny";
  if (switchOn) return "allow";
  return allowedOnHerCard && asItRuns === "allow" ? "allow" : "ask";
}

/** What a new chat's main session starts with on this provider: the model,
 *  effort and mode chosen for its CLI (never for an added provider, nor for
 *  another CLI: those start from their own), where it runs (a machine that
 *  is still set up; none: this computer; an added provider always here: its
 *  key is this computer's, members on one run on this computer only), its
 *  compaction right and whether it manages scheduled tasks without a card. */
export interface NewChatMainSessionStart {
  model?: string;
  reasoningEffort?: ChatReasoningEffort;
  access?: string;
  homeMachineId?: string;
  requestCompaction: ChatParticipantRequestPermission;
  scheduleWithoutAsking?: true;
}

/** The main session's rights with the ones Settings → General → New chats
 *  gives it: compaction, and scheduled tasks only when it says so. */
export function withNewChatRights(
  permissions: ChatAgentPermissions,
  start: Pick<NewChatMainSessionStart, "requestCompaction" | "scheduleWithoutAsking">
): ChatAgentPermissions {
  const { scheduleWithoutAsking: _other, ...rest } = permissions;
  return {
    ...rest,
    requestCompaction: start.requestCompaction,
    ...(start.scheduleWithoutAsking ? { scheduleWithoutAsking: true as const } : {})
  };
}

export function newChatMainSessionStart(
  defaults: unknown,
  provider: { kind: ChatProviderKind; hostId?: string },
  /** The machines set up now; a default machine no longer among them is
   *  this computer. Unknown (undefined): kept as stored. */
  machineIds?: ReadonlyArray<string>,
  /** Per-CLI defaults (Settings → General → Agents): model, effort and mode
   *  for any CLI a new chat starts on, taking precedence over legacy
   *  single-provider fields on NewChatDefaults. */
  cliDefaults?: ReadonlyArray<SubagentProviderEntry>
): NewChatMainSessionStart {
  const normalized = normalizeNewChatDefaults(defaults);
  const cliEntry = !provider.hostId ? cliDefaults?.find((entry) => entry.kind === provider.kind) : undefined;
  const ownLegacy = !provider.hostId && normalized.kind === provider.kind ? normalized : undefined;
  const model = cliEntry?.model ?? ownLegacy?.model;
  const sameOrNoModel = !cliEntry?.model || cliEntry.model === ownLegacy?.model;
  const reasoningEffort = cliEntry?.reasoningEffort ?? (sameOrNoModel ? ownLegacy?.reasoningEffort : undefined);
  const access = accessFor(provider.kind, cliEntry?.access) ?? ownLegacy?.access;
  const homeMachineId = !runsOnThisComputerOnly(provider) && normalized.homeMachineId && (!machineIds || machineIds.includes(normalized.homeMachineId))
    ? normalized.homeMachineId
    : undefined;
  return {
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(access ? { access } : {}),
    ...(homeMachineId ? { homeMachineId } : {}),
    requestCompaction: newChatCompactionPermission(normalized),
    ...(normalized.scheduleWithoutAsking ? { scheduleWithoutAsking: true as const } : {})
  };
}
