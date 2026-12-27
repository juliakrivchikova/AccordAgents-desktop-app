import { normalizeAutoChatTitle, normalizeManualChatTitle } from "./chatTitles";
import type { CliStartDefaults } from "./cliStartDefaults";
import { applyChatAccessOptionById, selectedChatAccessOption } from "./chatAccessModes";
import { runsOnThisComputerOnly } from "./chatParticipantHome";
import { DEFAULT_CHAT_VIEW, MAIN_SESSION_ROLE_ID, isChatViewMode, mainSessionMemberOf } from "./mainSession";
import type {
  ChatParticipant,
  ChatParticipantConfig,
  ChatProviderKind,
  ChatReasoningEffort,
  ChatViewMode,
  CliProviderHostVendor,
  ConversationMetadata,
  ConversationSummary,
  ProviderModelCatalog,
  ProviderReasoningEffortOption
} from "./types";

/**
 * How a new chat is made, the same on the computer and on the phone (the
 * User, 2026-10-29: the phone's New chat is the computer's). The computer
 * prepares each member as it would add it (HubNewChatOptions); the phone puts
 * the chat together with these rules, which copy the computer's own (named at
 * each), and both use the intro, the title, the usage order and the projects.
 */

/** The system message a new chat starts with. */
export function newChatIntro(handles: string[]): string {
  return ["Chat started.", "Members:", "- User", ...handles.map((handle) => `- @${handle}`)].join("\n");
}

/** A new chat's title, from its first message (or its first picture/file). */
export function newChatTitle(firstMessage: string, firstAttachmentName?: string, isImage = true): string {
  if (firstMessage) return normalizeAutoChatTitle(firstMessage);
  const filename = firstAttachmentName?.trim();
  const prefix = isImage ? "Image" : "File";
  return normalizeManualChatTitle(filename ? `${prefix}: ${filename}` : `${prefix} chat`);
}

export interface ParticipantConfigUsage {
  byConfigId: Map<string, number>;
  byFallbackKey: Map<string, number>;
}

/** How often each saved member was in a chat: the New chat screen offers the
 *  most used first. */
export function participantConfigUsage(summaries: ConversationSummary[]): ParticipantConfigUsage {
  const byConfigId = new Map<string, number>();
  const byFallbackKey = new Map<string, number>();
  for (const summary of summaries) {
    if (summary.kind !== "chat" || !summary.chatParticipants) continue;
    for (const participant of summary.chatParticipants) {
      const participantConfigId = participant.participantConfigId?.trim();
      if (participantConfigId) {
        byConfigId.set(participantConfigId, (byConfigId.get(participantConfigId) ?? 0) + 1);
        continue;
      }
      const fallbackKey = participantFallbackKey(participant);
      byFallbackKey.set(fallbackKey, (byFallbackKey.get(fallbackKey) ?? 0) + 1);
    }
  }
  return { byConfigId, byFallbackKey };
}

export function participantConfigUsageCount(config: Pick<ChatParticipantConfig, "id" | "handle" | "kind">, usage: ParticipantConfigUsage): number {
  return (usage.byConfigId.get(config.id) ?? 0) + (usage.byFallbackKey.get(participantFallbackKey(config)) ?? 0);
}

/** Items in the New chat screen's order: most used first, ties as given. */
export function orderByParticipantUsage<T>(items: T[], configOf: (item: T) => Pick<ChatParticipantConfig, "id" | "handle" | "kind">, summaries: ConversationSummary[]): T[] {
  if (items.length <= 1 || summaries.length === 0) return items;
  const usage = participantConfigUsage(summaries);
  return items
    .map((item, index) => ({ item, index, count: participantConfigUsageCount(configOf(item), usage) }))
    .sort((left, right) => (right.count - left.count) || (left.index - right.index))
    .map(({ item }) => item);
}

function participantFallbackKey(participant: Pick<ChatParticipantConfig, "handle" | "kind">): string {
  return `${participant.kind}:${participant.handle.trim().replace(/^@/, "").toLowerCase()}`;
}

/** A project's folder, as the computer's sidebar groups chats by it. */
/** Why a folder's branch cannot be switched now: a chat working there would
 *  find its files changed under it. Main checks the same before it switches. */
export const FOLDER_BUSY_REASON = "A chat is working in this folder: switch the branch when it finishes.";

export function folderBusy(summaries: ReadonlyArray<{ repoPath?: string; running?: boolean; replyPending?: boolean }>, repoPath: string | undefined): boolean {
  const folder = normalizeProjectPath(repoPath);
  return Boolean(folder) && summaries.some((summary) => (summary.running || summary.replyPending) && normalizeProjectPath(summary.repoPath) === folder);
}

export function normalizeProjectPath(repoPath: string | undefined): string | undefined {
  const trimmed = repoPath?.trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.replace(/[\\/]+$/g, "");
  return normalized || trimmed;
}

export function projectLabelForPath(repoPath: string): string {
  const parts = repoPath.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? repoPath;
}

/** A path the way the User reads it: the home folder as `~`. */
export function homeRelativePath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
}

function timeValue(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * The computer's projects for a new chat: the folders its chats are in (not
 * archived), newest first; and the folder its New chat starts in when no chat
 * is open: the one last chosen, or the newest chat's that has one.
 */
export function newChatProjects(summaries: ConversationSummary[], lastRepoPath: string | undefined): {
  projects: Array<{ path: string; label: string }>;
  defaultProject?: string;
} {
  const byPath = new Map<string, { path: string; label: string; at: number }>();
  let newest: { path: string; at: number } | undefined;
  for (const summary of summaries) {
    const path = normalizeProjectPath(summary.repoPath);
    if (!path) continue;
    const at = timeValue(summary.updatedAt);
    if (!newest || at > newest.at) newest = { path, at };
    if (summary.archived) continue;
    const known = byPath.get(path);
    if (known) known.at = Math.max(known.at, at);
    else byPath.set(path, { path, label: projectLabelForPath(path), at });
  }
  const projects = [...byPath.values()].sort((left, right) => (right.at - left.at) || left.label.localeCompare(right.label))
    .map(({ path, label }) => ({ path, label }));
  const defaultProject = normalizeProjectPath(lastRepoPath) ?? newest?.path;
  return defaultProject ? { projects, defaultProject } : { projects };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A saved member offered for a new chat, as the computer would add it (in
 *  the order of the computer's saved members). */
export interface NewChatMemberOption {
  configId: string;
  participant: ChatParticipant;
  /** In how many chats it was: the screen offers the most used first. */
  uses: number;
  /** Why it cannot be added now (its CLI is not ready, say), as the
   *  computer's New chat screen says it. */
  unavailable?: string;
  /** The machine it runs on, when it runs on one: for a Cloud run member,
   *  the machine on the computer's AWS instance. A chat started off the
   *  computer goes straight there (the server asks the machine for its turns
   *  and wakes it). */
  machineId?: string;
  /** Why it cannot be started straight on its machine (no cloud machine yet,
   *  one the server does not know): a chat started off the computer cannot
   *  have it. */
  machineUnavailable?: string;
  /** For a member that runs on a machine: the projects that machine has. In
   *  any other project its turn would not find the project's files there,
   *  so it is offered only for these, and for a chat without a project.
   *  Absent: any project (a member of this computer, or a machine set up by
   *  hand, which keeps its own folders). */
  projects?: string[];
}

/** Whether a member can be in a new chat in this project ("" or none: a
 *  chat without one). */
export function newChatMemberFitsProject(member: Pick<NewChatMemberOption, "projects">, project: string | undefined): boolean {
  const path = normalizeProjectPath(project);
  if (!path || !member.projects) return true;
  return member.projects.some((item) => normalizeProjectPath(item) === path);
}

/** The saved members a new chat gets: each chosen, and each the first
 *  message names with an @ (the computer's selectedOrMentionedChatParticipantDrafts). */
export function newChatPickedMembers(input: { members: NewChatMemberOption[]; chosenConfigIds: string[]; firstMessage: string }): NewChatMemberOption[] {
  const chosen = new Set(input.chosenConfigIds);
  return input.members.filter((member) => chosen.has(member.configId) ||
    new RegExp(`@${escapeRegExp(member.participant.handle)}(?![A-Za-z0-9_-])`, "i").test(input.firstMessage));
}

/**
 * A new chat's members, as the computer makes them: each member chosen, and
 * each saved member the first message names with an @, then the chat's own
 * member before them all: its main session (docs/main-session.md). A phone
 * from before passes the offer's `assistant`, which the computer now fills
 * with the main session too. Only the first that watches the chat (the
 * chat's own member counted last) keeps watching it. Every member gets a
 * fresh id; the first is the main session (newChatMetadata names it). Given
 * the chat's project ("" for none), the main session reads it exactly when
 * there is one, as the computer gives it (an ordinary member's start).
 */
export function newChatParticipants(input: {
  mainSession?: ChatParticipant;
  assistant?: ChatParticipant;
  members: NewChatMemberOption[];
  chosenConfigIds: string[];
  firstMessage: string;
  newId: () => string;
  project?: string;
}): ChatParticipant[] {
  const picked = newChatPickedMembers(input);
  let watching = false;
  const members = picked.map((member) => {
    const autoWatch = member.participant.autoWatch === true && !watching;
    if (autoWatch) watching = true;
    return { ...member.participant, ...(member.machineId ? { homeMachineId: member.machineId } : {}), id: input.newId(), autoWatch };
  });
  const offered = input.mainSession ?? input.assistant;
  if (!offered) return members;
  const lead = offered.roleConfigId === MAIN_SESSION_ROLE_ID && input.project !== undefined && offered.permissions
    ? { ...offered, permissions: { ...offered.permissions, repoRead: Boolean(normalizeProjectPath(input.project)) } }
    : offered;
  const taken = new Set(members.map((member) => member.handle.toLowerCase()));
  let handle = lead.handle;
  for (let suffix = 2; taken.has(handle.toLowerCase()); suffix += 1) {
    const suffixText = `-${suffix}`;
    handle = `${lead.handle.slice(0, 32 - suffixText.length)}${suffixText}`;
  }
  return [{ ...lead, id: input.newId(), handle, autoWatch: lead.autoWatch === true && !watching }, ...members];
}

/** What a new chat's metadata says besides its members: which member is its
 *  main session and the view it opens in (the sessions view; a computer from
 *  before 2026-11-22 may still name one, HubNewChatOptions.defaultChatView).
 *  Nothing for a chat without a main session (an offer from a computer from
 *  before). */
export function newChatMetadata(
  participants: ReadonlyArray<Pick<ChatParticipant, "id" | "roleConfigId">>,
  defaultChatView?: ChatViewMode
): Pick<ConversationMetadata, "mainSessionParticipantId" | "chatView"> {
  const mainSession = mainSessionMemberOf(participants);
  if (!mainSession) return {};
  return { mainSessionParticipantId: mainSession.id, chatView: isChatViewMode(defaultChatView) ? defaultChatView : DEFAULT_CHAT_VIEW };
}

/** At most this many models of one provider go into the New chat offer: a
 *  CLI lists a handful; the cap keeps a long list (a custom provider's) from
 *  growing what the server holds and every phone reads. */
export const NEW_CHAT_PROVIDER_MODELS_MAX = 24;
const NEW_CHAT_LABEL_MAX = 60;

export interface NewChatEffortOption {
  id: ChatReasoningEffort;
  label: string;
}

/**
 * A provider the phone's New chat chip offers for the main session, as the
 * computer's chip lists it (the User, 2026-11-21): its name, the model its
 * CLI runs on by default, its other models (each with its efforts when they
 * differ from the provider's) and its efforts. Only what the phone shows.
 */
export interface NewChatProviderOffer {
  kind: ChatProviderKind;
  hostId?: string;
  hostLabel?: string;
  hostVendor?: CliProviderHostVendor;
  label: string;
  defaultModelLabel: string;
  /** The id of the model its CLI runs on by default, which `models` leaves
   *  out (`defaultModelLabel` names it). A computer from before says none. */
  defaultModel?: string;
  models: Array<{ id: string; label: string; efforts?: NewChatEffortOption[] }>;
  efforts: NewChatEffortOption[];
  /** What its CLI starts a new session in with the User's own config on this
   *  computer (src/shared/cliStartDefaults.ts): the mode a main session that
   *  runs here starts in, and the effort its chip names until one is
   *  chosen. A computer from before says none. */
  start?: Pick<CliStartDefaults, "access" | "reasoningEffort">;
  /** Settings → General → Agents overrides for this CLI's own sign-in:
   *  applied when the phone switches to this provider (including on a remote
   *  machine), separate from the CLI's native `start` config. */
  defaults?: {
    model?: string;
    reasoningEffort?: ChatReasoningEffort;
    access?: string;
  };
}

function shortLabel(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > NEW_CHAT_LABEL_MAX ? `${clean.slice(0, NEW_CHAT_LABEL_MAX - 1)}…` : clean;
}

function effortList(options: readonly ProviderReasoningEffortOption[] | undefined): NewChatEffortOption[] {
  return (options ?? []).map((option) => ({ id: option.id, label: shortLabel(option.label) }));
}

/** The offer of one provider from its CLI's model list: the default model
 *  (its row says "Default") left out of the list, as on the computer. */
export function newChatProviderOffer(input: {
  kind: ChatProviderKind;
  hostId?: string;
  hostLabel?: string;
  hostVendor?: CliProviderHostVendor;
  label: string;
  /** An added provider's vendor default model, by name and id. */
  vendorDefaultModelLabel?: string;
  vendorDefaultModel?: string;
  catalog?: ProviderModelCatalog;
  providerEfforts: readonly ProviderReasoningEffortOption[];
  /** Its CLI's start defaults here (an added provider's CLI's too). */
  start?: CliStartDefaults;
  /** Per-CLI Settings overrides (Settings → General → Agents) for first-party CLIs. */
  defaults?: {
    model?: string;
    reasoningEffort?: ChatReasoningEffort;
    access?: string;
  };
}): NewChatProviderOffer {
  const efforts = effortList(input.providerEfforts);
  const same = (list: NewChatEffortOption[]): boolean => list.length === efforts.length && list.every((item, index) => item.id === efforts[index]?.id);
  const listed = input.catalog?.models ?? [];
  const usual = listed.find((model) => model.recommended && model.source !== "configured" && !model.hidden);
  const usualEfforts = effortList(usual?.supportedReasoningEfforts);
  // A model's name as a chip says it: without the id Codex repeats in brackets.
  const nameOf = (model: { id: string; label: string }): string => {
    const label = model.label.trim();
    const repeated = ` (${model.id})`;
    return label.endsWith(repeated) && label.length > repeated.length ? label.slice(0, -repeated.length) : label || model.id;
  };
  const models = listed
    .filter((model) => !model.hidden && model !== usual)
    .slice(0, NEW_CHAT_PROVIDER_MODELS_MAX)
    .map((model) => {
      const own = effortList(model.supportedReasoningEfforts);
      // A model its CLI lists with no effort says so (an empty list), so the
      // phone offers it none rather than the provider's.
      const none = Array.isArray(model.supportedReasoningEfforts) && own.length === 0 && efforts.length > 0;
      return { id: model.id, label: shortLabel(nameOf(model)), ...(none ? { efforts: [] } : own.length > 0 && !same(own) ? { efforts: own } : {}) };
    });
  return {
    kind: input.kind,
    ...(input.hostId ? { hostId: input.hostId, hostLabel: input.hostLabel, hostVendor: input.hostVendor } : {}),
    label: shortLabel(input.label),
    // The model its CLI runs on by default (the computer's chip says the same).
    defaultModelLabel: shortLabel(input.vendorDefaultModelLabel ?? (usual ? nameOf(usual) : input.label)),
    ...(input.vendorDefaultModel ?? usual?.id ? { defaultModel: input.vendorDefaultModel ?? usual?.id } : {}),
    models,
    efforts: usualEfforts.length > 0 ? usualEfforts : efforts,
    ...offeredStart(input.start, Boolean(input.hostVendor)),
    ...offeredDefaults(input.defaults, Boolean(input.hostId))
  };
}

function offeredDefaults(
  defaults: { model?: string; reasoningEffort?: ChatReasoningEffort; access?: string } | undefined,
  hosted: boolean
): Pick<NewChatProviderOffer, "defaults"> {
  if (!defaults || hosted) return {};
  const value = {
    ...(defaults.model ? { model: defaults.model } : {}),
    ...(defaults.reasoningEffort ? { reasoningEffort: defaults.reasoningEffort } : {}),
    ...(defaults.access ? { access: defaults.access } : {})
  };
  return Object.keys(value).length > 0 ? { defaults: value } : {};
}

/** The start defaults the phone is told: the mode, and the effort for a
 *  provider whose model is the CLI's own (an added provider's is the
 *  vendor's). */
function offeredStart(start: CliStartDefaults | undefined, hosted: boolean): Pick<NewChatProviderOffer, "start"> {
  if (!start) return {};
  const value = { ...(start.access ? { access: start.access } : {}), ...(!hosted && start.reasoningEffort ? { reasoningEffort: start.reasoningEffort } : {}) };
  return Object.keys(value).length > 0 ? { start: value } : {};
}

/** What the phone's chip chose for the main session. */
export interface NewChatMainSessionChoice {
  kind: ChatProviderKind;
  hostId?: string;
  model?: string;
  reasoningEffort?: ChatReasoningEffort;
  /** Its CLI's mode by the CLI's own name (chatAccessOptions); none: the
   *  mode its CLI starts in. */
  access?: string;
  /** Codex's Plan mode on (its own toggle beside the permissions). */
  plan?: boolean;
  /** The machine it runs on; none: the computer. */
  homeMachineId?: string;
}

/**
 * The main session a phone's new chat is made with in the sessions view:
 * the one the computer offers (its role, rights and handle), on the provider,
 * model and effort the chip chose. A provider the offer no longer has, or a
 * model or effort it does not list, is left out: the offer's main session as
 * it is, or its CLI's own model and effort.
 */
export function newChatMainSessionFor(
  offered: ChatParticipant,
  providers: readonly NewChatProviderOffer[] | undefined,
  choice: NewChatMainSessionChoice | undefined
): ChatParticipant {
  if (!choice) return offered;
  const provider = (providers ?? []).find((item) => item.kind === choice.kind && (item.hostId ?? "") === (choice.hostId ?? ""));
  if (!provider) {
    // Its CLI's mode, on the provider the offer has (the one her config
    // starts that CLI in, when the phone named none it has).
    const same = choice.kind === offered.kind;
    const start = (providers ?? []).find((item) => item.kind === offered.kind && !item.hostId)?.start?.access;
    return { ...offered, ...applyChatAccessOptionById(offered.kind, same ? choice.access : undefined, offered.permissions, same && choice.plan, start) };
  }
  // The computer's own main session's model and effort (Settings → General
  // → New chats) stand even when the offer's list lacks them (a list not
  // read yet after a restart, the default left out of it).
  const own = provider.kind === offered.kind && !provider.hostId && !offered.hostId;
  const savedModel = provider.defaults?.model ?? (own ? offered.model : undefined);
  const savedEffort = provider.defaults?.reasoningEffort ?? (own ? offered.reasoningEffort : undefined);
  const model = choice.model && (provider.models.some((item) => item.id === choice.model) || choice.model === savedModel) ? choice.model : undefined;
  const efforts = (model ? provider.models.find((item) => item.id === model)?.efforts : undefined) ?? provider.efforts;
  const effortMatchesSavedModel = model === savedModel;
  const reasoningEffort = choice.reasoningEffort && (efforts.some((item) => item.id === choice.reasoningEffort) || (effortMatchesSavedModel && choice.reasoningEffort === savedEffort))
    ? choice.reasoningEffort : undefined;
  const { hostId: _hostId, hostLabel: _hostLabel, hostVendor: _hostVendor, model: _model, reasoningEffort: _effort, avatarId: _avatar, ...rest } = offered;
  const { homeMachineId: _home, ...placed } = rest;
  return {
    ...placed,
    kind: provider.kind,
    ...(provider.hostId ? { hostId: provider.hostId, hostLabel: provider.hostLabel, hostVendor: provider.hostVendor } : {}),
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...applyChatAccessOptionById(provider.kind, choice.access, offered.permissions, choice.plan, provider.start?.access),
    ...(choice.homeMachineId && !runsOnThisComputerOnly(provider) ? { homeMachineId: choice.homeMachineId } : {})
  };
}

/** What the phone's New chat controls start from, read from the main session
 *  the computer offers (made as Settings → General → New chats starts it,
 *  src/shared/newChatDefaults.ts): on its own provider its model, effort and
 *  mode (none: the CLI's own; no mode of its own: the one her config starts
 *  the CLI in); on any CLI's own sign-in where it runs (an added provider
 *  runs on the computer only). A choice on the phone wins,
 *  as on the computer's New chat. */
export function newChatLeadStart(
  lead: ChatParticipant | undefined,
  provider: { kind: ChatProviderKind; hostId?: string; defaults?: NewChatProviderOffer["defaults"] }
): Pick<NewChatMainSessionChoice, "model" | "reasoningEffort" | "access" | "homeMachineId"> {
  if (!lead && !provider.defaults) return {};
  const own = Boolean(lead && lead.kind === provider.kind && !provider.hostId && !lead.hostId);
  const cliDefaults = !provider.hostId ? provider.defaults : undefined;
  const leadAccess = own && lead ? selectedChatAccessOption(lead.kind, lead.agentMode, lead.permissions)?.id : undefined;
  const model = (own ? lead?.model : undefined) ?? cliDefaults?.model;
  const reasoningEffort = (own ? lead?.reasoningEffort : undefined) ?? cliDefaults?.reasoningEffort;
  const access = leadAccess ?? cliDefaults?.access;
  return {
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(access ? { access } : {}),
    ...(lead?.homeMachineId && !runsOnThisComputerOnly(provider) ? { homeMachineId: lead.homeMachineId } : {})
  };
}
