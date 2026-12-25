import { accordClosedLaunchId, accordClosedLineTitle } from "../../shared/accordProgress";
import { keepingWords, type LiveAnswers } from "../data/live";
import { isRunning, type ChatPage } from "../data/page";
import type { Chat } from "../protocol/chats";
import type { TimelineEvent } from "../protocol/timeline";
import { isKind, isOwed, startOf, type OfKind, type QueueEntry } from "../queue/entry";
import { notYetIn } from "./waiting";

/** A message as the chat shows it. `sending`: hers, not on the server's page yet; its entry says whether it waits or was refused, and holds its files. */
export type Row = TimelineEvent & { sending?: OfKind<QueueEntry, "message.created"> };

/**
 * The server's page, with the words being written now laid over it, and her
 * messages the page cannot have yet, each at its own moment. Hidden messages
 * are among them, marked: the shared rules (which message a member has taken,
 * which waits) read them. The lines the queue sends for the computer (a chat's
 * first line, a name that is no member) are not: no timeline shows them. The
 * line of an Accord she closed is, unless her server refused it. What
 * sets the bottom of a chat in order (shared orderTimelineBottom) is the
 * chat screen's to apply.
 */
export const rowsOf = (conversationId: string, page: ChatPage | undefined, live: LiveAnswers | undefined, entries: readonly QueueEntry[]): Row[] =>
  withQueue(withLive(page?.events ?? [], page, live?.conversationId === conversationId ? live : undefined), conversationId, page, entries);

/** Whether the phone holds the messages of a chat. All there is of one started here is what she wrote. */
export const isChatRead = (conversationId: string, page: ChatPage | undefined, entries: readonly QueueEntry[]): boolean =>
  page !== undefined || startOf(entries, conversationId) !== undefined;

/**
 * The rows with what the list of chats knows beside them: the answers that run
 * above the page, and the end of one that a page kept from before shows
 * running. An answer that has ended never runs again.
 */
export const withListed = (rows: readonly Row[], { activity = [] }: Pick<Chat, "activity">): Row[] => {
  const held = new Set(rows.map((row) => row.id));
  const ended = new Map(activity.filter((event) => !isRunning(event)).map((event) => [event.id, event]));
  return [...activity.filter((event) => !held.has(event.id)), ...rows.map((row) => {
    const end = isRunning(row) ? ended.get(row.id) : undefined;
    return end ? { ...row, status: end.status, stopped: end.stopped } : row;
  })];
};

const withLive = (events: readonly TimelineEvent[], page: ChatPage | undefined, live: LiveAnswers | undefined): TimelineEvent[] => {
  if (!live || !page) return [...events];
  const written = new Map(live.events.map((event) => [event.id, event]));
  const known = new Set(events.map((event) => event.id));
  // A run that began after the page was asked for. One the page is too short to reach stands above it, not here.
  const begun = live.askedAt >= page.askedAt ? live.events.filter((event) => !known.has(event.id) && event.createdAt >= (events[0]?.createdAt ?? "")) : [];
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
    liveStatus: written.liveStatus,
    // It has started since the page was read.
    queued: live.queued,
    ...(posts.size > 0 ? { interimPosts: [...posts.values()].sort(byMoment) } : {})
  };
};

const withQueue = (events: readonly TimelineEvent[], conversationId: string, page: ChatPage | undefined, entries: readonly QueueEntry[]): Row[] => {
  const hers = entries.filter((entry) => entry.conversationId === conversationId);
  // Without a page nothing says what stands around a message the server took long ago; a chat started here has nothing around it.
  const isWhole = isChatRead(conversationId, page, entries);
  const pending = hers.filter((entry) => entry.status !== "refused" && (isWhole || isOwed(entry)) && notYetIn(entry, page?.askedAt)).sort((left, right) => left.order - right.order);
  const removed = new Set(pending.flatMap((entry) => isKind(entry, "message.remove") ? entry.payload.messageId : []));
  // One refused long ago stands among the messages of that time, and is not there before they are.
  const begins = page?.before ? page.events[0]?.createdAt ?? "" : "";
  const refused = hers.filter((entry) => entry.status === "refused" && entry.createdAt >= begins);
  const known = new Set(events.map((event) => event.id));
  const added = [
    ...[...pending, ...refused].filter((entry) => isKind(entry, "message.created")).map(messageRow),
    ...pending.filter((entry) => isKind(entry, "message.system")).flatMap(closingRow)
  ].filter((row) => !known.has(row.id));
  return [...events.filter((event) => !removed.has(event.id)), ...added].sort(byMoment);
};

/** Rows of one moment keep the order they come in. */
const byMoment = (left: { createdAt: string }, right: { createdAt: string }): number => left.createdAt.localeCompare(right.createdAt);

/** Under the id the server's copy will have: the row stays the same row when that comes. */
const closingRow = ({ createdAt, payload: { message } }: OfKind<QueueEntry, "message.system">): Row[] => {
  const launchMessageId = accordClosedLaunchId(message);
  return launchMessageId
    ? [{ id: message.id, role: "system", content: message.content, status: "done", createdAt, accordClosed: { launchMessageId, title: accordClosedLineTitle(message) } }]
    : [];
};

const messageRow = (entry: OfKind<QueueEntry, "message.created">): Row => {
  const { content, threadRootId, attachments } = entry.payload;
  return {
    id: entry.eventId,
    role: "you",
    content,
    status: "done",
    createdAt: entry.createdAt,
    mobileEventId: entry.eventId,
    ...(threadRootId ? { threadRootId } : {}),
    ...(entry.hubDelivery ? { addressees: entry.hubDelivery.targets } : {}),
    ...(attachments?.length ? { attachments: attachments.map((file, index) => ({
      id: `${entry.eventId}:${index}`,
      kind: file.kind ?? "image",
      filename: file.filename ?? "photo",
      mimeType: file.mimeType,
      sizeBytes: Math.floor(file.dataBase64.length * 3 / 4),
      ...(file.width ? { width: file.width } : {}),
      ...(file.height ? { height: file.height } : {})
    })) } : {}),
    sending: entry
  };
};
