import { parentPort } from "node:worker_threads";

import { matchProjectPaths } from "./filterMatch";

/** What the project filter's thread is sent: a project's file list once, then queries against it. */
export type FilterWorkerRequest =
  | { type: "index"; key: string; paths: string[] }
  | { type: "match"; id: number; key: string; query: string; limit: number };

export type FilterWorkerReply =
  | { id: number; ok: true; matches: ReturnType<typeof matchProjectPaths>["matches"]; total: number }
  /** The thread has no list under that key (it was started again): send it and ask again. */
  | { id: number; ok: false };

let index: { key: string; paths: string[]; lowered: string[] } | undefined;

parentPort?.on("message", (request: FilterWorkerRequest) => {
  if (request.type === "index") {
    index = { key: request.key, paths: request.paths, lowered: request.paths.map((path) => path.toLowerCase()) };
    return;
  }
  if (!index || index.key !== request.key) {
    parentPort?.postMessage({ id: request.id, ok: false } satisfies FilterWorkerReply);
    return;
  }
  const result = matchProjectPaths(index.paths, index.lowered, request.query, request.limit);
  parentPort?.postMessage({ id: request.id, ok: true, ...result } satisfies FilterWorkerReply);
});
