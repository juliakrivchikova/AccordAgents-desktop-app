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
import { leadOf, leadSetup, type LeadPick, type LeadSetup, type Offered, type Refusal } from "./lead";

/** What she chose here for the chat. The rest is as her computer offers it. */
export interface Picks {
  /** Its folder, or "" for a chat without one. */
  project?: string;
  lead?: LeadPick;
  /** The saved members of a classic chat, by their configs. */
  members?: readonly string[];
  /** Whom the last change of the project took out of it, by name. */
  leftOut?: readonly string[];
}

export interface MemberOption {
  id: string;
  /** As the phone shows any member; its name here is the one it goes by. */
  member: Member;
  /** Its handle, or its role and CLI, and where it runs. */
  about: string[];
  checked: boolean;
  /** Why it cannot be added or taken off now. */
  reason?: string;
}

/** A chat of the classic view: who is in it, and who could be. */
export interface MembersSetup {
  /** The first is always in: the chat's own member. */
  options: MemberOption[];
  /** Who starts in it besides the chat's own. */
  chosen: NewChatMemberOption[];
  /** Who can be named with "@" in the first message. */
  nameable: Member[];
}

export interface Setup {
  /** "" for none. */
  project: string;
  /** What runs the chat: its main session, or in the classic view its members. */
  lead?: LeadSetup;
  members?: MembersSetup;
  /** Another provider runs the chat than the one saved in Settings. */
  note?: string;
  refusal?: Refusal;
}

export const projectsOf = ({ projects, defaultProject }: HubNewChatOptions): HubNewChatOptions["projects"] =>
  !defaultProject || projects.some(({ path }) => path === defaultProject) ? projects : [{ path: defaultProject, label: projectLabelForPath(defaultProject) }, ...projects];

/** A computer from before 2026-11-22 may start chats in the classic view, and one from before the main session knows no other. */
const isClassic = (options: HubNewChatOptions): boolean => options.defaultChatView === "classic" || leadOf(options).roleConfigId !== MAIN_SESSION_ROLE_ID;

/** No words call a member the main session: it goes by its provider. */
const nameOf = ({ roleConfigId, hostLabel, kind, handle }: ChatParticipant): string => {
  if (roleConfigId === MAIN_SESSION_ROLE_ID) return hostLabel ?? cliProviderMetadata(kind).label;
  return roleConfigId === CHAT_DELIVERY_POLICY_OPTIONS.administratorRoleId ? "Chat Assistant" : `@${handle}`;
};

type Placed = Pick<NewChatMemberOption, "participant" | "machineId">;

const membersSetup = ({ options, roles, machines }: Offered, project: string, message: string, picked: readonly string[]): { members: MembersSetup; refusal?: Refusal } => {
  const lead = leadOf(options);
  const fits = (member: NewChatMemberOption): boolean => newChatMemberFitsProject(member, project);
  const offered = options.members.filter(fits).sort((one, other) => other.uses - one.uses);
  const chosen = newChatPickedMembers({ members: options.members, chosenConfigIds: offered.map(({ configId }) => configId).filter((id) => picked.includes(id)), firstMessage: message });
  const named = newChatPickedMembers({ members: chosen, chosenConfigIds: [], firstMessage: message });
  const reasonOf = ({ unavailable, machineUnavailable }: NewChatMemberOption): string | undefined => unavailable ?? machineUnavailable;
  const machineOf = ({ machineId, participant }: Placed): string | undefined => machines[machineId ?? participant.homeMachineId ?? ""];
  const shown = (participant: ChatParticipant): Member => ({
    ...memberOf(participant),
    displayName: nameOf(participant),
    roleLabel: participant.roleConfigId === MAIN_SESSION_ROLE_ID ? `@${participant.handle}`
      : [roles[participant.roleConfigId], cliProviderMetadata(participant.kind).label].filter(Boolean).join(", "),
    isAssistant: participant.roleConfigId === CHAT_DELIVERY_POLICY_OPTIONS.administratorRoleId
  });
  const optionOf = (id: string, member: Placed, checked: boolean, reason?: string): MemberOption => {
    const drawn = shown(member.participant);
    const place = machineOf(member) ?? (member.participant.homeMachineId ? "A machine" : member.participant.cloudRun ? "Cloud run" : "This computer");
    return { id, member: drawn, about: [drawn.roleLabel, place], checked, reason };
  };
  const refused = chosen.find((member) => reasonOf(member) ?? !fits(member));
  const reason = refused && reasonOf(refused);
  return {
    members: {
      options: [
        optionOf("", { participant: lead }, true, "Always in the chat"),
        ...offered.map((member) => optionOf(member.configId, member, chosen.includes(member), reasonOf(member) ?? (named.includes(member) ? "Named in your message" : undefined)))
      ],
      chosen,
      nameable: [lead, ...offered.filter((member) => !reasonOf(member)).map(({ participant }) => participant)].map(shown)
    },
    refusal: refused && (reason ? { words: reason } : {
      words: `${nameOf(refused.participant)} runs on ${machineOf(refused) ?? "a cloud machine"}, which does not have this project. Choose a project it has, or No project.`,
      ofProject: true
    })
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

/** Another project: a member whose machine does not have it is out, and stays out when she comes back to the one before. */
export const inProject = ({ options }: Offered, { members = [], ...picks }: Picks, project: string): Picks => {
  const out = options.members.filter((member) => members.includes(member.configId) && !newChatMemberFitsProject(member, project));
  return { ...picks, project, members: members.filter((id) => !out.some(({ configId }) => configId === id)), leftOut: out.map(({ participant }) => nameOf(participant)) };
};

/** The chat and its first message, which the queue keeps together or not at all, and who is in it. */
export const entriesOf = ({ options }: Offered, { project, lead, members }: Setup, { text = "", files = [] }: Draft): { entries: NewEntry[]; participants: ChatParticipant[] } => {
  const content = text.trim();
  const participants = newChatParticipants({
    mainSession: lead?.participant ?? leadOf(options),
    members: members?.chosen ?? [],
    chosenConfigIds: members?.chosen.map(({ configId }) => configId) ?? [],
    firstMessage: "",
    newId: () => crypto.randomUUID(),
    project
  });
  const entries = startChat({
    title: newChatTitle(content, files[0]?.filename, files[0]?.kind !== "file"),
    participants,
    repoPath: project || undefined,
    chatView: options.defaultChatView
  }, {
    content,
    // A main session is written to whatever "@" the words hold: an address, a package.
    ...(lead ? { targetParticipantIds: [participants[0]!.id] } : {}),
    ...(files.length > 0 ? { attachments: files } : {})
  });
  return { entries, participants };
};
