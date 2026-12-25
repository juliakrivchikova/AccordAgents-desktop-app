import type { HubNotice } from "../../main/services/hubStorage";
import { createHubDeviceClient, type HubDeviceClient } from "../../shared/hubDeviceClient";
import { NOTICES_PATH, readNotices, SEEN_PATH } from "../protocol/answers";
import { openDatabase, readMeta, writeMeta } from "../storage/database";
import type { NoticeTarget, WorkerMessage } from "./messages";

declare const self: ServiceWorkerGlobalScope;

const NAME = "AccordAgents";
const ICON = "./assets/accordagents-mark.png";
const NAMELESS_TAG = "accordagents-sync";
/** iOS ends a push that shows nothing, and counts it against the subscription. */
const SHOWN_WITHIN_MS = 4_000;

/** What a notification carries for the tap on it. */
export type NotificationData = { action: "sync" } | { action: "machine" } | ({ action: "open" } & NoticeTarget);

// Only `meta`: a worker behind the page must still deliver.
const database = openDatabase(indexedDB, ["meta"]);

/**
 * A push says only that something happened. What it was is read from her
 * server with this phone's own key, and shown without the words of a message
 * or the name of who wrote it.
 */
export const onPush = async (): Promise<void> => {
  const arriving = readArrived().catch((error: unknown) => console.warn("What the push was about was not read.", error));
  const inTime = await Promise.race([arriving, new Promise<undefined>((resolve) => setTimeout(resolve, SHOWN_WITHIN_MS))]);
  const named = inTime ? await show(inTime.notices).catch((error: unknown) => console.warn("What the push was about was not shown.", error)) : false;
  if (!named) await notify(NAME, "Open AccordAgents to sync updates.", NAMELESS_TAG, { action: "sync" });
  const arrived = await arriving;
  if (!arrived) return;
  if (!inTime && await show(arrived.notices)) {
    for (const nameless of await self.registration.getNotifications({ tag: NAMELESS_TAG })) nameless.close();
  }
  // When this fails they come again with the next push, each in the place of its older one.
  await arrived.client.postJson(SEEN_PATH, { through: arrived.head }, { timeoutMs: 5_000 }).catch((error: unknown) => console.warn("The server was not told what was shown.", error));
};

const readArrived = async (): Promise<{ notices: HubNotice[]; head: number; client: HubDeviceClient } | undefined> => {
  const [pairing, identity] = await Promise.all([readMeta(database, "hub-pairing"), readMeta(database, "hub-identity")]);
  if (!pairing || !identity) return undefined;
  const client = createHubDeviceClient({ hubUrl: pairing.hubUrl, identity: async () => identity });
  const answer = readNotices(await client.getJson(NOTICES_PATH, {}, { timeoutMs: 8_000 }));
  return answer && { ...answer, client };
};

/** False when none of them says what it is about. */
const show = async (notices: readonly HubNotice[]): Promise<boolean> => {
  const machines = new Map(notices.filter((notice) => notice.kind === "machine" && notice.title).map((notice) => [notice.title, notice]));
  for (const { title, body } of machines.values()) await notify(title, body, `accordagents-machine-${title}`, { action: "machine" });
  if (machines.size > 0) await tellPages({ type: "accord-machine-starts" });

  const inChats = notices.filter((notice) => notice.kind !== "machine" && notice.conversationId);
  if (inChats.length === 0) return machines.size > 0;
  const titles = (await readMeta(database, "chatTitles"))?.titles ?? {};
  let shown = machines.size > 0;
  for (const { conversationId, kind, title, messageId, threadRootId } of newestByChat(inChats)) {
    const chat = titles[conversationId]?.trim() || title.trim();
    if (!chat) continue;
    await notify(NAME, kind === "approval" ? `Approval needed in ${chat}` : `New message in ${chat}`, `accordagents-chat-${conversationId}`, {
      action: "open", conversationId, ...(messageId ? { messageId, ...(threadRootId ? { threadRootId } : {}) } : {}), ...(kind === "approval" ? { asks: true } : {})
    });
    shown = true;
  }
  // What was shown stays shown, whatever becomes of the count.
  await countUnread(inChats.map((notice) => notice.conversationId)).catch((error: unknown) => console.warn("The unread marks were not counted.", error));
  return shown;
};

/** One for each chat: the newest approval, which waits for her, else the newest message. They come oldest first. */
const newestByChat = (notices: readonly HubNotice[]): HubNotice[] => {
  const newest = new Map<string, HubNotice>();
  for (const notice of notices) {
    if (notice.kind === "approval" || newest.get(notice.conversationId)?.kind !== "approval") newest.set(notice.conversationId, notice);
  }
  return [...newest.values()];
};

/** The number on the icon while the app is closed; an open page takes these in and counts on. */
const countUnread = async (conversationIds: readonly string[]): Promise<void> => {
  const ids = [...new Set([...(await readMeta(database, "unreadConversations"))?.ids ?? [], ...conversationIds])];
  await writeMeta(database, "unreadConversations", { ids });
  await tellPages({ type: "accord-unread-changed" });
  await self.navigator.setAppBadge?.(ids.length);
};

const tellPages = async (message: WorkerMessage): Promise<void> => {
  for (const page of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) page.postMessage(message);
};

const notify = (title: string, body: string, tag: string, data: NotificationData): Promise<void> =>
  self.registration.showNotification(title, { body, tag, data, icon: ICON, badge: ICON });
