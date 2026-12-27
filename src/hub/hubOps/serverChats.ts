import { randomUUID } from "node:crypto";
import type { HubFeedEntry, HubOpEffect, HubOpResult } from "../../shared/hubOps";
import type { HubDevice } from "../../shared/hubProtocol";
import { DEFAULT_CHAT_VIEW, MAIN_SESSION_ROLE_ID, isMainSessionParticipant } from "../../shared/mainSession";
import type { ChatParticipant, Conversation } from "../../shared/types";
import { approvedRequests, newChatAllowed, withDelegator, withoutComputerOnlyFields } from "../hubMachineScope";
import { participantsOf } from "../hubMachineScope/records";
import { conversationFields, homeDeviceId, withMainSessionNamed } from "./chatRecords";
import { HUB_SERVER_WRITER } from "./constants";
import type { HubOpsDependencies } from "./dependencies";
import type { HubOpsModules } from "./modules";
import type { HubOpApplied } from "./types";

/** A chat the main session of another one starts (app_chat_create). */
export interface ServerChatStart {
  chatId: string;
  title: string;
  /** Its first message: what the User approved with it, when it needed her. */
  text: string;
  mainSession: ChatParticipant;
  from: { conversationId: string; participantId: string };
}

/** Why a chat asked for again (its first asking was cut short) is not made. */
export const SERVER_CHAT_EXISTS = "This chat already exists.";

/**
 * Chats the server starts for a main session, on the computer and on a cloud
 * machine alike. The project is that chat's own, read from the server's copy.
 * A computer raised the User's card itself; a machine is held to what its
 * main session may do without one, or to her approval of this very chat
 * (newChatAllowed). Run in the queue of operations.
 */
export class ServerChats {
  constructor(
    private readonly ops: Pick<HubOpsModules, "chatCache" | "memberRules">,
    private readonly deps: Pick<HubOpsDependencies, "now" | "storage">
  ) {}

  async start(device: HubDevice, asked: ServerChatStart): Promise<{ applied: HubOpApplied } | { refused: string }> {
    if (await this.deps.storage.conversationTombstones().isDeleted(asked.chatId)) return { refused: "User deleted this chat." };
    if (await this.ops.chatCache.load(asked.chatId)) return { refused: SERVER_CHAT_EXISTS };
    const from = await this.ops.chatCache.load(asked.from.conversationId);
    const requester = participantsOf(from?.metadata?.participants).find((member) => member.id === asked.from.participantId);
    if (!from || !requester || !isMainSessionParticipant(from.metadata, requester.id)) return { refused: "Only a chat's main session starts chats." };
    if (asked.mainSession.roleConfigId !== MAIN_SESSION_ROLE_ID) return { refused: "A chat starts with its main session." };
    const store = this.deps.storage.hubOps();
    let approval: string | undefined;
    if (device.role === "machine") {
      const approved = approvedRequests(await store.userApprovals(from.id, device.deviceId), await store.usedGrants(from.id));
      const allowed = newChatAllowed(asked, requester, approved, await this.ops.memberRules.memberRules());
      if (!allowed) return { refused: "It needs User's approval: a cloud machine starts a chat by itself only on that machine and with no more rights than its main session has." };
      approval = allowed.approval;
    }
    const at = this.deps.now().toISOString();
    const mainSession = withDelegator(withoutComputerOnlyFields(asked.mainSession).member, undefined);
    const fields = withMainSessionNamed(conversationFields({
      title: asked.title,
      kind: "chat",
      createdAt: at,
      ...(from.repoPath ? { repoPath: from.repoPath } : {}),
      metadata: {
        participants: [mainSession],
        mainSessionParticipantId: mainSession.id,
        chatView: DEFAULT_CHAT_VIEW,
        subagentProviders: { entries: [] },
        // Named by who started it: the first answer does not name it again.
        autoTitle: { source: "manual", title: asked.title, appliedAt: at }
      }
    }));
    const conversation: Conversation = {
      id: asked.chatId, ...fields, updatedAt: at, messages: [], findings: [],
      metadata: { participantSessions: [], warnings: [], running: false, ...fields.metadata } as Conversation["metadata"]
    };
    // Its first message would wake nobody: no chat is made for it.
    const devices = await this.deps.storage.hub().devices();
    if (!homeDeviceId(conversation, mainSession.id, devices)) return { refused: "The cloud machine it would run on is not on your server's roster." };
    const modes = await this.ops.memberRules.cliModesRefusal(conversation, [mainSession.id], devices);
    if (modes) return { refused: modes };
    const opId = randomUUID();
    const seq = (await store.head()) + 1;
    const effect: HubOpEffect = { kind: "conversation.create", conversation: fields, updatedAt: at };
    const result: HubOpResult = { opId, status: "accepted", seq };
    const entry: HubFeedEntry = { seq, opId, deviceId: HUB_SERVER_WRITER, conversationId: asked.chatId, acceptedAt: at, effect };
    await this.ops.chatCache.save(conversation, { result, entry }, approval ? (condition) => store.useGrantsSql(from.id, [approval], at, condition) : undefined);
    return { applied: { deviceId: HUB_SERVER_WRITER, entry, conversation } };
  }
}
