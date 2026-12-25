import {
  accessConfirmation, chatAccessModeSet, confirmsBeforeChoosing, currentChatAccessId, defaultChatAccessOption, machineModesUnavailableReason, startChatAccessOption,
  type ChatAccessConfirmation
} from "../../shared/chatAccessModes";
import { runsOnThisComputerOnly, THIS_COMPUTER_ONLY_REASON } from "../../shared/chatParticipantHome";
import { cliProviderMetadata } from "../../shared/cliReadiness";
import type { CliStartDefaults } from "../../shared/cliStartDefaults";
import type { HubNewChatOptions } from "../../shared/hubProtocol";
import { mainSessionProviderKey } from "../../shared/mainSessionProviders";
import { newChatLeadStart, newChatMainSessionFor, newChatMemberFitsProject, type NewChatMainSessionChoice, type NewChatProviderOffer } from "../../shared/newChat";
import type { ChatParticipant, ChatProviderKind, ChatReasoningEffort } from "../../shared/types";
import type { NewChatAnswer } from "../protocol/answers";

/** The answer of a computer that offers something. */
export type Offered = Extract<NewChatAnswer, { options: HubNewChatOptions }>;

export interface LeadPick extends NewChatMainSessionChoice {
  /** As the machine was called when she chose it: it may be gone from the next offer. */
  machineName?: string;
}

export interface LeadOption {
  id: string;
  label: string;
  note?: string;
  mark?: ChatProviderKind;
  chosen: boolean;
  /** What she has chosen for the main session once she takes it. */
  pick: LeadPick;
  /** The CLI's own question before it. */
  asks?: ChatAccessConfirmation;
  /** It cannot be taken, and `note` says why. */
  disabled?: boolean;
}

/** One thing to choose for the main session, a row that opens its options. */
export interface LeadPart {
  name: "provider" | "model" | "effort" | "access" | "machine";
  title: string;
  value: string;
  note?: string;
  options: LeadOption[];
}

/** Why a chat cannot be started so. */
export interface Refusal {
  words: string;
  /** Another project would do. */
  ofProject?: true;
  /** Another place would do. */
  ofPlace?: true;
}

export interface LeadSetup {
  provider: NewChatProviderOffer;
  model: string;
  /** Unknown while neither she nor her config names one. */
  effort?: string;
  /** The mode it starts in, and where. */
  mode: string;
  parts: LeadPart[];
  /** Codex's Plan mode, where it can run. */
  plan?: { label: string; on: boolean; pick: LeadPick };
  /** What the chat is started with. */
  participant: ChatParticipant;
  refusal?: Refusal;
}

/** Where the parts are worked out from. */
interface Ground extends Offered {
  provider: NewChatProviderOffer;
  /** What she chose: a key that is there is hers, also with nothing in it ("Default"). */
  hers: LeadPick;
  /** What her computer's Settings start this provider with. */
  start: Partial<LeadPick>;
  wanted: LeadPick;
  /** The machine it runs on; without it her computer. */
  home?: string;
  /** The machine she chose and is offered no more, by name. The chat runs nowhere until she chooses again. */
  gone?: string;
  /** What the CLI's own config there starts it with. */
  cli?: CliStartDefaults;
}

const HERE = "This computer";
const NOT_THERE = "Does not have this project";
const GONE = "No longer available";

/** The member every new chat starts with: its main session, or the assistant of a computer from before it. */
export const leadOf = ({ mainSession, assistant }: HubNewChatOptions): ChatParticipant => mainSession ?? assistant;

const providersOf = (options: HubNewChatOptions): NewChatProviderOffer[] => {
  if (options.mainSessionProviders?.length) return options.mainSessionProviders;
  const { kind } = leadOf(options);
  const { label } = cliProviderMetadata(kind);
  return [{ kind, label, defaultModelLabel: label, models: [], efforts: [] }];
};

const groundOf = (offered: Offered, picked: LeadPick | undefined): Ground => {
  const { options, machines } = offered;
  const lead = leadOf(options);
  const providers = providersOf(options);
  const named = (pick: LeadPick | ChatParticipant): NewChatProviderOffer | undefined => providers.find((offer) => mainSessionProviderKey(offer) === mainSessionProviderKey(pick));
  const provider = (picked && named(picked)) ?? named(lead) ?? providers[0];
  const hers = picked && named(picked) ? picked : { kind: provider.kind, hostId: provider.hostId };
  const start = newChatLeadStart(lead, provider);
  const wanted = { ...start, ...hers };
  const home = wanted.homeMachineId !== undefined && wanted.homeMachineId in machines ? wanted.homeMachineId : undefined;
  const isGone = hers.homeMachineId !== undefined && !(hers.homeMachineId in machines) && !runsOnThisComputerOnly(provider);
  return { ...offered, provider, hers, start, wanted, home, gone: isGone ? hers.machineName ?? "The machine" : undefined, cli: home ? options.cliStart?.machines[home]?.[provider.kind] : provider.start };
};

const providerPart = ({ options, provider, hers }: Ground): LeadPart => ({
  name: "provider",
  title: "Provider",
  value: provider.label,
  options: providersOf(options).map((offer) => {
    const { kind, hostId, label } = offer;
    // Another provider starts from its own; the place she chose stays, where that one can run there.
    const place = "homeMachineId" in hers && !runsOnThisComputerOnly(offer) ? { homeMachineId: hers.homeMachineId, machineName: hers.machineName } : {};
    const chosen = mainSessionProviderKey(offer) === mainSessionProviderKey(provider);
    return { id: mainSessionProviderKey(offer), label, mark: kind, chosen, pick: chosen ? hers : { kind, hostId, ...place } };
  })
});

const modelPart = ({ provider, hers, start, wanted, home, cli }: Ground): LeadPart & { id?: string } => {
  const usual = cli?.modelLabel ?? provider.defaultModelLabel;
  // The model of her Settings stands before the list has it: a computer just started has not read the list yet.
  const isListed = provider.models.some(({ id }) => id === start.model);
  const isUsual = !home && start.model === provider.defaultModel;
  const own = start.model && !isListed && !isUsual ? [{ id: start.model, label: start.model === provider.defaultModel ? provider.defaultModelLabel : start.model }] : [];
  const models = [...provider.models, ...own];
  const chosen = models.find(({ id }) => id === wanted.model);
  return {
    name: "model",
    title: "Model",
    id: chosen?.id ?? (wanted.model === start.model ? start.model : undefined),
    value: chosen?.label ?? usual,
    options: [
      { id: "", label: usual, note: "Default", chosen: !chosen, pick: { ...hers, model: undefined } },
      ...models.map(({ id, label }) => ({ id, label, chosen: id === chosen?.id, pick: { ...hers, model: id } }))
    ]
  };
};

const effortPart = ({ provider, hers, start, wanted, home, cli }: Ground, model: string | undefined): LeadPart & { id?: ChatReasoningEffort; isKnown: boolean; efforts: NewChatProviderOffer["efforts"] } => {
  // A machine's own default model may take others than the computer's.
  const runs = model ?? (home ? cli?.model : undefined);
  const efforts = provider.models.find(({ id }) => id === runs)?.efforts ?? provider.efforts;
  const labelOf = (id: string | undefined): string | undefined => efforts.find((effort) => effort.id === id)?.label;
  const isOwn = model === start.model && wanted.reasoningEffort === start.reasoningEffort;
  const id = labelOf(wanted.reasoningEffort) || isOwn ? wanted.reasoningEffort : undefined;
  const usual = model ? undefined : labelOf(cli?.reasoningEffort);
  const shown = id ? labelOf(id) ?? id : usual;
  return {
    name: "effort",
    title: "Effort",
    id,
    isKnown: shown !== undefined,
    efforts,
    value: shown ?? "Default",
    options: efforts.length === 0 ? [] : [
      { id: "", label: "Default", note: usual, chosen: !id, pick: { ...hers, reasoningEffort: undefined } },
      ...efforts.map((effort) => ({ ...effort, chosen: effort.id === id, pick: { ...hers, reasoningEffort: effort.id } }))
    ]
  };
};

const accessPart = ({ options: { cliModes }, provider: { kind }, hers, wanted, home, cli }: Ground): LeadPart & { id: string; plan?: LeadSetup["plan"] } => {
  const set = chatAccessModeSet(kind);
  // Full Access and Plan mode only where they run: a computer from before them says nothing of modes.
  const lastHello = { cliModesSupported: Boolean(home && cliModes?.machines[home]), neverAskingModes: (home && cliModes?.neverAsking?.[home]) || [] };
  const runsAll = cliModes !== undefined && !machineModesUnavailableReason({ kind, homeMachineId: home }, { lastHello });
  const start = startChatAccessOption(kind, cli?.access);
  const wantedId = currentChatAccessId(kind, wanted.access);
  const modes = set.options.filter((mode) => (!mode.hidden || mode === start || mode.id === wantedId) && (runsAll || mode.agentMode !== "full-access"));
  const mode = modes.find(({ id }) => id === wantedId) ?? modes.find((offered) => offered === start) ?? defaultChatAccessOption(kind);
  return {
    name: "access",
    title: set.title,
    id: mode.id,
    value: mode.label,
    note: set.note,
    options: modes.map((offered) => ({
      id: offered.id,
      label: offered.label,
      note: offered.detail,
      chosen: offered === mode,
      pick: { ...hers, access: offered.id },
      asks: offered !== mode && confirmsBeforeChoosing(kind, offered) ? accessConfirmation(kind) : undefined
    })),
    plan: set.plan && runsAll ? { label: set.plan.label, on: wanted.plan === true, pick: { ...hers, plan: !wanted.plan } } : undefined
  };
};

/** A machine has the projects its members are offered for. One without such members is held to none. */
const hasProject = ({ members }: HubNewChatOptions, machineId: string, project: string): boolean => {
  const there = members.find((member) => member.projects && (member.machineId ?? member.participant.homeMachineId) === machineId);
  return !there || newChatMemberFitsProject(there, project);
};

const machinePart = ({ options, machines, provider, hers, home, gone }: Ground, project: string): LeadPart => {
  const isHereOnly = runsOnThisComputerOnly(provider);
  const noteOf = (id: string): string | undefined => isHereOnly ? THIS_COMPUTER_ONLY_REASON : hasProject(options, id, project) ? undefined : NOT_THERE;
  return {
    name: "machine",
    title: "Runs on",
    value: gone ?? (home ? machines[home] : HERE),
    note: gone ? GONE : isHereOnly ? THIS_COMPUTER_ONLY_REASON : home && noteOf(home),
    options: [
      ...(gone ? [{ id: hers.homeMachineId!, label: gone, note: GONE, chosen: true, disabled: true, pick: hers }] : []),
      { id: "", label: HERE, chosen: !home && !gone, pick: { ...hers, homeMachineId: undefined, machineName: undefined } },
      ...Object.entries(machines).map(([id, label]) => ({ id, label, note: noteOf(id), chosen: id === home, disabled: isHereOnly, pick: { ...hers, homeMachineId: id, machineName: label } }))
    ]
  };
};

/** The main session as a new chat would start it now: what she chose, over her computer's Settings, over the CLI's own config where it runs. */
export const leadSetup = (offered: Offered, project: string, picked?: LeadPick): LeadSetup => {
  const ground = groundOf(offered, picked);
  const { machines, options, provider, home, gone } = ground;
  const model = modelPart(ground);
  const effort = effortPart(ground, model.id);
  const { plan, ...access } = accessPart(ground);
  const machine = machinePart(ground, project);
  return {
    provider,
    model: model.value,
    effort: effort.isKnown ? effort.value : undefined,
    mode: `${access.title}: ${access.value}${plan?.on ? `, ${plan.label}` : ""}, on ${home || gone ? machine.value : "this computer"}`,
    parts: [providerPart(ground), model, ...(effort.options.length > 0 ? [effort] : []), access, ...(gone || Object.keys(machines).length > 0 ? [machine] : [])],
    plan,
    participant: newChatMainSessionFor(leadOf(options), [{ ...provider, efforts: effort.efforts }], {
      kind: provider.kind, hostId: provider.hostId, model: model.id, reasoningEffort: effort.id, access: access.id, plan: plan?.on, homeMachineId: home
    }),
    refusal: gone ? { words: `${gone} is no longer available. Choose where the chat runs.`, ofPlace: true }
      : home && !hasProject(options, home, project)
        ? { words: `${machine.value} does not have this project. Choose a project it has, No project, or ${HERE}.`, ofProject: true } : undefined
  };
};
