import { CHAT_DELIVERY_POLICY_OPTIONS } from "../../shared/chatDeliveryPolicy";
import { cliProviderMetadata } from "../../shared/cliReadiness";
import type { HubNewChatOptions } from "../../shared/hubProtocol";
import { MAIN_SESSION_ROLE_ID } from "../../shared/mainSession";
import { newChatMemberFitsProject, newChatParticipants, newChatPickedMembers, newChatTitle, projectLabelForPath, type NewChatMemberOption } from "../../shared/newChat";
import type { ChatParticipant } from "../../shared/types";
import type { Draft } from "../data/drafts";
import { memberOf, type Member } from "../protocol/chats";
import type { NewEntry } from "../queue/entry";
import { startChat } from "../queue/operations";
import { leadOf, leadSetup, type LeadPick, type LeadSetup, type Offered } from "./lead";

/** What she chose here for the chat. The rest is as her computer offers it. */
export interface Picks {
  /** Its folder, or "" for a chat without one. */
  project?: string;
  lead?: LeadPick;
  /** The saved members of a classic chat, by their configs. */
  members?: readonly string[];
}

export interface MemberOption {
  id: string;
  name: string;
  /** Its role and CLI, and where it runs. */
  about: string[];
  checked: boolean;
  /** Why it cannot be added or taken off now. */
  reason?: string;
}

/** A chat of the classic view: who is in it, and who could be. */
export interface MembersSetup {
  lead: ChatParticipant;
  chosen: NewChatMemberOption[];
  options: MemberOption[];
  /** Who can be named with "@" in the first message. */
  nameable: Member[];
  /** Chosen, but on a machine without this project. */
  left: string[];
}

export interface Setup {
  /** "" for none. */
  project: string;
  /** What runs the chat: its main session, or in the classic view its members. */
  lead?: LeadSetup;
  members?: MembersSetup;
  /** Another provider runs the chat than the one saved in Settings. */
  note?: string;
  /** Why the chat cannot be started so. */
  refusal?: string;
}

export const projectsOf = ({ projects, defaultProject }: HubNewChatOptions): HubNewChatOptions["projects"] =>
  !defaultProject || projects.some(({ path }) => path === defaultProject) ? projects : [{ path: defaultProject, label: projectLabelForPath(defaultProject) }, ...projects];

/** A computer from before 2026-11-22 may start chats in the classic view, and one from before the main session knows no other. */
const isClassic = (options: HubNewChatOptions): boolean => options.defaultChatView === "classic" || leadOf(options).roleConfigId !== MAIN_SESSION_ROLE_ID;

/** No words call a member the main session: it goes by its provider. */
export const nameOf = ({ roleConfigId, hostLabel, kind, handle }: ChatParticipant): string => {
  if (roleConfigId === MAIN_SESSION_ROLE_ID) return hostLabel ?? cliProviderMetadata(kind).label;
  return roleConfigId === CHAT_DELIVERY_POLICY_OPTIONS.administratorRoleId ? "Chat Assistant" : `@${handle}`;
};

const membersSetup = ({ options, roles, machines }: Offered, project: string, message: string, picked: readonly string[]): { members: MembersSetup; refusal?: string } => {
  const lead = leadOf(options);
  const fits = (member: NewChatMemberOption): boolean => newChatMemberFitsProject(member, project);
  const offered = options.members.filter(fits).sort((one, other) => other.uses - one.uses);
  const chosen = newChatPickedMembers({ members: options.members, chosenConfigIds: offered.map(({ configId }) => configId).filter((id) => picked.includes(id)), firstMessage: message });
  const named = newChatPickedMembers({ members: chosen, chosenConfigIds: [], firstMessage: message });
  const reasonOf = ({ unavailable, machineUnavailable }: NewChatMemberOption): string | undefined => unavailable ?? machineUnavailable;
  const machineOf = ({ machineId, participant }: NewChatMemberOption): string | undefined => machines[machineId ?? participant.homeMachineId ?? ""];
  const roleOf = ({ roleConfigId, kind, handle }: ChatParticipant): string =>
    roleConfigId === MAIN_SESSION_ROLE_ID ? `@${handle}` : [roles[roleConfigId], cliProviderMetadata(kind).label].filter(Boolean).join(", ");
  const placeOf = (member: NewChatMemberOption): string =>
    machineOf(member) ?? (member.participant.homeMachineId ? "A machine" : member.participant.cloudRun ? "Cloud run" : "This computer");
  const refused = chosen.find((member) => reasonOf(member) ?? !fits(member));
  return {
    members: {
      lead,
      chosen,
      options: offered.map((member) => ({
        id: member.configId,
        name: nameOf(member.participant),
        about: [roleOf(member.participant), placeOf(member)],
        checked: chosen.includes(member),
        reason: reasonOf(member) ?? (named.includes(member) ? "Named in your message" : undefined)
      })),
      nameable: [lead, ...offered.filter((member) => !reasonOf(member)).map(({ participant }) => participant)]
        .map((participant) => ({ ...memberOf(participant), displayName: nameOf(participant), roleLabel: roleOf(participant) })),
      left: options.members.filter((member) => picked.includes(member.configId) && !chosen.includes(member)).map(({ participant }) => nameOf(participant))
    },
    refusal: refused && (reasonOf(refused)
      ?? `${nameOf(refused.participant)} runs on ${machineOf(refused) ?? "a cloud machine"}, which does not have this project. Choose a project it has, or No project.`)
  };
};

/** The chat as it would be started now. `message`: the first one, in which members of a classic chat can be named. */
export const setupOf = (offered: Offered, picks: Picks, message: string): Setup => {
  const { options } = offered;
  const project = picks.project ?? options.defaultProject ?? "";
  if (isClassic(options)) return { project, note: options.assistantNote, ...membersSetup(offered, project, message, picks.members ?? []) };
  const lead = leadSetup(offered, project, picks.lead);
  const isOffered = lead.participant.kind === leadOf(options).kind && lead.participant.hostId === leadOf(options).hostId;
  return { project, lead, refusal: lead.refusal, note: isOffered ? options.assistantNote : undefined };
};

/** The chat and its first message, which the queue keeps together or not at all. */
export const entriesOf = ({ options }: Offered, { project, lead, members }: Setup, { text = "", files = [] }: Draft): NewEntry[] => {
  const content = text.trim();
  return startChat({
    title: newChatTitle(content, files[0]?.filename, files[0]?.kind !== "file"),
    participants: newChatParticipants({
      mainSession: lead?.participant ?? leadOf(options),
      members: members?.chosen ?? [],
      chosenConfigIds: members?.chosen.map(({ configId }) => configId) ?? [],
      firstMessage: "",
      newId: () => crypto.randomUUID(),
      project
    }),
    repoPath: project || undefined,
    chatView: options.defaultChatView
  }, { content, ...(files.length > 0 ? { attachments: files } : {}) });
};
