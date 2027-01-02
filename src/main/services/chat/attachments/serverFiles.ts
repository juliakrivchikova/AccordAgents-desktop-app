import type { DeviceEventBlobReference } from "../../../../shared/deviceEventBlobs";
import { attachedFiles } from "../../../../shared/attached";
import { isStoredChatImage } from "../../../../shared/chatAttachments";
import { answerFiles, type HubApprovalCardPayload } from "../../../../shared/hubCards";
import { chatInterimPostAttachmentIds } from "../../../../shared/interimPosts";
import type { HubOp } from "../../../../shared/hubOps";
import type { TaskCopyRow } from "../../../../shared/serverMove";
import { TASK_FILES_CHAT, type HubTasksRequest } from "../../../../shared/tasks";
import type { AddArtifactFileRequest, Attached, ChatAttachment, ChatUserQuestionSet } from "../../../../shared/types";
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
 * (interimPosts.ts), and what the User added to a message of hers in the queue; a chat, or its papers, moving to a server come whole.
 */
function attachmentsOf(op: HubOp): ChatAttachment[] {
  switch (op.kind) {
    case "message.create":
      return [...listed(op.message.metadata?.imageAttachments), ...listed(op.message.metadata?.fileAttachments)];
    case "message.update": {
      // Her queued message, with what she added to it as she edited it.
      if (op.message.role === "user") return op.message.metadata?.editedAt ? attachedFiles(op.message.metadata) : [];
      const posted = chatInterimPostAttachmentIds(op.message);
      return listed(op.message.metadata?.imageAttachments).filter((attachment) => posted.has(attachment?.id));
    }
    case "chat.import":
      return op.messages.flatMap((message) => [...listed(message.metadata?.imageAttachments), ...listed(message.metadata?.fileAttachments)]);
    case "artifact.file.add":
      return [(op.request as unknown as AddArtifactFileRequest).file];
    case "card.raise":
      return optionPictures(chatUserQuestionSet((op.card as Partial<HubApprovalCardPayload>).approval?.request)?.questions);
    case "card.answer":
      return answerFiles(op.answer);
    case "turn.edit":
      return attachedFiles(op.attached);
    case "artifact.import":
      return (op.rows.artifacts ?? []).flatMap(({ files }) => files ?? []);
    default:
      return [];
  }
}

export const filesOfOps = (ops: readonly HubOp[]): NamedFiles[] => ops.map((op) => ({ conversationId: op.conversationId, attachments: attachmentsOf(op) }));

/** Whether they name a file that is no picture: a server from before those keeps none. */
export const namesFiles = (ops: readonly HubOp[]): boolean => ops.some((op) => (op.kind === "card.answer" && answerFiles(op.answer).some((file) => !isStoredChatImage(file))) || (op.kind === "message.create" ? [op.message] : op.kind === "chat.import" ? op.messages : [])
  .some((message) => listed(message.metadata?.fileAttachments).length > 0));

/** The same of a request about tasks: what the User attached, and the pictures of the cards it raises, or all of it with tasks from another server. */
export function filesOfTasks(request: HubTasksRequest): NamedFiles[] {
  if (request.action === "block") return request.conversationId ? [{ conversationId: request.conversationId, attachments: optionPictures(request.cards) }] : [];
  if (request.action === "comment" || request.action === "create" || request.action === "update") return [{ conversationId: TASK_FILES_CHAT, attachments: attachedFiles(request.attached) }];
  return request.action === "import" ? [...(request.tasks ?? []).flatMap(filesOfTask), ...[...request.tasks ?? [], ...request.comments ?? []].flatMap(filesAttached)] : [];
}

/** Whether it attaches files, which a server from before them would drop without a word. */
export const attachesToTask = (request: HubTasksRequest): boolean => "attached" in request && attachedFiles(request.attached).length > 0;

const filesAttached = ({ files_json: files }: TaskCopyRow): NamedFiles[] =>
  (typeof files === "string" ? [{ conversationId: TASK_FILES_CHAT, attachments: attachedFiles(JSON.parse(files) as Attached) }] : []);

function filesOfTask({ conversation_id: conversationId, cards_json: cards }: TaskCopyRow): NamedFiles[] {
  if (typeof conversationId !== "string" || typeof cards !== "string" || !cards.includes("hubBlob")) return [];
  return [{ conversationId, attachments: (JSON.parse(cards) as Array<{ set: ChatUserQuestionSet; attached?: Attached }>).flatMap(({ set, attached }) => [...optionPictures(set.questions), ...attachedFiles(attached)]) }];
}

/** How long a file put on the server is taken to be there without putting it
 *  again: well under the day the server keeps a body nothing names yet (a
 *  message deleted since may have let it go). */
const PUT_REMEMBERED_MS = 10 * 60_000;

type KeptFiles = "fileAttachmentsSupported" | "writtenFilesSupported";

/** Where a device's files are (ChatService). */
interface FilesOnDevice {
  putServerPictures(files: readonly NamedFiles[], put: (reference: DeviceEventBlobReference, bytes: Buffer) => Promise<void>, alreadyPut: (blobHash: string) => boolean): Promise<void>;
}

/** Puts on the User's server the files that what goes to it names, before it
 *  goes. One put lately is not put again: a batch may be read or tried again. */
export class ServerFiles {
  /** By content, with when. */
  private readonly lately = new Map<string, number>();
  /** The server that said so. */
  private readonly keeps: Partial<Record<KeptFiles, HubClient>> = {};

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

  /** Whether this server keeps files that are no pictures, or what comes with any words of hers but a message; undefined when it does not say (within `timeoutMs`). */
  async supported(client: HubClient, timeoutMs?: number, what: KeptFiles = "fileAttachmentsSupported"): Promise<boolean | undefined> {
    if (this.keeps[what] === client) return true;
    const probe = client.health().catch(() => undefined);
    const health = timeoutMs
      ? await Promise.race([probe, new Promise<undefined>((resolve) => { const t = setTimeout(() => resolve(undefined), timeoutMs); t.unref?.(); })])
      : await probe;
    if (!health) return undefined;
    const supported = health[what] === true;
    if (supported) this.keeps[what] = client;
    return supported;
  }
}
