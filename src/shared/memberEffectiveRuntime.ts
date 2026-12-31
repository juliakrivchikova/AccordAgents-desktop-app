import { codexPlanModeOn, inCliOwnMode, memberAccessModeLabel } from "./chatAccessModes";
import type { CliStartDefaults } from "./cliStartDefaults";
import { cliProviderHostDefaultModel, cliProviderHostModels } from "./cliProviderHosts";
import type { AppText } from "./i18n/appText";
import type { NewChatProviderOffer } from "./newChat";
import { chatReasoningEffortLabel, normalizeChatReasoningEffort, reasoningEffortOptionsForProvider } from "./reasoningEffort";
import type { ChatParticipant, ChatReasoningEffort } from "./types";

/**
 * What a member's CLI is launched with, next to what was saved for it: the
 * same rules as the launch, so the delegation answer and the member's line
 * in the sessions view say what really runs (docs/main-session.md).
 */

/** Whether the member runs in Codex's Plan mode, as its mode's label says
 *  (memberAccessModeLabel) and its launch runs it (codexRunAccess). Plan
 *  takes Codex's own effort for Plan, as its terminal does: the member's own
 *  is not sent (codexCollaborationMode). */
export function memberInCodexPlan(member: Pick<ChatParticipant, "kind" | "agentMode" | "permissions">): boolean {
  const own = inCliOwnMode(member.kind, member.agentMode, member.permissions);
  return codexPlanModeOn(member.kind, own.agentMode, own.permissions);
}

/** The effort the member's CLI is launched at, undefined for the CLI's own:
 *  none in Codex's Plan mode, and none for an effort its model does not
 *  offer where Grok skips it (grokAcpProcess applyModelChoice). `offered`
 *  is the model's efforts where they are known. */
export function memberEffectiveReasoningEffort(
  member: Pick<ChatParticipant, "kind" | "agentMode" | "permissions" | "reasoningEffort">,
  offered?: readonly string[]
): ChatReasoningEffort | undefined {
  if (memberInCodexPlan(member)) return undefined;
  const effort = normalizeChatReasoningEffort(member.reasoningEffort, member.kind);
  if (!effort) return undefined;
  return member.kind === "grok-cli" && offered && offered.length > 0 && !offered.includes(effort) ? undefined : effort;
}

/** An added provider's model for a member without one of its own: such a
 *  member never runs the CLI's own default (cliParticipantForSession). */
export function memberHostDefaultModel(member: Pick<ChatParticipant, "hostId" | "hostVendor">): string | undefined {
  return member.hostId && member.hostVendor ? cliProviderHostDefaultModel({ vendor: member.hostVendor }) : undefined;
}

/** The model the member's CLI is launched on, undefined for the CLI's own
 *  default: its own, else an added provider's default. */
export function memberEffectiveModel(member: Pick<ChatParticipant, "model" | "hostId" | "hostVendor">): string | undefined {
  return member.model?.trim() || memberHostDefaultModel(member);
}

/** The effort part of a member's line when its CLI picks the effort: the
 *  CLI's own (desktop and phone alike). */
export const MEMBER_DEFAULT_EFFORT_LABEL: AppText = "Default effort";

/** A member's model, effort and mode as its line in the sessions view names
 *  them (sessionsMemberDetail), without the CLI's model list at hand: from
 *  the CLIs the computer offers its New chat (`providers`, which names each
 *  CLI's models and efforts as the computer's chips do), else the ids. The
 *  member is the one as it runs now (memberAsItRunsNow). A member on a
 *  machine runs that machine's CLI defaults (`machineStart`, its last
 *  hello), never the computer's. The phone's line is built from these
 *  (docs/main-session.md). */
export function memberRuntimeLine(
  member: Pick<ChatParticipant, "kind" | "model" | "reasoningEffort" | "agentMode" | "permissions" | "hostId" | "hostVendor" | "homeMachineId">,
  providers: readonly NewChatProviderOffer[] | undefined,
  machineStart?: CliStartDefaults
): { model?: string; effort?: string; mode?: string } {
  const provider = providers?.find((item) => item.kind === member.kind && (item.hostId ?? "") === (member.hostId ?? ""));
  const onMachine = Boolean(member.homeMachineId);
  // What its CLI starts on where it runs: the machine's own, else the computer's.
  const start = onMachine ? machineStart : provider?.start;
  const defaultModel = onMachine ? machineStart?.model : provider?.defaultModel;
  const modelId = memberEffectiveModel(member);
  const runsId = modelId ?? defaultModel;
  const listed = runsId ? provider?.models.find((item) => item.id === runsId) : undefined;
  const isDefault = !modelId || modelId === defaultModel;
  const defaultLabel = onMachine
    ? machineStart?.modelLabel ?? listed?.label ?? (defaultModel && defaultModel === provider?.defaultModel ? provider?.defaultModelLabel : defaultModel)
    : provider?.defaultModelLabel;
  const hostModel = modelId && member.hostVendor ? cliProviderHostModels({ vendor: member.hostVendor })?.find((item) => item.id === modelId)?.label : undefined;
  // A model it pins is named as its list names it, the computer's default too.
  const pinnedLabel = modelId ? listed?.label ?? (modelId === provider?.defaultModel ? provider?.defaultModelLabel : undefined) : undefined;
  const model = pinnedLabel ?? (isDefault ? defaultLabel : undefined) ?? hostModel ?? modelId;
  const efforts: ReadonlyArray<{ id: string; label: string }> = listed?.efforts ?? provider?.efforts ?? reasoningEffortOptionsForProvider(member.kind);
  const known = (id: string | undefined): id is ChatReasoningEffort => Boolean(id) && efforts.some((option) => option.id === id);
  const own = memberEffectiveReasoningEffort(member, efforts.map((option) => option.id));
  // None of its own: for a member on its CLI's own model, the effort its
  // config starts that CLI at where it runs (that place's chip says the same).
  const effort = memberInCodexPlan(member) ? undefined
    : known(own) ? own
    : !member.model && !member.hostId && known(start?.reasoningEffort) ? start?.reasoningEffort : undefined;
  const effortLabel = effort ? efforts.find((option) => option.id === effort)?.label ?? chatReasoningEffortLabel(effort)
    : efforts.length > 0 ? MEMBER_DEFAULT_EFFORT_LABEL : undefined;
  const mode = memberAccessModeLabel(member.kind, member.agentMode, member.permissions);
  return { ...(model ? { model } : {}), ...(effortLabel ? { effort: effortLabel } : {}), ...(mode ? { mode } : {}) };
}
