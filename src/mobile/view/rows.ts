import { accordClosedLaunchId, accordClosedLineTitle } from "../../shared/accordProgress";
import { commentPlaceName } from "../../shared/chatComments";
import { shownRequestText } from "../../shared/lockedChangeWords";
import { canTakeBack } from "../../shared/paperStatus";
import { base64Bytes } from "../../shared/sessionSnapshot";
import { keepingWords, type LiveAnswers } from "../data/live";
import { isRunning, type ChatPage } from "../data/page";
import type { Chat } from "../protocol/chats";
import type { TimelineEvent } from "../protocol/timeline";
import { isKind, startOf, type OfKind, type QueueEntry } from "../queue/entry";
import { isPicture } from "../queue/message";
import { notYetIn } from "./waiting";

/** A message as the chat shows it. `sending`: hers, not on the server's page yet; its entry says whether it waits or was refused, and holds its files. */
export type Row = TimelineEvent & { sending?: OfKind<QueueEntry, "message.created"> };

/**
 * The server's page, with the words being written now laid over it, and her
 * messages the page cannot have yet, each at its own moment. Hidden messages
 * are among them, marked: the shared rules (which message a member has taken,
 * which waits) read them. Of the lines the queue sends for the computer only a
 * folded Accord is there: no timeline shows the others (a chat's first line, a
 * name that is no member). What sets the bottom of a chat in order (shared
 * orderTimelineBottom) is the chat screen's to apply.
 */
export const rowsOf = (conversationId: string, page: ChatPage | undefined, live: LiveAnswers | undefined, entries: readonly QueueEntry[], openedAt: string): Row[] =>
  withQueue(withLive(page?.events ?? [], page, live?.conversationId === conversationId ? live : undefined), conversationId, page, entries, openedAt);

/** Whether the phone holds the messages of a chat. All there is of one started here is what she wrote. */
export const isChatRead = (conversationId: string, page: ChatPage | undefined, entries: readonly QueueEntry[]): boolean =>
  page !== undefined || startOf(entries, conversationId) !== undefined;

/**
 * The rows with what the list of chats knows beside them: the answers that run
 * above the page, and the end of one that a page kept from before shows
 * running. An answer that has ended never runs again. In the order they were
 * made: a page kept from before is older than what the list names.
 */
export const withListed = (rows: readonly Row[], { activity = [] }: Pick<Chat, "activity">): Row[] => {
  const held = new Set(rows.map((row) => row.id));
  const ended = new Map(activity.filter((event) => !isRunning(event)).map((event) => [event.id, event]));
  return [...activity.filter((event) => !held.has(event.id)), ...rows.map((row) => {
    const end = isRunning(row) ? ended.get(row.id) : undefined;
    return end ? { ...row, status: end.status, stopped: end.stopped } : row;
  })].sort(byMoment);
};

const withLive = (events: readonly TimelineEvent[], page: ChatPage | undefined, live: LiveAnswers | undefined): TimelineEvent[] => {
  if (!live || !page) return [...events];
  const written = new Map(live.events.map((event) => [event.id, event]));
  const known = new Set(events.map((event) => event.id));
  // A run that began after the page was asked for. One the page is too short to reach stands above it, not here.
  const begins = beginningOf(page);
  const begun = live.askedAt >= page.askedAt ? live.events.filter((event) => !known.has(event.id) && event.createdAt >= begins) : [];
  return [...events.map((event) => {
    const words = written.get(event.id);
    return words && isRunning(event) ? overlaid(event, words) : event;
  }), ...begun];
};

/** Live words name less than the page does: its thread, its addressees and its tasks stay. */
const overlaid = (event: TimelineEvent, live: TimelineEvent): TimelineEvent => {
  const written = keepingWords(event, live);
  const posts = new Map([...event.interimPosts ?? [], ...live.interimPosts ?? []].map((post) => [post.id, post]));
  return {
    ...event,
    ...written,
    // These belong to the words they came with.
    liveStatus: written.liveStatus,
    activityOrder: written.activityOrder,
    // It has started since the page was read, or is done compacting.
    queued: live.queued,
    compacting: live.compacting,
    ...(posts.size > 0 ? { interimPosts: [...posts.values()].sort(byMoment) } : {})
  };
};

const withQueue = (events: readonly TimelineEvent[], conversationId: string, page: ChatPage | undefined, entries: readonly QueueEntry[], openedAt: string): Row[] => {
  const hers = entries.filter((entry) => entry.conversationId === conversationId);
  const pending = hers.filter((entry) => notYetIn(entry, page?.askedAt ?? openedAt)).sort((left, right) => left.order - right.order);
  const removed = new Set(pending.flatMap((entry) => isKind(entry, "message.remove") ? entry.payload.messageId : []));
  // One refused long ago stands among the messages of that time, and is not there before they are.
  const begins = beginningOf(page);
  const refused = hers.filter((entry) => entry.status === "refused" && entry.createdAt >= begins);
  const known = new Set(events.map((event) => event.id));
  const added = [
    ...[...pending, ...refused].filter((entry) => isKind(entry, "message.created")).map(messageRow),
    // One the server refused is no line: the Accord stays where it was.
    ...pending.filter((entry) => isKind(entry, "message.system")).flatMap(accordRow)
  ].filter((row) => !known.has(row.id));
  return [...events.filter((event) => !removed.has(event.id)), ...added].sort(byMoment);
};

/** The moment above which the server has messages the phone does not hold. */
const beginningOf = (page: ChatPage | undefined): string => page?.before ? page.events[0]?.createdAt ?? "" : "";

/** Rows of one moment keep the order they come in. */
const byMoment = (left: { createdAt: string }, right: { createdAt: string }): number => left.createdAt.localeCompare(right.createdAt);

/** Under the id the server's copy will have: the row stays the same row when that comes. */
const accordRow = ({ payload: { message } }: OfKind<QueueEntry, "message.system">): Row[] => {
  const { id, content, createdAt } = message;
  const launchMessageId = accordClosedLaunchId(message);
  const title = accordClosedLineTitle(message);
  return launchMessageId ? [{ id, role: "system", content, status: "done", createdAt, accordClosed: { launchMessageId, ...(title ? { title } : {}) } }] : [];
};

const messageRow = (entry: OfKind<QueueEntry, "message.created">): Row => {
  const { content, threadRootId, attachments, comments } = entry.payload;
  return {
    id: entry.eventId,
    role: "you",
    content,
    status: "done",
    createdAt: entry.createdAt,
    mobileEventId: entry.eventId,
    ...(threadRootId ? { threadRootId } : {}),
    ...(comments?.length ? { comments: comments.map((comment) => ({ id: comment.id, place: commentPlaceName(comment.place), text: shownRequestText(comment) })) } : {}),
    ...(canTakeBack({ metadata: entry.payload }) ? {} : { staysSent: true }),
    ...(entry.hubDelivery ? { addressees: entry.hubDelivery.targets } : {}),
    ...(attachments?.length ? { attachments: attachments.map((file, index) => ({
      id: file.id ?? `${entry.eventId}:${index}`,
      kind: isPicture(file) ? "image" : "file",
      filename: file.filename ?? "photo",
      mimeType: file.mimeType,
      sizeBytes: base64Bytes(file.dataBase64),
      ...(file.width ? { width: file.width } : {}),
      ...(file.height ? { height: file.height } : {})
    })) } : {}),
    sending: entry
  };
};
