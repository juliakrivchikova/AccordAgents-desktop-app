import { useEffect, useState } from "react";

import { t, type AppText } from "@/renderer/lib/i18n";
import {
  forkFromMessageMember, forkFromMessagePoint, forkFromMessageRefusal, forkToNewChatReasonInChat, forkToNewChatSupportFromHello
} from "../../../shared/forkToNewChat";
import type { MachineListResult } from "../../../shared/machineLink";
import { mainSessionParticipantId } from "../../../shared/mainSession";
import type { AgentHealth, AppSettings, ChatMessage, ChatParticipant, Conversation } from "../../../shared/types";
import { chatParticipants } from "./chat-message-metadata";

/** What a machine's program said it can do for a fork, by its last hello. */
export type MachineForkHello = { forkToNewChatSupported?: boolean; antigravityForkSupported?: boolean; exactForkCutSupported?: boolean } | undefined;

/** Each machine's program, by the last hello it sent this computer: whether
 *  it starts a chat's main session from a copy of a member's session of
 *  each CLI, and one cut exactly at a message. */
export function machineForkSupportFrom(result: MachineListResult | undefined): Map<string, MachineForkHello> {
  const support = new Map<string, MachineForkHello>();
  for (const machine of result?.machines ?? []) {
    support.set(machine.id, result?.status.find((item) => item.machineId === machine.id)?.lastHello ?? machine.lastHello);
  }
  return support;
}

/** What each machine's program can do for Fork to new chat, kept current. */
export function useMachineForkSupport(): ReadonlyMap<string, MachineForkHello> {
  const [support, setSupport] = useState<ReadonlyMap<string, MachineForkHello>>(() => new Map());
  useEffect(() => {
    const bridge = typeof window === "undefined" ? undefined : window.consensus;
    if (!bridge?.listMachines) return;
    let alive = true;
    void bridge.listMachines().then((result) => { if (alive) setSupport(machineForkSupportFrom(result)); }).catch(() => undefined);
    const off = bridge.onMachinesUpdated?.((result) => setSupport(machineForkSupportFrom(result)));
    return () => { alive = false; off?.(); };
  }, []);
  return support;
}

/** Why the menus offer Fork to new chat disabled for this member, in the
 *  words the service refuses it with; undefined when it can be chosen. */
export function forkToNewChatReasonFor(
  participant: ChatParticipant,
  conversation: Pick<Conversation, "metadata" | "messages">,
  agents: AgentHealth[],
  settings: Pick<AppSettings, "providers" | "cliProviderHosts">,
  machineSupport: ReadonlyMap<string, MachineForkHello>,
  clean = false
): AppText | undefined {
  return forkToNewChatReasonInChat({
    participant,
    conversation,
    agents,
    providers: settings.providers ?? [],
    hosts: settings.cliProviderHosts ?? [],
    machineSupport: (machineId, kind) => forkToNewChatSupportFromHello(machineSupport.get(machineId), kind),
    clean
  });
}

/** Fork from here under a message (forkFromMessagePoint): the member it
 *  copies, whether the message is the User's (its text waits in the new
 *  chat's composer), and why it cannot be done now, in the words the
 *  service refuses it with. */
export interface MessageForkCheck {
  participantId: string;
  kind: "user" | "reply";
  reason?: string;
}

/** Fork from here under this message of the chat as it is shown; undefined
 *  where it is not offered. A message outside the messages shown is judged
 *  by the service when it is chosen. */
export function messageForkCheck(
  conversation: Conversation,
  message: ChatMessage,
  agents: AgentHealth[],
  settings: Pick<AppSettings, "providers" | "cliProviderHosts">,
  machineSupport: ReadonlyMap<string, MachineForkHello>
): MessageForkCheck | undefined {
  // Most messages are not offered it: told without reading the chat.
  if (conversation.kind !== "chat" || !forkFromMessageMember(message)) return undefined;
  const point = forkFromMessagePoint(conversation.messages, message.id);
  const member = point ? chatParticipants(conversation).find((participant) => participant.id === point.participantId) : undefined;
  if (!point || !member) return undefined;
  const rawReason = forkToNewChatReasonFor(member, conversation, agents, settings, machineSupport, !point.seen) ??
    forkFromMessageRefusal(point, member, (machineId) => forkToNewChatSupportFromHello(machineSupport.get(machineId), member.kind, "exactCut"));
  const reason = rawReason ? t(rawReason) : undefined;
  return { participantId: member.id, kind: point.kind, ...(reason ? { reason } : {}) };
}

/** A chat's Fork (the sidebar's): its main session, and why it cannot be
 *  copied into a new chat now (undefined when it can). */
export interface ChatForkCheck {
  participantId?: string;
  /** In the User's language already, as MessageForkCheck's. */
  reason?: string;
}

const CHAT_FORK_NO_MAIN_SESSION = "This chat has no main session. Fork one of its members instead.";

/** The sidebar's Fork of a chat, by the rule and words of its members' Fork
 *  to new chat applied to its main session. */
export function chatForkCheck(
  conversation: Conversation | undefined,
  agents: AgentHealth[],
  settings: Pick<AppSettings, "providers" | "cliProviderHosts">,
  machineSupport: ReadonlyMap<string, MachineForkHello>
): ChatForkCheck {
  if (!conversation || conversation.kind !== "chat") return { reason: t("Chat conversation was not found.") };
  const mainId = mainSessionParticipantId(conversation.metadata);
  const main = chatParticipants(conversation).find((participant) => participant.id === mainId);
  if (!main) return { reason: t(CHAT_FORK_NO_MAIN_SESSION) };
  const reason = forkToNewChatReasonFor(main, conversation, agents, settings, machineSupport);
  return { participantId: main.id, ...(reason ? { reason: t(reason) } : {}) };
}
