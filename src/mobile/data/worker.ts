import type { WorkerMessage } from "../worker/messages";

/** A browser inside another app may have none: then there is no push and no start without a connection, and all else works. */
export const workers = (): ServiceWorkerContainer | undefined => navigator.serviceWorker;

/** What the push worker tells this page; returns how to stop listening. */
export const onWorkerMessage = (hear: (message: WorkerMessage) => void): (() => void) => {
  const listener = (event: MessageEvent<WorkerMessage>): void => hear(event.data);
  workers()?.addEventListener("message", listener);
  return () => workers()?.removeEventListener("message", listener);
};
