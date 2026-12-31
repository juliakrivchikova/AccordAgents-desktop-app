import type { MachineListResult } from "../../../shared/machineLink";
import type { ChatParticipant, ChatParticipantChangeRequest, ChatRosterChangeParticipantInput, CliProviderHost } from "../../../shared/types";
import { cliProviderHostForParticipant } from "../../../shared/cliProviderHosts";
import { t, useLocale } from "@/renderer/lib/i18n";
import { MarkdownText } from "../content/markdown-text";
import { ChatAppToolNewChatBrief } from "./chat-app-tool-new-chat";
import { ChatMemberComposerControls, type ChatModelAccessPatch, type ChatModelAccessValue } from "./chat-model-access-picker";
import { machineIdOf, machineOf, useMachineList } from "./use-cli-start-defaults";

type Place = Pick<ChatRosterChangeParticipantInput, "homeMachineId" | "cloudRun">;

/** A card that only adds new members: in a chat with a main session a
 *  delegation's (Delegation.askForMember); members' own additions are
 *  refused there (RosterTools.requestParticipantChangeFromTool). */
export function addsNewMembersOnly(request: ChatParticipantChangeRequest | undefined): request is ChatParticipantChangeRequest {
  return Boolean(request && request.operations.length > 0 && request.operations.every((operation) => operation.type === "add_new_participant_to_chat"));
}

/**
 * The card asking to add a member, in a chat with a main session (the
 * User's mockup, 2026-12-22): the new member's chips as under the composer
 * (model with its effort, permission mode, where it runs), changed right
 * here with the same menus, and nothing else. No role, no handle, no form:
 * «Нижняя форма целиком, ни при каких условиях не должна открываться».
 */
export const ChatAppToolMemberAddition = (props: {
  request: ChatParticipantChangeRequest;
  hosts: CliProviderHost[];
  disabled: boolean;
  onChange: (request: ChatParticipantChangeRequest) => void;
}): JSX.Element => (
  <div className="chat-app-tool-review-stack">
    {props.request.newChat && <ChatAppToolNewChatBrief newChat={props.request.newChat} />}
    {props.request.operations.map((operation, index) => operation.type !== "add_new_participant_to_chat" ? null : (
      <div className="chat-app-tool-review-block is-participant-review" key={`${operation.participant.handle}-${index}`}>
        <ChatMemberComposerControls
          value={accessValueOf(operation.participant, props.hosts)}
          disabled={props.disabled}
          // Where it runs is hers to change on a delegation's card and a new chat's (withHerCardChoices).
          runsOn={props.request.delegation || props.request.newChat ? {} : undefined}
          withoutPlanUsage
          testId="chat-member-addition"
          onChange={(patch) => props.onChange(withParticipantPatch(props.request, index, patch))}
        />
      </div>
    ))}
  </div>
);

/** Why the card asks: where the member runs when that is not where the
 *  main session runs, said from the card's own Runs on choice, then the
 *  main session's own reason. */
export const ChatAppToolMemberAdditionReason = (props: { request: ChatParticipantChangeRequest; mainSession?: ChatParticipant }): JSX.Element | null => {
  useLocale();
  const machines = useMachineList();
  const text = memberAdditionReason(props.request, props.mainSession, machines);
  return text ? <div className="chat-app-tool-approval-reason"><MarkdownText content={text} /></div> : null;
};

// The sentence an older version wrote into the card's reason itself,
// naming a handle (a card raised on a machine not updated yet); the card
// now says where it runs from its Runs on choice.
const RAISED_PLACE_SENTENCE = /^Runs on (?:the machine "[^"]*"|your computer), not where @\S+ runs\.\s*/;

export function memberAdditionReason(request: ChatParticipantChangeRequest, mainSession: Place | undefined, machines: MachineListResult): string | undefined {
  const first = request.operations[0];
  const member = first?.type === "add_new_participant_to_chat" ? first.participant : undefined;
  // A delegation's card and a new chat's are the main session's own (Delegation.askForMember, CrossChat.askForChat).
  const place = (request.delegation || request.newChat) && member && mainSession && !samePlace(member, mainSession)
    ? t("Runs on {place}, not where the main session runs.", { place: placeName(member, machines) })
    : undefined;
  const own = request.reason?.replace(RAISED_PLACE_SENTENCE, "").trim();
  return [place, own].filter(Boolean).join(" ") || undefined;
}

function samePlace(a: Place, b: Place): boolean {
  return (a.homeMachineId ?? "") === (b.homeMachineId ?? "") && Boolean(a.cloudRun) === Boolean(b.cloudRun) &&
    (a.cloudRun?.instanceId ?? "") === (b.cloudRun?.instanceId ?? "");
}

function placeName(place: Place, machines: MachineListResult): string {
  const name = machineOf(machines, machineIdOf(place, machines))?.name;
  if (place.cloudRun) return name ?? t("Cloud run");
  return place.homeMachineId ? name ?? t("another machine") : t("this computer");
}

function accessValueOf(participant: ChatRosterChangeParticipantInput, hosts: CliProviderHost[]): ChatModelAccessValue {
  const host = cliProviderHostForParticipant(participant.kind, participant.hostId, hosts);
  return {
    kind: participant.kind,
    handle: participant.handle,
    hostId: participant.hostId,
    hostLabel: host?.label,
    hostVendor: host?.vendor,
    model: participant.model,
    reasoningEffort: participant.reasoningEffort,
    agentMode: participant.agentMode,
    permissions: participant.permissions,
    homeMachineId: participant.homeMachineId,
    cloudRun: participant.cloudRun
  };
}

/** One chip's choice on the card's draft: "" puts a model or effort back
 *  to the CLI's own, as under the composer. */
export function withParticipantPatch(request: ChatParticipantChangeRequest, index: number, patch: ChatModelAccessPatch): ChatParticipantChangeRequest {
  const { model, reasoningEffort, ...rest } = patch;
  return {
    ...request,
    operations: request.operations.map((operation, at) => at !== index || operation.type !== "add_new_participant_to_chat" ? operation : {
      ...operation,
      participant: {
        ...operation.participant,
        ...rest,
        ...("model" in patch ? { model: model || undefined } : {}),
        ...("reasoningEffort" in patch ? { reasoningEffort: reasoningEffort || undefined } : {})
      }
    })
  };
}
