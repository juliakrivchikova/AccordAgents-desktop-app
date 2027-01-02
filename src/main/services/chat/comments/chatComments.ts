import type { ChatComment, ChatCommentsRequest, ChatCommentsResult, ChatImageInput, ChatMessage, CommentPlace, Conversation, DecisionComment, DecisionPlace, PaperSent, SendCommentsRequest } from "../../../../shared/types";
import { batchKey, commentImages, commentPlaceName, commentQuote, decisionKey, isDecisionComment, leftToSend, mergeCommentsDone, openComments, presentRecipient, sentAnswers, sentCommentsOf, waitingCommentsOf, withWaitingComment } from "../../../../shared/chatComments";
import { APP_COMMENT_DONE_TOOL } from "../../../../shared/appMcpToolContracts";
import { chatMessageVisualThreadRootId } from "../../../../shared/chatParticipantRequestThreads";
import { tooMuchAttached } from "../../../../shared/attached";
import { endsRequest, letsPieceChange, lockedChangeAnswers } from "../../../../shared/lockedChange";
import { isMainSessionChat } from "../../../../shared/mainSession";
import { messageDelivery } from "../../../../shared/messageDelivery";
import { waitingMessagesOfAll } from "../../../../shared/waitingMessages";
import { blobReferenceOf } from "../../hubClient";
import { chatParticipants } from "../members/identity";
import { runningReplyOf } from "../tools/runningReply";
import type { ChatAppMcpActor, ChatDispatchReplyContext, ProgressCallback } from "../types";
import type { ChatModules } from "../modules";
import type { ChatDependencies } from "../dependencies";
import { type AnsweredPaper, answeredAlone, batchOf, queuedAnswers, queuedSends, withQueued } from "./batch";

/** How long a send waits for the server's word on a message before it: one sent anew leaves its member's queue first, on another device too. */
const SERVER_SAYS_MS = 10_000;
const SERVER_SAYS_STEP_MS = 50;
/** How long her next answer waits for the one before it to have its place in the queue: later than that it goes by itself. */
const PLACED_MS = 4_000;

/**
 * The User's comments on files, changes, artifacts and replies. Until she sends
 * them they wait with the chat (metadata.waitingComments), so neither closing
 * the panel nor a restart loses one; sent, they are one message of hers to each
 * member (metadata.comments; in the classic view, in each thread), which leaves
 * the batch in the same save. The member marks each one it dealt with on its own
 * reply (metadata.commentsDone), which travels as every reply does, so a cloud
 * member's marks do too. What she picks in a paper waits in the paper itself
 * (artifacts/paperActs.ts): her Send all takes it from there. The pictures of a
 * comment are files of the chat from the moment it waits, and go with its
 * message as any picture of a message.
 */
export class ChatComments {
  /** Sends of one chat go one after another: a second press finds nothing left. */
  private readonly sending = new Map<string, Promise<unknown>>();
  /** On the User's computer: she confirms the answers that let locked text change; false when she did not. */
  confirmLockedChanges?: (answers: readonly DecisionPlace[]) => Promise<boolean>;

  /** There: the papers of a chat she answered questions of and has not sent. */
  answeredPapers?: (conversationId: string) => Promise<AnsweredPaper[]>;

  /** Pictures that went with comments she deleted or rewrote, by their paper and id, until she sends what she wrote on it: ⌘Z there puts a comment back. */
  private readonly droppedPictures = new Map<string, Map<string, Buffer>>();

  /** By a chat and its member: until her last answer sent alone has its place there (inOrder). */
  private readonly placing = new Map<string, Promise<unknown>>();

  constructor(
    private readonly chat: Pick<ChatModules, "activeRuns" | "attachments" | "host" | "messageSending" | "runCancel" | "serverLink" | "store">,
    private readonly deps: Pick<ChatDependencies, "storage">
  ) {}

  async change(request: ChatCommentsRequest, signal?: AbortSignal, progress?: ProgressCallback): Promise<ChatCommentsResult> {
    const { conversationId } = request;
    if (request.action === "recipient") {
      return { to: commentRecipient(await this.chat.store.requireChat(conversationId), request.path) };
    }
    if (request.action === "send") {
      const before = this.sending.get(conversationId) ?? Promise.resolve();
      const send = before.catch(() => undefined).then(() => this.sendAsNow(request, signal, progress));
      this.sending.set(conversationId, send);
      try {
        return await send;
      } finally {
        if (this.sending.get(conversationId) === send) this.sending.delete(conversationId);
      }
    }
    let before: readonly ChatComment[] = [];
    try {
      return await this.changeWaiting(conversationId, async (waiting, conversation) => {
        before = waiting;
        if (request.action === "remove") return waiting.filter(({ id }) => id !== request.id);
        if (wasSent(conversation, request.comment)) throw new Error("This comment has already been sent.");
        const comment = await this.withPictures(conversationId, request.comment, request.images, waiting);
        before = [...waiting, comment];
        return withWaitingComment(waiting, comment);
      });
    } finally {
      // Not before a send that may be taking them along.
      void this.dropPictures(conversationId, before, this.sending.get(conversationId));
    }
  }

  /** The comment with the pictures she has on it `now` kept in the chat, those it has while it waits as they are; without `now`, with its own, put back if they were dropped. */
  private async withPictures(conversationId: string, { images: own = [], ...comment }: ChatComment, now: ChatImageInput[] | undefined, waiting: readonly ChatComment[]): Promise<ChatComment> {
    const { attachments } = this.chat;
    let images = own;
    if (now) {
      const kept = [...waiting.find(({ id }) => id === comment.id)?.images ?? []];
      const same = now.map(({ dataBase64 }) => {
        const { blobHash } = blobReferenceOf(Buffer.from(dataBase64, "base64"));
        const index = kept.findIndex(({ hubBlob }) => hubBlob?.blobHash === blobHash);
        return index < 0 ? undefined : kept.splice(index, 1)[0];
      });
      const added = (await attachments.prepareImageAttachments(conversationId, now.filter((_input, index) => !same[index]))).attachments;
      images = same.map((picture) => picture ?? added.shift()!);
    } else if ("artifactId" in comment.place) {
      const dropped = this.droppedPictures.get(comment.place.artifactId);
      for (const picture of own) {
        const bytes = dropped?.get(picture.id);
        if (bytes) await attachments.putPictureBack(conversationId, picture, bytes);
        dropped?.delete(picture.id);
      }
    }
    return { ...comment, ...(images.length > 0 ? { images } : {}) };
  }

  /** Takes the pictures of these comments, as they were, off this device: but those the chat still has, on a comment that waits or in a message. */
  private async dropPictures(conversationId: string, before: readonly ChatComment[], after?: Promise<unknown>): Promise<void> {
    if (commentImages(before).length === 0) return;
    await after?.catch(() => undefined);
    await this.chat.store.withSavedConversation(conversationId, async (conversation) => {
      if (!conversation) return;
      const kept = new Set(commentImages([...waitingCommentsOf(conversation.metadata), ...conversation.messages.flatMap(({ metadata }) => metadata?.comments ?? [])]).map(({ id }) => id));
      for (const { images = [], place } of before) {
        for (const picture of images.filter(({ id }) => !kept.has(id))) {
          const bytes = await this.chat.attachments.dropPicture(conversationId, picture);
          if (!bytes || !("artifactId" in place)) continue;
          const dropped = this.droppedPictures.get(place.artifactId) ?? new Map<string, Buffer>();
          this.droppedPictures.set(place.artifactId, dropped.set(picture.id, bytes));
        }
      }
    }).catch(() => undefined);
  }

  /** Whether the User's answers to changes of locked text can go: one that allows a change only once she confirmed it is she. */
  async confirmed(changes: readonly DecisionPlace[]): Promise<boolean> {
    return changes.length === 0 || !this.confirmLockedChanges || await this.confirmLockedChanges(changes);
  }

  /** A batch, or one comment with the pictures it has now. */
  private async sendAsNow(request: { conversationId: string } & SendCommentsRequest, signal?: AbortSignal, progress?: ProgressCallback): Promise<ChatCommentsResult> {
    const { conversationId, comment, images, batch } = request;
    if (comment && isDecisionComment(comment)) return this.answerAlone(comment, request, signal, progress);
    // It may wait already, since a send that failed: with other pictures.
    const [before, one] = await this.chat.store.withSavedConversation(conversationId, async (conversation) => {
      const waiting = waitingCommentsOf(conversation?.metadata);
      return [waiting, comment && await this.withPictures(conversationId, comment, images, waiting)] as const;
    });
    const sending = one ? [one] : before.filter(({ place }) => batchKey(place) === batch);
    try {
      const result = await this.send(request, one, signal, progress);
      // Nothing of a paper is taken back once it is sent.
      for (const { id, place } of sending) if ("artifactId" in place && !result.waiting?.some((left) => left.id === id)) this.droppedPictures.delete(place.artifactId);
      return result;
    } finally {
      void this.dropPictures(conversationId, [...sending, ...before]);
    }
  }

  private async send(
    { conversationId, runId, batch: key = "", papers: asked = [] }: { conversationId: string } & SendCommentsRequest, one: ChatComment | undefined, signal?: AbortSignal, progress?: ProgressCallback
  ): Promise<ChatCommentsResult> {
    const conversation = await this.chat.store.requireChat(conversationId);
    if (one && wasSent(conversation, one)) return commentsOf(conversation);
    const members = chatParticipants(conversation);
    const all = one ? [one] : batchOf(waitingCommentsOf(conversation.metadata), await this.answeredPapers?.(conversationId) ?? [], members, key);
    // Pressed again before her server has the message: what is in it, with the paper it publishes, does not go twice.
    const papers = asked.filter((paper) => !isOnItsWay(paper, conversation.messages)), left = leftToSend(all, conversation.messages);
    const batch = all.filter((comment) => left.includes(comment) || isOn(papers)(comment));
    if (all.length > 0 && batch.length === 0 && papers.length === 0) return commentsOf(conversation);
    if (papers.length > 0 && batch.length === 0) throw new Error("Nothing is left to send with it: your answers went out from another device. Publish or sign the paper itself.");
    const groups = new Map<string, CommentGroup>();
    for (const comment of batch) {
      const to = presentRecipient(members, comment.to)?.id;
      if (!to) throw new Error("This chat has no member to send comments to.");
      // A decision is made when it is sent, however long it waited.
      const sent = { ...comment, to, ...(isDecisionComment(comment) ? { createdAt: new Date().toISOString(), pickedAt: comment.createdAt } : {}) };
      const thread = threadOf(conversation, comment.place);
      const key = thread ? `${to}-${thread.chatThreadRootId}` : to;
      groups.set(key, { to, thread, comments: [...groups.get(key)?.comments ?? [], sent] });
    }
    const queued = one ? [] : queuedSends(conversation.messages, key);
    for (const group of groups.values()) group.instead = queued.filter(({ metadata }) => metadata?.comments?.every(({ to }) => to === group.to) && metadata.chatThreadRootId === group.thread?.chatThreadRootId);
    const changes = lockedChangeAnswers([...groups.values()].flatMap(({ comments, instead = [] }) => withQueued(comments, instead, conversation.messages)));
    if (!await this.confirmed(changes)) return { ...commentsOf(conversation), declined: true };
    for (const [key, group] of groups) {
      const left = await Promise.all(group.instead!.map(async (message) => (await this.takeOutOfQueue(conversation, message.id) ? [message] : [])));
      group.comments = withQueued(group.comments, left.flat(), conversation.messages);
      // She is back at what its member knows.
      if (group.comments.length === 0) groups.delete(key);
    }
    if (papers.length > 0 && groups.size === 0) throw new Error("Nothing is left to send with it: your answers are the ones already sent. Publish or sign the paper itself.");
    const warnings: string[] = [];
    let after = groups.size === 0 ? await this.chat.store.requireChat(conversationId) : conversation;
    const messages = papersFirst([...groups].flatMap(([key, group]) =>
      byMessage(group.comments).map((comments, part, { length }) => ({ ...group, comments, part, key: part === 0 ? key : `${key}-${part + 1}`, goesOn: part < length - 1 }))), papers);
    const published = papersByMessage(messages, papers);
    for (const [index, { key, to, thread, comments, goesOn }] of messages.entries()) {
      try {
        const sent = await this.chat.messageSending.sendMessage({
          conversationId, content: "", comments, targetParticipantIds: [to], ...thread, runId: messages.length === 1 ? runId : `${runId}-${key}`,
          ...(one ? {} : { sentAll: goesOn ? "goes-on" as const : true as const }), ...(published.has(key) ? { papersSent: published.get(key) } : {})
        }, signal, progress);
        warnings.push(...sent.warnings);
        after = sent.conversation;
        // Refused, the message says why, and what was to go after it waits on.
        if (published.has(key) && index < messages.length - 1 && await this.isRefused(after)) return { ...commentsOf(await this.chat.store.requireChat(conversationId)), warnings };
      } catch (error) {
        // One sent at once that did not go stays with the others: her words are not lost.
        if (one) await this.changeWaiting(conversationId, (waiting) => withWaitingComment(waiting, one)).catch(() => undefined);
        throw error;
      }
    }
    return { ...commentsOf(after), warnings };
  }

  /**
   * Her answer to a question of a paper, or to a request about its locked text,
   * sent from its card: with nothing else of hers, a change of locked text once
   * she confirmed it. It stays on its card when it does not go. Its member is woken
   * once: her answers that it has not taken yet go in this message again, and
   * leave its queue only then, for what they say is done already. One it takes
   * in that very moment it reads twice: better than never.
   */
  private async answerAlone(answer: DecisionComment, { conversationId, runId }: { conversationId: string; runId: string }, signal?: AbortSignal, progress?: ProgressCallback): Promise<ChatCommentsResult> {
    const conversation = await this.chat.store.requireChat(conversationId);
    // Pressed again before the paper shows it, or sent with the batch a moment ago: a request is answered so once, and a change that is made is made.
    const isOver = sentAnswers(conversation.messages).some((sent) =>
      endsRequest(sent) && decisionKey(sent.place) === decisionKey(answer.place) && (letsPieceChange(sent) || sent.text === answer.text));
    if (isOver || leftToSend([answer], conversation.messages).length === 0) return commentsOf(conversation);
    const members = chatParticipants(conversation);
    const to = presentRecipient(members, answer.to)?.id;
    if (!to) throw new Error("This chat has no member to answer.");
    if (!await this.confirmed(lockedChangeAnswers([answer]))) return { ...commentsOf(conversation), declined: true };
    const { sent, earlier } = await this.inOrder(`${conversationId} ${to}`, async () => {
      const papers = await this.answeredPapers?.(conversationId) ?? [];
      const now = await this.chat.store.requireChat(conversationId);
      const waits = this.chat.activeRuns.isAtWork(now, to), earlier = queuedAnswers(now.messages, to);
      const comments = answeredAlone({ ...answer, to }, earlier, papers, members);
      const sent = await this.chat.messageSending.sendMessage({ conversationId, content: "", comments, targetParticipantIds: [to], runId }, signal, progress);
      return { sent, earlier, ...(waits ? { placed: this.hasPlace(sent.conversation, answer.id) } : {}) };
    });
    const { takenAlongMessageIds } = this.chat.activeRuns;
    for (const { id } of earlier) {
      takenAlongMessageIds.add(id);
      await this.takeOutOfQueue(sent.conversation, id).finally(() => takenAlongMessageIds.delete(id));
    }
    return { ...commentsOf(await this.chat.store.requireChat(conversationId)), warnings: sent.warnings };
  }

  /** Her answers sent alone to one member (`to`), one after another: each once the one before it has its place in the queue, for only there it is found and taken along. */
  private async inOrder<T extends { placed?: Promise<unknown> }>(to: string, send: () => Promise<T>): Promise<T> {
    const sending = Promise.resolve(this.placing.get(to)).then(send);
    const placing: Promise<unknown> = sending.then(({ placed }) => placed).catch(() => undefined).finally(() => { if (this.placing.get(to) === placing) this.placing.delete(to); });
    this.placing.set(to, placing);
    return sending;
  }

  /** Until the message with this answer, the last of `conversation`, has its place in its member's queue. */
  private hasPlace({ messages }: Conversation, answerId: string): Promise<unknown> {
    const message = messages.filter(({ metadata }) => metadata?.comments?.some(({ id }) => id === answerId)).at(-1);
    return this.comesTrue(async () => !message || !this.chat.activeRuns.comingMessageIds.has(message.id), PLACED_MS);
  }

  /** As her × does. False when its member has taken it: then it stays as it was sent. */
  private async takeOutOfQueue(conversation: Conversation, messageId: string): Promise<boolean> {
    const { id: conversationId, messages } = conversation;
    const waits = waitingMessagesOfAll(messages).get(messageId) ?? [];
    const here = new Set(chatParticipants(conversation).filter((member) => this.chat.host.runsHere(member)).map(({ id }) => id));
    if (waits.length === 0 || waits.some(({ participantId, runId }) => here.has(participantId) && !this.chat.activeRuns.messageWaits(runId))) return false;
    for (const { runId } of waits) this.chat.runCancel.cancelRun(runId);
    return this.comesTrue(async () => !await this.deps.storage.conversationMessageById(conversationId, messageId));
  }

  /** Whether her server refused the message that publishes, the last of `conversation`. */
  private async isRefused({ id, messages }: Conversation): Promise<boolean> {
    const publishes = messages.filter(({ metadata }) => metadata?.papersSent).at(-1);
    if (!publishes || !this.chat.serverLink.current) return false;
    let isRefused = false;
    await this.comesTrue(async () => {
      const metadata = (await this.deps.storage.conversationMessageById(id, publishes.id))?.metadata;
      isRefused = Boolean(metadata?.serverRejected);
      return isRefused || metadata?.serverSeq !== undefined;
    });
    return isRefused;
  }

  private async comesTrue(isTrue: () => Promise<boolean>, within = SERVER_SAYS_MS): Promise<boolean> {
    for (const until = Date.now() + within; Date.now() < until;) {
      if (await isTrue()) return true;
      await new Promise((resolve) => setTimeout(resolve, SERVER_SAYS_STEP_MS));
    }
    return false;
  }

  /** A message of hers from this device that did not go (taken out of the queue, or refused by her server): its comments wait again, with their pictures. Her answers are in the papers (hub/hubOps/paperAnswers.ts). */
  async giveBack(conversationId: string, { metadata }: ChatMessage): Promise<void> {
    const comments = metadata?.comments?.filter((comment) => !isDecisionComment(comment)) ?? [];
    if (comments.length === 0 || (metadata?.serverWriter && metadata.serverWriter !== this.chat.serverLink.current?.deviceId())) return;
    await this.changeWaiting(conversationId, (waiting, conversation) =>
      [...comments.filter((comment) => !wasSent(conversation, comment) && !waiting.some(({ id }) => id === comment.id)), ...waiting]);
  }

  private changeWaiting(conversationId: string, change: (waiting: readonly ChatComment[], conversation: Conversation) => ChatComment[] | Promise<ChatComment[]>): Promise<ChatCommentsResult> {
    return this.chat.store.withSavedConversation(conversationId, async (conversation) => {
      if (!conversation || conversation.kind !== "chat") throw new Error("Chat was not found.");
      setWaitingComments(conversation, await change(waitingCommentsOf(conversation.metadata), conversation));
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
    return { ok: true, comments: openFor(conversation, actor).map(({ id, place, text, images, messageId, createdAt }) => ({
      id, on: commentPlaceName(place), ...placeIds(place),
      quote: commentQuote(place), comment: text, ...(images ? { attachedPictures: images.map((picture) => ({ attachmentId: picture.id, filename: picture.filename })) } : {}), messageId, writtenAt: createdAt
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

/** What goes to one member, and her messages it takes the place of. */
interface CommentGroup { to: string; thread?: CommentThread; comments: ChatComment[]; instead?: ChatMessage[] }

type IsAbout = (comment: ChatComment) => boolean;
const isOn = (papers: readonly PaperSent[]): IsAbout => ({ place }) => "artifactId" in place && papers.some(({ artifactId }) => artifactId === place.artifactId);

/** Whether a message of hers that her server does not have yet publishes the paper, and signs it if that is asked. */
const isOnItsWay = (paper: PaperSent, messages: readonly ChatMessage[]): boolean => messages.some((message) => messageDelivery(message)?.state === "unsent" &&
  message.metadata?.papersSent?.some(({ artifactId, versionEventId, sign }) => artifactId === paper.artifactId && versionEventId === paper.versionEventId && (sign || !paper.sign)));

/** What publishes a paper goes before all else, her answers first: no member is at work on the paper by then, and refused, nothing was sent. */
function papersFirst<T extends { part: number; comments: readonly ChatComment[] }>(messages: readonly T[], papers: readonly PaperSent[]): T[] {
  const rank = ({ part, comments }: T): number => {
    const about = comments.filter(isOn(papers));
    return part > 0 ? 3 : about.some(isDecisionComment) ? 0 : about.length > 0 ? 1 : 2;
  };
  return [...messages].sort((one, other) => rank(one) - rank(other));
}

/** Each paper is published by the last message with an answer to it: by then the server has all of them. */
function papersByMessage(messages: readonly { key: string; comments: readonly ChatComment[] }[], papers: readonly PaperSent[]): Map<string, PaperSent[]> {
  const by = new Map<string, PaperSent[]>();
  for (const paper of papers) {
    const about = messages.filter(({ comments }) => comments.some(isOn([paper])));
    const key = (about.filter(({ comments }) => comments.filter(isOn([paper])).some(isDecisionComment)).at(-1) ?? about[0] ?? messages[0])?.key;
    if (key) by.set(key, [...by.get(key) ?? [], paper]);
  }
  return by;
}

/** A member's comments as the messages they go in: one, unless their pictures are more than a message of hers takes.
 *  Her answers go in the first, with the paper it publishes: none is there without the other. */
function byMessage(comments: readonly ChatComment[]): ChatComment[][] {
  const messages: ChatComment[][] = [[]];
  for (const comment of comments.filter((one) => !isDecisionComment(one))) {
    const isOver = tooMuchAttached(commentImages([...messages.at(-1)!, comment])) !== undefined;
    if (isOver && comment.images?.length && messages.at(-1)!.length > 0) messages.push([]);
    messages.at(-1)!.push(comment);
  }
  messages[0]!.push(...comments.filter(isDecisionComment));
  return messages;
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
  return messages.some((message) => messageDelivery(message)?.state !== "refused" && message.metadata?.comments?.some((sent) => sent.id === id));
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
