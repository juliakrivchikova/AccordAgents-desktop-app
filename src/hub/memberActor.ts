import type { StorageService } from "../main/services/storage";
import type { HubDevice } from "../shared/hubProtocol";
import type { ChatParticipant, Conversation } from "../shared/types";
import { homeDeviceId } from "./hubOps";
import { normalizeHandle } from "./taskMembers";

/** A member a device asks something for, as the server's own copy of its
 *  chat has it. */
export interface MemberActor {
  kind: "member";
  deviceId: string;
  /** "@handle", what others read as its name. */
  by: string;
  conversationId: string;
  participantId: string;
  handle: string;
  /** Its chat's project folder, "" without one. */
  project: string;
}

export interface MemberActorRefusal {
  code: "invalid_request" | "access_denied";
  message: string;
}

/**
 * The member a request is for, never taken from what the device says of it:
 * it is in that chat and runs on the device that asks. `words` name what is
 * asked, for the refusal ("A task request", "reads and changes tasks").
 */
export async function memberActorOf(
  storage: StorageService,
  device: HubDevice,
  ref: { conversationId?: unknown; participantId?: unknown },
  words: { request: string; does: string }
): Promise<MemberActor | MemberActorRefusal> {
  if (typeof ref.conversationId !== "string" || typeof ref.participantId !== "string" || !ref.conversationId || !ref.participantId) {
    return { code: "invalid_request", message: `${words.request} names the chat and the member it is for.` };
  }
  // The chat's members and project only: a chat's body can be megabytes.
  const chat = await storage.conversationAccess(ref.conversationId);
  if (!chat || chat.kind !== "chat") return { code: "access_denied", message: "The server has no such chat (yet)." };
  const participants = chat.participants as ChatParticipant[];
  const participant = participants.find((item) => item?.id === ref.participantId);
  if (!participant) return { code: "access_denied", message: "This member is not in the chat." };
  const devices = await storage.hub().devices();
  if (homeDeviceId({ metadata: { participants } } as unknown as Conversation, participant.id, devices) !== device.deviceId) {
    return { code: "access_denied", message: `@${participant.handle} runs on another device; only that device ${words.does} for it.` };
  }
  const handle = normalizeHandle(participant.handle);
  return {
    kind: "member", deviceId: device.deviceId, by: `@${handle}`, conversationId: ref.conversationId, participantId: participant.id, handle,
    project: typeof chat.repoPath === "string" ? chat.repoPath.trim() : ""
  };
}
