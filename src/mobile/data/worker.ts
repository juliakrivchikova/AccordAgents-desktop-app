import type { WorkerMessage } from "../worker/messages";

/** What the push worker tells this page; returns how to stop listening. */
export const onWorkerMessage = (hear: (message: WorkerMessage) => void): (() => void) => {
  const listener = (event: MessageEvent<WorkerMessage>): void => hear(event.data);
  navigator.serviceWorker.addEventListener("message", listener);
  return () => navigator.serviceWorker.removeEventListener("message", listener);
};
