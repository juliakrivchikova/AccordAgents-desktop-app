import type { WorkerMessage } from "../worker/messages";

/** As long as a request to her server may take. */
const READY_WITHIN_MS = 20_000;

/** Not in every browser, nor in every mode of one: the app works without it, but for a start without a connection and for pushes. */
const container = (): ServiceWorkerContainer | undefined => navigator.serviceWorker as ServiceWorkerContainer | undefined;

export const registerWorker = async (): Promise<void> => {
  if (!container()) throw new Error("This browser has no service workers.");
  await container()?.register("service-worker.js");
};

/** The worker that receives the pushes. The browser itself would wait for ever for one that was never registered. */
export const workerReady = (): Promise<ServiceWorkerRegistration> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The part of the app that receives alerts did not start.")), READY_WITHIN_MS);
  });
  return Promise.race([navigator.serviceWorker.ready, late]).finally(() => clearTimeout(timer));
};

/** What the push worker tells this page; returns how to stop listening. */
export const onWorkerMessage = (hear: (message: WorkerMessage) => void): (() => void) => {
  const listener = (event: MessageEvent<WorkerMessage>): void => hear(event.data);
  container()?.addEventListener("message", listener);
  return () => container()?.removeEventListener("message", listener);
};
