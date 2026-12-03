import { reconcileAccordTargetIds } from "./accordLauncherPreferences";
import { normalizeChatReasoningEffort } from "./reasoningEffort";
import type { AccordProviderChoice, ChatProviderKind, ChatReasoningEffort } from "./types";

// What the User chose in the open Accord window (the User, 2026-12-03):
// nothing she typed or chose there is reset by the chat's updates; only
// opening the window again starts it over. A member or agent she did not
// touch keeps its default as the chat changes: a member is checked, a new
// agent too unless it is of the main session's own CLI, which is listed last.

export interface AccordLauncherChoices {
  facilitatorId: string;
  subject: string;
  /** Members she checked or unchecked, by id. */
  members: Readonly<Record<string, boolean>>;
  /** New agents (Agents-list CLIs) she checked, unchecked or set. */
  agents: Readonly<Partial<Record<ChatProviderKind, AccordAgentChoice>>>;
}

export interface AccordAgentChoice {
  checked?: boolean;
  /** Its model and effort once she chose one of them: both as shown then. */
  runtime?: AccordAgentRuntime;
}

/** "" is the CLI's own default. */
export interface AccordAgentRuntime {
  model: string;
  reasoningEffort: ChatReasoningEffort | "";
}

export interface AccordLauncherSelection {
  facilitatorId: string;
  targetIds: string[];
  /** In the window's order. */
  agentKinds: ChatProviderKind[];
  /** For the agents she set, of those checked. */
  agentChoices: AccordProviderChoice[];
}

export function newAccordLauncherChoices(facilitatorId: string): AccordLauncherChoices {
  return { facilitatorId, subject: "", members: {}, agents: {} };
}

export function accordMemberChecked(choices: AccordLauncherChoices, participantId: string): boolean {
  return choices.members[participantId] ?? true;
}

export function accordAgentChecked(choices: AccordLauncherChoices, kind: ChatProviderKind, mainKind: ChatProviderKind | undefined): boolean {
  return choices.agents[kind]?.checked ?? kind !== mainKind;
}

/** The new agents as the window lists them: the main session's own CLI last. */
export function accordAgentOrder<T extends { kind: ChatProviderKind }>(agents: readonly T[], mainKind: ChatProviderKind | undefined): T[] {
  return [...agents.filter((agent) => agent.kind !== mainKind), ...agents.filter((agent) => agent.kind === mainKind)];
}

/** Another lead: it leaves the members, the one before joins them unchecked;
 *  a lead that was the only member checked gives way to all the others. */
export function withAccordFacilitator(
  choices: AccordLauncherChoices,
  facilitatorId: string,
  members: ReadonlyArray<{ id: string }>
): AccordLauncherChoices {
  const checked = members
    .filter((member) => member.id !== choices.facilitatorId && accordMemberChecked(choices, member.id))
    .map((member) => member.id);
  const next = reconcileAccordTargetIds(checked, facilitatorId, members);
  const memberChecks = Object.fromEntries(members
    .filter((member) => member.id !== facilitatorId)
    .map((member) => [member.id, next.includes(member.id)]));
  return { ...choices, facilitatorId, members: { ...choices.members, ...memberChecks } };
}

export function withAccordMemberToggled(choices: AccordLauncherChoices, participantId: string): AccordLauncherChoices {
  return { ...choices, members: { ...choices.members, [participantId]: !accordMemberChecked(choices, participantId) } };
}

export function withAccordAgentToggled(choices: AccordLauncherChoices, kind: ChatProviderKind, mainKind: ChatProviderKind | undefined): AccordLauncherChoices {
  return { ...choices, agents: { ...choices.agents, [kind]: { ...choices.agents[kind], checked: !accordAgentChecked(choices, kind, mainKind) } } };
}

/** A model or effort chosen for a new agent: it is checked too. */
export function withAccordAgentRuntime(choices: AccordLauncherChoices, kind: ChatProviderKind, runtime: AccordAgentRuntime): AccordLauncherChoices {
  return { ...choices, agents: { ...choices.agents, [kind]: { checked: true, runtime } } };
}

/** Who the Accord starts with, from her choices over the chat as it is now.
 *  A lead no longer in the chat gives way to the fallback. */
export function accordLauncherSelection(
  choices: AccordLauncherChoices,
  members: ReadonlyArray<{ id: string }>,
  agents: ReadonlyArray<{ kind: ChatProviderKind }>,
  mainKind: ChatProviderKind | undefined,
  fallbackFacilitatorId?: string
): AccordLauncherSelection {
  const facilitatorId = members.some((member) => member.id === choices.facilitatorId) ? choices.facilitatorId : fallbackFacilitatorId ?? "";
  const targetIds = members
    .filter((member) => member.id !== facilitatorId && accordMemberChecked(choices, member.id))
    .map((member) => member.id);
  const agentKinds = accordAgentOrder(agents, mainKind)
    .filter((agent) => accordAgentChecked(choices, agent.kind, mainKind))
    .map((agent) => agent.kind);
  const agentChoices = agentKinds.flatMap((kind): AccordProviderChoice[] => {
    const runtime = choices.agents[kind]?.runtime;
    return runtime ? [{ kind, model: runtime.model, reasoningEffort: runtime.reasoningEffort }] : [];
  });
  return { facilitatorId, targetIds, agentKinds, agentChoices };
}

const MODEL_ID_MAX_LENGTH = 200;

/** The models and efforts a start request carries for the CLIs it adds, as
 *  the app takes them: one per CLI it adds, a model as named (trimmed), an
 *  effort that CLI has; "" is the CLI's own default. Anything else is
 *  refused, so the Accord never starts on what was not chosen. */
export function normalizeAccordProviderChoices(raw: unknown, kinds: readonly ChatProviderKind[]): Map<ChatProviderKind, AccordAgentRuntime> {
  const choices = new Map<ChatProviderKind, AccordAgentRuntime>();
  if (raw === undefined) {
    return choices;
  }
  if (!Array.isArray(raw)) {
    throw new Error("The new agents' models were not understood.");
  }
  for (const item of raw) {
    const record = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const kind = record.kind as ChatProviderKind;
    if (!kinds.includes(kind) || choices.has(kind)) {
      throw new Error("A model was chosen for an agent this Accord does not add.");
    }
    if (typeof record.model !== "string" || record.model.trim().length > MODEL_ID_MAX_LENGTH) {
      throw new Error("A new agent's model was not understood.");
    }
    const reasoningEffort = record.reasoningEffort === "" ? "" : normalizeChatReasoningEffort(record.reasoningEffort, kind);
    if (reasoningEffort === undefined) {
      throw new Error("A new agent's effort is not one its CLI has.");
    }
    choices.set(kind, { model: record.model.trim(), reasoningEffort });
  }
  return choices;
}
