import type { Attached, AttachedInputs, ChatImageAttachment, ChatParticipant } from "../../../../shared/types";
import { CHAT_ATTACHMENTS_MAX_TOTAL_BYTES, CHAT_FILE_MAX_ATTACHMENTS } from "../constants";
import type { ChatModules } from "../modules";
import { formatBytes } from "./imageRecords";

/** What the User attached to one text of hers, among the chat's files now. */
export interface TakenAttachments {
  attached: Attached;
  /** Takes them off this device again: the text did not go. */
  drop: (reason: string, cause: unknown) => Promise<void>;
}

/** Takes in what goes with one text of the User's, as much as one message of hers takes. `kept`: pictures
 *  that go with it and are the chat's already: nothing that fails takes them away. */
export async function takeAttached(
  { attachments }: Pick<ChatModules, "attachments">, conversationId: string, { imageAttachments, fileAttachments }: AttachedInputs, kept: readonly ChatImageAttachment[] = []
): Promise<TakenAttachments> {
  if ((imageAttachments?.length ?? 0) + (fileAttachments?.length ?? 0) > CHAT_FILE_MAX_ATTACHMENTS) {
    throw new Error(`Too many attachments. Attach at most ${CHAT_FILE_MAX_ATTACHMENTS} files per message.`);
  }
  const prepared = [await attachments.prepareImageAttachments(conversationId, imageAttachments)] as Array<Parameters<typeof attachments.rollbackPreparedImageAttachments>[1]>;
  const pictures = [...prepared[0]!.attachments as ChatImageAttachment[], ...kept];
  const drop: TakenAttachments["drop"] = async (reason, cause) => {
    for (const one of prepared) await attachments.rollbackPreparedImageAttachments(conversationId, one, reason, cause);
  };
  try {
    const files = await attachments.prepareFileAttachments(conversationId, fileAttachments);
    prepared.push(files);
    const totalBytes = [...pictures, ...files.attachments].reduce((sum, item) => sum + item.sizeBytes, 0);
    if (totalBytes > CHAT_ATTACHMENTS_MAX_TOTAL_BYTES) {
      throw new Error(`AttachmentsTooLarge. Problem: attachments total ${formatBytes(totalBytes)}. Cause: a message accepts up to ${formatBytes(CHAT_ATTACHMENTS_MAX_TOTAL_BYTES)} of attachments. Fix: attach fewer or smaller files.`);
    }
    return { attached: { ...(pictures.length > 0 ? { imageAttachments: pictures } : {}), ...(files.attachments.length > 0 ? { fileAttachments: files.attachments } : {}) }, drop };
  } catch (error) {
    await drop("FileAttachmentPersistFailed", error);
    throw error;
  }
}

/** Throws where the User's server, or the machine of a member they are for, cannot take files that are no pictures yet. */
export async function assertFilesReach({ serverLink, machineSupport }: Pick<ChatModules, "serverLink" | "machineSupport">, { fileAttachments }: Attached, members: readonly ChatParticipant[]): Promise<void> {
  if (!fileAttachments?.length) return;
  if (await serverLink.current?.fileAttachmentsSupported?.() === false) {
    throw new Error("Your server runs an older program that cannot store attached files yet. Update your server in Settings and send again.");
  }
  for (const member of members) {
    const refusal = machineSupport.machineFileAttachmentsRefusal(member);
    if (refusal) throw new Error(refusal);
  }
}
