import { CLI_PROVIDER_DISPLAY_ORDER, CLI_PROVIDER_SETUP, readinessForProvider } from "../../../shared/cliReadiness";
import type { MachineListResult } from "../../../shared/machineLink";
import { mainRunsOnMachine, subagentMachineOf, subagentReadyHere, subagentReadyOnMachine, type SubagentMainPlace } from "../../../shared/subagentReadiness";
import type { SessionsMemberRow } from "../../../shared/mainSessionView";
import { effectiveSubagentProviders, type SubagentListInput, type SubagentValueLayers } from "../../../shared/subagentProviders";
import type { AgentHealth, ChatProviderKind, CliProviderHost, EffectiveSubagentProvider, ProviderSettings, SubagentProviderEntry } from "../../../shared/types";

// The side panel's Agents (variant B, the User, 2026-11-26): every CLI ready
// here, less those this chat took out, each with its model and effort, and the
// sessions the main session gave them folded under each.

export interface SubagentPanelProvider extends EffectiveSubagentProvider {
  label: string;
  /** Its sessions working or waiting now, and those that ended but were not folded away. */
  rows: SessionsMemberRow[];
  running: number;
  waiting: number;
  /** A provider no longer in the chat's list, shown while it still has sessions. */
  offList: boolean;
  /** In the list, but given no task: the model named for it needs the CLI's
   *  own sign-in (subagentReadiness). */
  needsSignIn: boolean;
  /** Settings' values and the chat's own, for the settings window to start from. */
  defaultEntry?: SubagentProviderEntry;
  threadEntry?: SubagentProviderEntry;
}

/** The providers the panel lists, in the display order, with the current
 *  sessions under each: the ready ones, and one its model keeps from being
 *  ready, so the model can be reset here. A provider out of the list (taken
 *  out, or no longer ready) stays while it still has sessions here, so
 *  nothing running disappears from view. */
export function subagentPanelProviders(list: SubagentListInput & { needsSignIn?: readonly ChatProviderKind[] }, current: readonly SessionsMemberRow[]): SubagentPanelProvider[] {
  const needsSignIn = list.needsSignIn ?? [];
  const listed = effectiveSubagentProviders({ ...list, ready: [...list.ready, ...needsSignIn] });
  const inList = new Set(listed.map((provider) => provider.kind));
  const offList = uniqueKinds(current).filter((kind) => !inList.has(kind));
  const entries = (provider: SubagentPanelProvider): SubagentPanelProvider => ({
    ...provider,
    needsSignIn: !provider.offList && needsSignIn.includes(provider.kind),
    defaultEntry: list.defaults?.find((entry) => entry.kind === provider.kind),
    threadEntry: list.thread?.entries.find((entry) => entry.kind === provider.kind && !entry.removed)
  });
  return [
    ...listed.map((provider) => entries(withRows(provider, current, false))),
    ...offList.map((kind) => entries(withRows(defaultProvider(kind), current, true)))
  ];
}

function withRows(provider: EffectiveSubagentProvider, current: readonly SessionsMemberRow[], offList: boolean): SubagentPanelProvider {
  const rows = current.filter((row) => row.participant.kind === provider.kind);
  return {
    ...provider,
    label: CLI_PROVIDER_SETUP[provider.kind].label,
    rows,
    running: rows.filter((row) => row.status === "running").length,
    waiting: rows.filter((row) => row.status === "waiting").length,
    offList,
    needsSignIn: false
  };
}

function defaultProvider(kind: ChatProviderKind): EffectiveSubagentProvider {
  return { kind, modelFrom: "default", effortFrom: "default" };
}

function uniqueKinds(rows: readonly SessionsMemberRow[]): ChatProviderKind[] {
  return [...new Set(rows.map((row) => row.participant.kind))];
}

/** The CLIs ready where the main session's members run, and whether that is
 *  still being found out (then an empty list says nothing yet). On this
 *  computer: those ready here (its own CLI through an added provider too). On
 *  a machine: those its runtime said it has, as delegation there counts them.
 *  `needsSignIn`: ready but for the model Settings or the chat names, which
 *  takes the main session's CLI off its added provider to its own sign-in. */
export function subagentReadiness(input: {
  agents: readonly AgentHealth[];
  providers: readonly ProviderSettings[];
  hosts: readonly CliProviderHost[];
  main?: SubagentMainPlace;
  /** What the list is made with too: its models say whose sign-in counts. */
  defaults: SubagentListInput["defaults"];
  thread: SubagentListInput["thread"];
  machines: MachineListResult;
}): { ready: ChatProviderKind[]; needsSignIn: ChatProviderKind[]; checking: boolean } {
  if (input.main && mainRunsOnMachine(input.main)) {
    // The newest greeting is the connection's; the record keeps the last one.
    const machines = input.machines.machines.map((machine) => ({
      ...machine,
      lastHello: input.machines.status.find((status) => status.machineId === machine.id)?.lastHello ?? machine.lastHello
    }));
    const machine = subagentMachineOf(input.main, machines);
    return { ready: subagentReadyOnMachine(machine), needsSignIn: [], checking: !machine?.lastHello };
  }
  const readyWith = (layers: SubagentValueLayers) => subagentReadyHere([...input.agents], [...input.providers], input.hosts, input.main, layers);
  const ready = readyWith(input);
  return {
    ready,
    needsSignIn: readyWith({}).filter((kind) => !ready.includes(kind)),
    checking: CLI_PROVIDER_DISPLAY_ORDER.some((kind) => readinessForProvider(kind, [...input.agents], [...input.providers]) === "checking")
  };
}

/** A value set for this chat (the row's pin): what Reset takes back. */
export function hasThreadOverride(provider: Pick<EffectiveSubagentProvider, "modelFrom" | "effortFrom">): boolean {
  return provider.modelFrom === "thread" || provider.effortFrom === "thread";
}
