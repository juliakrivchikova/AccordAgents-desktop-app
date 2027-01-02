import type { DeviceEventBlobReference } from "../../../../shared/deviceEventBlobs";
import type { HubApprovalCardPayload } from "../../../../shared/hubCards";
import { chatInterimPostAttachmentIds } from "../../../../shared/interimPosts";
import type { HubOp } from "../../../../shared/hubOps";
import type { TaskCopyRow } from "../../../../shared/serverMove";
import type { HubTasksRequest } from "../../../../shared/tasks";
import type { AddArtifactFileRequest, ChatAttachment, ChatUserQuestionSet } from "../../../../shared/types";
import { chatUserQuestionSet, optionPictures } from "../../../../shared/userQuestions";
import type { HubClient } from "../../hubClient";

/** Files of a chat that go to the User's server by their bytes. */
export interface NamedFiles {
  conversationId: string;
  attachments: readonly ChatAttachment[];
}

const listed = (value: unknown): ChatAttachment[] => (Array.isArray(value) ? value : []);

/**
 * What an operation names that the User's server keeps apart, by its bytes. A
 * picture is in a message from the message's creation, so an update brings
 * only those of posts made into a running reply during its turn
 * (interimPosts.ts); a chat, or its papers, moving to a server come whole.
 */
function attachmentsOf(op: HubOp): ChatAttachment[] {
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
    case "card.raise":
      return optionPictures(chatUserQuestionSet((op.card as Partial<HubApprovalCardPayload>).approval?.request)?.questions);
    case "artifact.import":
      return (op.rows.artifacts ?? []).flatMap(({ files }) => files ?? []);
    default:
      return [];
  }
}

export const filesOfOps = (ops: readonly HubOp[]): NamedFiles[] => ops.map((op) => ({ conversationId: op.conversationId, attachments: attachmentsOf(op) }));

/** Whether they name a file that is no picture: a server from before those keeps none. */
export const namesFiles = (ops: readonly HubOp[]): boolean => ops.some((op) => (op.kind === "message.create" ? [op.message] : op.kind === "chat.import" ? op.messages : [])
  .some((message) => listed(message.metadata?.fileAttachments).length > 0));

/** The same of a request about tasks: the pictures of the cards it raises, or brings with tasks from another server. */
export function filesOfTasks(request: HubTasksRequest): NamedFiles[] {
  if (request.action === "block") return request.conversationId ? [{ conversationId: request.conversationId, attachments: optionPictures(request.cards) }] : [];
  return request.action === "import" ? (request.tasks ?? []).flatMap(filesOfTask) : [];
}

function filesOfTask({ conversation_id: conversationId, cards_json: cards }: TaskCopyRow): NamedFiles[] {
  if (typeof conversationId !== "string" || typeof cards !== "string" || !cards.includes("hubBlob")) return [];
  return [{ conversationId, attachments: (JSON.parse(cards) as Array<{ set: ChatUserQuestionSet }>).flatMap(({ set }) => optionPictures(set.questions)) }];
}

/** How long a file put on the server is taken to be there without putting it
 *  again: well under the day the server keeps a body nothing names yet (a
 *  message deleted since may have let it go). */
const PUT_REMEMBERED_MS = 10 * 60_000;

/** Where a device's files are (ChatService). */
interface FilesOnDevice {
  putServerPictures(files: readonly NamedFiles[], put: (reference: DeviceEventBlobReference, bytes: Buffer) => Promise<void>, alreadyPut: (blobHash: string) => boolean): Promise<void>;
}

/** Puts on the User's server the files that what goes to it names, before it
 *  goes. One put lately is not put again: a batch may be read or tried again. */
export class ServerFiles {
  /** By content, with when. */
  private readonly lately = new Map<string, number>();
  private keepsFiles?: HubClient;

  constructor(private readonly device: () => FilesOnDevice) {}

  /** Another server has none of them. */
  forget(): void {
    this.lately.clear();
  }

  /** Whether any went up. `namesFiles`: some are no pictures. */
  async putAll(client: HubClient, files: readonly NamedFiles[], namesFiles = false): Promise<boolean> {
    if (!files.some(({ attachments }) => attachments.length)) return false;
    if (namesFiles) {
      const supported = await this.supported(client);
      if (supported === false) throw new Error("Your server runs an older program that cannot store attached files yet. Update your server in Settings and try again.");
      if (supported === undefined) throw new Error("Your server could not be reached to confirm it keeps attached files. Try again when it is back.");
    }
    let put = false;
    const now = Date.now();
    for (const [blobHash, at] of this.lately) if (now - at > PUT_REMEMBERED_MS) this.lately.delete(blobHash);
    await this.device().putServerPictures(files, async (reference, bytes) => {
      try { await client.uploadBytes(bytes, reference); } catch (error) {
        throw new Error(`An attachment could not be put on your server: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.lately.set(reference.blobHash, Date.now());
      put = true;
    }, (blobHash) => this.lately.has(blobHash));
    return put;
  }

  /** Whether this server keeps files that are no pictures; undefined when it does not say (within `timeoutMs`). */
  async supported(client: HubClient, timeoutMs?: number): Promise<boolean | undefined> {
    if (this.keepsFiles === client) return true;
    const probe = client.health().catch(() => undefined);
    const health = timeoutMs
      ? await Promise.race([probe, new Promise<undefined>((resolve) => { const t = setTimeout(() => resolve(undefined), timeoutMs); t.unref?.(); })])
      : await probe;
    if (!health) return undefined;
    const supported = health.fileAttachmentsSupported === true;
    if (supported) this.keepsFiles = client;
    return supported;
  }
}
