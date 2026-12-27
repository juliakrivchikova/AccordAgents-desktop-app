import { MACHINE_TAB, type WorkerMessage } from "./messages";
import { onPush, type NotificationData } from "./push";

declare const self: ServiceWorkerGlobalScope;

/** The built files of the page and a hash of them all, put in by scripts/build-phone.mjs. */
declare const SHELL: { hash: string; files: string[] };

/** The page itself; `./index.html` answers with a redirect here, which a cache cannot give to a navigation. */
const PAGE = "./";

/** The whole worker: the app opens without a connection, a push is shown, a tap on it opens its chat. */
export const work = (version: string): void => {
  const cacheName = `accordagents-phone-${version}-${SHELL.hash}`;

  self.addEventListener("install", (event) => {
    event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll([PAGE, ...SHELL.files])));
    void self.skipWaiting();
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(caches.keys().then((names) => Promise.all(names.filter((name) => name !== cacheName).map((name) => caches.delete(name)))));
    void self.clients.claim();
  });

  self.addEventListener("fetch", (event) => {
    const { request } = event;
    const url = new URL(request.url);
    // A server's answers are never cached.
    if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/v1/")) return;
    // A page read now is not put into the cache: the files it names are not there.
    event.respondWith(request.mode === "navigate"
      ? fetch(request).catch(async () => await caches.match(PAGE) ?? Response.error())
      : kept(cacheName, request));
  });

  self.addEventListener("push", (event) => event.waitUntil(onPush()));

  self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    event.waitUntil(openFrom(event.notification.data as NotificationData | undefined));
  });
};

/** The files of the build are all there; an avatar or a logo is kept once it was shown. */
const kept = async (cacheName: string, request: Request): Promise<Response> => {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    const copy = response.clone();
    caches.open(cacheName).then((cache) => cache.put(request, copy)).catch((error: unknown) => console.warn("A file was not kept for a start without a connection.", error));
  }
  return response;
};

const openFrom = async (data: NotificationData | undefined): Promise<void> => {
  const { conversationId, messageId, threadRootId, asks } = data?.action === "open" ? data : {};
  const [page] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (page) {
    const message: WorkerMessage = data?.action === "machine"
      ? { type: "accord-open-machine-starts" }
      : { type: "accord-open-chat", conversationId, messageId, threadRootId, asks };
    // Not every system gives the window it brought forward.
    (await page.focus().catch(() => undefined) ?? page).postMessage(message);
    return;
  }
  const query = new URLSearchParams(conversationId
    ? { open: conversationId, ...(messageId ? { message: messageId } : {}), ...(threadRootId ? { thread: threadRootId } : {}), ...(asks ? { asks: "1" } : {}) }
    : { tab: data?.action === "machine" ? MACHINE_TAB : "chats" });
  await self.clients.openWindow(`${PAGE}?${query.toString()}`);
};
