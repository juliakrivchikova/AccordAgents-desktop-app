import { chatInterimPostAttachmentIds } from "../../../../shared/interimPosts";
import type { HubOp } from "../../../../shared/hubOps";
import type { AddArtifactFileRequest, ChatAttachment } from "../../../../shared/types";

const listed = (value: unknown): ChatAttachment[] => (Array.isArray(value) ? value : []);

/**
 * What an operation names that the User's server keeps apart, by its bytes. A
 * picture is in a message from the message's creation, so an update brings
 * only those of posts made into a running reply during its turn
 * (interimPosts.ts); a chat, or its papers, moving to a server come whole.
 */
export function attachmentsOf(op: HubOp): ChatAttachment[] {
  switch (op.kind) {
    case "message.create":
      return [...listed(op.message.metadata?.imageAttachments), ...listed(op.message.metadata?.fileAttachments)];
    case "message.update": {
      const posted = chatInterimPostAttachmentIds(op.message);
      return listed(op.message.metadata?.imageAttachments).filter((attachment) => posted.has(attachment?.id));
    }
    case "chat.import":
      return op.messages.flatMap((message) => [...listed(message.metadata?.imageAttachments), ...listed(message.metadata?.fileAttachments)]);
    case "artifact.file.add":
      return [(op.request as unknown as AddArtifactFileRequest).file];
    case "artifact.import":
      return (op.rows.artifacts ?? []).flatMap(({ files }) => files ?? []);
    default:
      return [];
  }
}
