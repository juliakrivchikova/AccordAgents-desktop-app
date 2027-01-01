import type { ChatComment, ChatCommentsRequest, ChatCommentsResult, ChatMessage, CommentPlace, Conversation, DecisionPlace } from "../../../../shared/types";
import { commentPlaceName, commentQuote, isDecisionComment, mergeCommentsDone, openComments, presentRecipient, sentCommentsOf, waitingCommentsOf, withWaitingComment } from "../../../../shared/chatComments";
import { APP_COMMENT_DONE_TOOL } from "../../../../shared/appMcpToolContracts";
import { chatMessageVisualThreadRootId } from "../../../../shared/chatParticipantRequestThreads";
import { lockedChangeAnswers } from "../../../../shared/lockedChange";
import { isMainSessionChat } from "../../../../shared/mainSession";
import { chatParticipants } from "../members/identity";
import { runningReplyOf } from "../tools/runningReply";
import type { ChatAppMcpActor, ChatDispatchReplyContext, ProgressCallback } from "../types";
import type { ChatModules } from "../modules";

/**
 * The User's comments on files, changes, artifacts and replies. Until she sends
 * them they wait with the chat (metadata.waitingComments), so neither closing
 * the panel nor a restart loses one; sent, they are one message of hers to each
 * member (metadata.comments; in the classic view, in each thread), which leaves
 * the batch in the same save. The member marks each one it dealt with on its own
 * reply (metadata.commentsDone), which travels as every reply does, so a cloud
 * member's marks do too.
 */
export class ChatComments {
  /** Sends of one chat go one after another: a second press finds nothing left. */
  private readonly sending = new Map<string, Promise<unknown>>();
  /** On the User's computer: she confirms the answers that let locked text change; false when she did not. */
  confirmLockedChanges?: (answers: readonly DecisionPlace[]) => Promise<boolean>;

  constructor(private readonly chat: Pick<ChatModules, "activeRuns" | "messageSending" | "store">) {}

  async change(request: ChatCommentsRequest, signal?: AbortSignal, progress?: ProgressCallback): Promise<ChatCommentsResult> {
    const { conversationId } = request;
    if (request.action === "recipient") {
      return { to: commentRecipient(await this.chat.store.requireChat(conversationId), request.path) };
    }
    if (request.action === "send") {
      const before = this.sending.get(conversationId) ?? Promise.resolve();
      const send = before.catch(() => undefined).then(() => this.send(conversationId, request.runId, request.comment, signal, progress));
      this.sending.set(conversationId, send);
      try {
        return await send;
      } finally {
        if (this.sending.get(conversationId) === send) this.sending.delete(conversationId);
      }
    }
    return this.changeWaiting(conversationId, (waiting, conversation) => {
      if (request.action === "remove") return waiting.filter(({ id }) => id !== request.id);
      if (wasSent(conversation, request.comment)) throw new Error("This comment has already been sent.");
      return withWaitingComment(waiting, request.comment);
    });
  }

  /** Whether the User's answers to changes of locked text can go: one that allows a change only once she confirmed it is she. */
  async confirmed(changes: readonly DecisionPlace[]): Promise<boolean> {
    return changes.length === 0 || !this.confirmLockedChanges || await this.confirmLockedChanges(changes);
  }

  private async send(
    conversationId: string, runId: string, one: ChatComment | undefined, signal?: AbortSignal, progress?: ProgressCallback
  ): Promise<ChatCommentsResult> {
    const conversation = await this.chat.store.requireChat(conversationId);
    if (one && wasSent(conversation, one)) return commentsOf(conversation);
    const members = chatParticipants(conversation);
    const groups = new Map<string, { to: string; thread?: CommentThread; comments: ChatComment[] }>();
    for (const comment of one ? [one] : waitingCommentsOf(conversation.metadata)) {
      const to = presentRecipient(members, comment.to)?.id;
      if (!to) throw new Error("This chat has no member to send comments to.");
      // A decision is made when it is sent, however long it waited.
      const sent = { ...comment, to, ...(isDecisionComment(comment) ? { createdAt: new Date().toISOString() } : {}) };
      const thread = threadOf(conversation, comment.place);
      const key = thread ? `${to}-${thread.chatThreadRootId}` : to;
      groups.set(key, { to, thread, comments: [...groups.get(key)?.comments ?? [], sent] });
    }
    const changes = lockedChangeAnswers([...groups.values()].flatMap(({ comments }) => comments));
    if (!await this.confirmed(changes)) return commentsOf(conversation);
    const warnings: string[] = [];
    let after = conversation;
    for (const [key, { to, thread, comments }] of groups) {
      try {
        const sent = await this.chat.messageSending.sendMessage(
          { conversationId, content: "", comments, targetParticipantIds: [to], ...thread, runId: groups.size === 1 ? runId : `${runId}-${key}` }, signal, progress);
        warnings.push(...sent.warnings);
        after = sent.conversation;
      } catch (error) {
        // One sent at once that did not go stays with the others: her words are not lost.
        if (one) await this.changeWaiting(conversationId, (waiting) => withWaitingComment(waiting, one)).catch(() => undefined);
        throw error;
      }
    }
    return { ...commentsOf(after), warnings };
  }

  private changeWaiting(conversationId: string, change: (waiting: readonly ChatComment[], conversation: Conversation) => ChatComment[]): Promise<ChatCommentsResult> {
    return this.chat.store.withSavedConversation(conversationId, async (conversation) => {
      if (!conversation || conversation.kind !== "chat") throw new Error("Chat was not found.");
      setWaitingComments(conversation, change(waitingCommentsOf(conversation.metadata), conversation));
      await this.chat.store.saveConversation(conversation);
      return commentsOf(conversation);
    });
  }

  /** `app_comment_list` and `app_comment_done`. */
  async toolFromApp(actor: ChatAppMcpActor, toolName: string, args: unknown): Promise<Record<string, unknown>> {
    return toolName === APP_COMMENT_DONE_TOOL ? this.done(actor, args) : this.list(actor);
  }

  private async list(actor: ChatAppMcpActor): Promise<Record<string, unknown>> {
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    return { ok: true, comments: openFor(conversation, actor).map(({ id, place, text, messageId, createdAt }) => ({
      id, on: commentPlaceName(place), ...placeIds(place),
      quote: commentQuote(place), comment: text, messageId, writtenAt: createdAt
    })) };
  }

  private async done(actor: ChatAppMcpActor, args: unknown): Promise<Record<string, unknown>> {
    const ids = (args as { ids?: unknown } | undefined)?.ids;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === "string")) throw new Error("Pass ids: the comments that are done.");
    const conversation = await this.chat.store.requireChat(actor.conversationId);
    let left: string[] = [];
    await this.chat.store.withChatMutation(conversation, async () => {
      const open = openFor(conversation, actor);
      const known = new Set(open.map(({ id }) => id));
      const unknown = ids.filter((id: string) => !known.has(id));
      if (unknown.length === ids.length) {
        throw new Error(`No open comment for you has ${unknown.length === 1 ? "id" : "ids"} ${unknown.join(", ").slice(0, 300)}. Open now: ${[...known].join(", ") || "none"}.`);
      }
      const reply = runningReplyOf(conversation, actor, this.chat.activeRuns.chatRunMeta.get(actor.runId ?? "")?.pendingMessageId)?.message
        ?? lastReplyOf(conversation, actor.participantId);
      if (!reply) throw new Error("You have no reply in this chat to mark the comments on.");
      const done = ids.filter((id: string) => known.has(id));
      reply.metadata = { ...reply.metadata, commentsDone: mergeCommentsDone(reply.metadata?.commentsDone, done) };
      left = [...known].filter((id) => !done.includes(id));
      conversation.updatedAt = new Date().toISOString();
      this.chat.store.queueSnapshot(conversation);
    });
    return { ok: true, stillOpen: left };
  }
}

/** The chat's batch, or none: an empty list is not kept. */
export function setWaitingComments(conversation: Conversation, waiting: ChatComment[]): void {
  if (waiting.length > 0) conversation.metadata.waitingComments = waiting;
  else delete conversation.metadata.waitingComments;
}

type CommentThread = Required<Pick<ChatDispatchReplyContext, "threadId" | "parentMessageId" | "chatThreadRootId">>;

/** The classic view's thread the commented reply stands in: the comment and its
 *  answer go there, as from that thread's own composer. */
function threadOf(conversation: Conversation, place: CommentPlace): CommentThread | undefined {
  if (place.kind !== "reply" || isMainSessionChat(conversation.metadata)) return undefined;
  const reply = conversation.messages.find(({ id }) => id === place.messageId);
  const rootId = reply && chatMessageVisualThreadRootId(conversation, reply);
  const root = conversation.messages.find(({ id }) => id === rootId);
  return root && root !== reply ? { threadId: root.metadata?.threadId ?? root.id, parentMessageId: root.id, chatThreadRootId: root.id } : undefined;
}

/** What a member finds a comment's place by. */
function placeIds(place: CommentPlace): Record<string, unknown> {
  switch (place.kind) {
    case "file": return { path: place.path };
    case "reply": return { replyMessageId: place.messageId, ...(place.picture ? { pictureAttachmentId: place.picture.id } : {}) };
    case "artifact": return { artifactId: place.artifactId, version: place.version, ...(place.picture ? { pictureFileId: place.picture.id } : {}) };
    case "decision": return { artifactId: place.artifactId, version: place.version };
  }
}

function wasSent({ messages }: Conversation, { id }: ChatComment): boolean {
  return messages.some((message) => message.metadata?.comments?.some((sent) => sent.id === id));
}

function commentsOf(conversation: Conversation): Pick<ChatCommentsResult, "waiting" | "sent"> {
  return { waiting: waitingCommentsOf(conversation.metadata), sent: sentCommentsOf(conversation.messages, chatParticipants(conversation)) };
}

function openFor(conversation: Conversation, actor: ChatAppMcpActor): ReturnType<typeof openComments> {
  return openComments(conversation.messages, [{ id: actor.participantId }]);
}

function newest(conversation: Conversation, matches: (message: ChatMessage) => boolean): ChatMessage | undefined {
  return [...conversation.messages].reverse().find(matches);
}

function lastReplyOf(conversation: Conversation, participantId: string): ChatMessage | undefined {
  return newest(conversation, (message) => message.role === "participant" && message.participantId === participantId && !message.metadata?.serverPlaceholder);
}

/** The member who last changed the file in this chat; else the main session. */
export function commentRecipient(conversation: Conversation, path: string): string | undefined {
  const author = newest(conversation, ({ metadata }) => Boolean(metadata?.fileChanges?.files.some((file) => file.path === path)));
  return presentRecipient(chatParticipants(conversation), author?.participantId)?.id;
}
