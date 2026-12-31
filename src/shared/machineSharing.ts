import type { AppText } from "./i18n/appText";

/**
 * What members on a machine get from the computer that set it up (User,
 * 2026-12-19: «на первом подключении … могла выбрать, что она хочет
 * синхронизировать, в том числе глобальные agents md, claude md, skills,
 * какие проекты»; «консистентно с тем что сейчас уже есть в aws»). Chosen at
 * the machine's first connection, the same way for an AWS instance and a
 * remote VM, and changed later on the machine's page. A machine set up
 * before the choice existed has no record and gets everything, as before.
 */

export type MachineSharingItem = "claudeMd" | "agentsMd" | "skills" | "rules" | "plugins" | "environment";

export type MachineSharing = Record<MachineSharingItem, boolean>;

export const MACHINE_SHARING_ITEMS: readonly MachineSharingItem[] = ["claudeMd", "agentsMd", "skills", "rules", "plugins", "environment"];

export const SHARE_EVERYTHING: MachineSharing = { claudeMd: true, agentsMd: true, skills: true, rules: true, plugins: true, environment: true };

export const SHARE_NOTHING: MachineSharing = { claudeMd: false, agentsMd: false, skills: false, rules: false, plugins: false, environment: false };

/** A machine's choice as the computer keeps it. A machine that joined by a
 *  link waits for its owner's choice and gets nothing until then (no
 *  `chosenAt`); one from before the choice existed has no state at all and
 *  gets everything. */
export interface MachineSharingState {
  sharing: MachineSharing;
  chosenAt?: string;
  /** The projects chosen to copy at the first connection and not copied yet:
   *  kept, so a setup the app closed during goes on with them. */
  projectsToCopy?: string[];
}

/** The machine waits for its owner's choice, and gets nothing until then. */
export function awaitsSharingChoice(state: MachineSharingState | null | undefined): boolean {
  return Boolean(state && !state.chosenAt);
}

/** The choice made at a machine's first connection: what it gets, and the
 *  projects (this computer's paths) copied to it during the setup. A project
 *  not chosen is copied when a chat in it first runs there, as before. */
export interface MachineFirstChoice {
  sharing: MachineSharing;
  projects: string[];
}

export function isMachineSharing(value: unknown): value is MachineSharing {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return MACHINE_SHARING_ITEMS.every((item) => typeof (value as Record<string, unknown>)[item] === "boolean");
}

export function isMachineFirstChoice(value: unknown): value is MachineFirstChoice {
  if (!value || typeof value !== "object") return false;
  const choice = value as Partial<MachineFirstChoice>;
  return isMachineSharing(choice.sharing) && Array.isArray(choice.projects) && choice.projects.length <= 200 &&
    choice.projects.every((item) => typeof item === "string" && item.length > 0 && item.length <= 4096);
}

/** The items of a choice alone, each on or off. */
export function pickSharing(sharing: MachineSharing): MachineSharing {
  return Object.fromEntries(MACHINE_SHARING_ITEMS.map((item) => [item, sharing[item] === true])) as MachineSharing;
}

/** The agent setup items of a choice as one key: "" for all of them (the
 *  bundle every machine got before), else the items left out. The plugins
 *  and the environment are not part of the agent setup. */
export function agentSetupVariant(sharing: MachineSharing | undefined): string {
  const off = (["claudeMd", "agentsMd", "skills", "rules"] as const).filter((item) => sharing && !sharing[item]);
  return off.length ? `without:${off.join(",")}` : "";
}

/** The items a variant key leaves out. */
export function agentSetupVariantItems(variant: string): MachineSharingItem[] {
  if (!variant.startsWith("without:")) return [];
  return variant.slice("without:".length).split(",").filter((item): item is MachineSharingItem => (MACHINE_SHARING_ITEMS as readonly string[]).includes(item));
}

/** Each item as the machine's page and the choice name it. */
export const MACHINE_SHARING_LABEL: Record<MachineSharingItem, AppText> = {
  claudeMd: "Global CLAUDE.md", agentsMd: "Global AGENTS.md", skills: "Skills", rules: "Rules", plugins: "Plugins", environment: "Environment variables"
};

const SHORT: Record<MachineSharingItem, string> = {
  claudeMd: "CLAUDE.md", agentsMd: "AGENTS.md", skills: "skills", rules: "rules", plugins: "plugins", environment: "environment variables"
};

/** "CLAUDE.md, skills, environment variables": what a machine gets, in one line. */
export function sharingSummary(sharing: MachineSharing): string {
  const on = MACHINE_SHARING_ITEMS.filter((item) => sharing[item]).map((item) => SHORT[item]);
  return on.length ? on.join(", ") : "Nothing from this computer";
}

/** What this computer has of each item, for the choice to say (mockup H1),
 *  and its projects to pick from. */
export interface MachineSharingSources {
  claudeMd: boolean;
  agentsMd: boolean;
  skills: number;
  rules: number;
  /** Left out while the CLIs have not listed them yet. */
  plugins?: number;
  environment: number;
  projects: Array<{ path: string; label: string }>;
}

/** Whether the projects chosen for a machine fit on it together: each one's
 *  copy, what they need there, and what it has free when it can say. */
export interface MachineCopyRoom { sizes: Record<string, number>; neededBytes: number; availableBytes?: number }
