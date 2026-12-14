import { readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";

import { joinProjectPath } from "../../../shared/projectTree";
import type { ProjectTreeFilterMatch } from "../../../shared/types";
import type { FilterWorkerReply, FilterWorkerRequest } from "./filterWorker";

/** A folder that is not a git repository is walked for its files, up to this many. */
export const FILTER_WALK_LIMIT = 50_000;
/** Never walked: what git would usually ignore, and git itself. */
const WALK_SKIP = new Set([".git", "node_modules", "dist"]);

export interface FilterIndexSource {
  isRepo: (root: string) => Promise<boolean>;
  /** git's list of the project's files (tracked and untracked, not ignored): the @ search's own list. */
  repoFiles: (root: string) => Promise<string[]>;
}

interface FileIndex {
  key: string;
  paths: string[];
  walked: boolean;
  capped: boolean;
}

export interface FilterOutcome {
  matches: ProjectTreeFilterMatch[];
  total: number;
  walked?: boolean;
  capped?: boolean;
}

const CLOSED = "The filter was closed.";

/** A folder's files, breadth first, links not followed; at most FILTER_WALK_LIMIT. Stops when `signal` aborts. */
export async function walkProjectFiles(root: string, limit = FILTER_WALK_LIMIT, signal?: AbortSignal): Promise<{ paths: string[]; capped: boolean }> {
  const paths: string[] = [];
  const queue = [""];
  for (let next = 0; next < queue.length; next += 1) {
    if (signal?.aborted) throw new Error(CLOSED);
    const dir = queue[next];
    const dirents = await readdir(dir ? path.join(root, ...dir.split("/")) : root, { withFileTypes: true }).catch(() => []);
    for (const dirent of dirents) {
      if (WALK_SKIP.has(dirent.name)) continue;
      const relative = joinProjectPath(dir, dirent.name);
      if (dirent.isDirectory()) {
        queue.push(relative);
        continue;
      }
      paths.push(relative);
      if (paths.length >= limit) return { paths: paths.sort(), capped: true };
    }
  }
  return { paths: paths.sort(), capped: false };
}

/**
 * The project filter: matching runs on a thread of its own, so a keystroke
 * over 100,000 paths never holds up the main process. The thread keeps the
 * last file list it was sent and is stopped with the tree.
 */
export class ProjectFilter {
  private worker?: Worker;
  private sentKey?: string;
  private nextId = 0;
  private keySeq = 0;
  private readonly waiting = new Map<number, { resolve: (reply: FilterWorkerReply) => void; reject: (error: Error) => void }>();
  private readonly repoIndexes = new Map<string, { paths: string[]; key: string }>();
  private readonly walks = new Map<string, Promise<FileIndex>>();
  /** Bumped by stop(): a query that was waiting for its file list then neither starts the thread nor keeps the list. */
  private generation = 0;
  private walkStop = new AbortController();

  constructor(
    private readonly source: FilterIndexSource,
    private readonly workerPath = existsSync(path.join(__dirname, "filterWorker.js"))
      ? path.join(__dirname, "filterWorker.js")
      : path.join(__dirname, "services", "projectTree", "filterWorker.js")
  ) {}

  async filter(root: string, query: string, limit: number): Promise<FilterOutcome> {
    const generation = this.generation;
    const index = await this.index(root, generation);
    if (generation !== this.generation) throw new Error(CLOSED);
    const reply = await this.ask(index, query, limit);
    if (!reply.ok) throw new Error("The file list changed while it was searched. Try again.");
    return {
      matches: reply.matches,
      total: reply.total,
      ...(index.walked ? { walked: true } : {}),
      ...(index.capped ? { capped: true } : {})
    };
  }

  /** Files came or went in this project: a walked list is made again on the next query. */
  forget(root: string): void {
    this.walks.delete(root);
  }

  /** Stops the thread and drops every list. */
  stop(): void {
    this.generation += 1;
    this.walkStop.abort();
    this.walkStop = new AbortController();
    const worker = this.worker;
    this.worker = undefined;
    this.sentKey = undefined;
    this.repoIndexes.clear();
    this.walks.clear();
    for (const { reject } of this.waiting.values()) reject(new Error(CLOSED));
    this.waiting.clear();
    void worker?.terminate();
  }

  get running(): boolean {
    return Boolean(this.worker);
  }

  private async index(root: string, generation: number): Promise<FileIndex> {
    const open = (): void => {
      if (generation !== this.generation) throw new Error(CLOSED);
    };
    const repo = await this.source.isRepo(root);
    open();
    if (repo) {
      const paths = await this.source.repoFiles(root);
      open();
      let known = this.repoIndexes.get(root);
      // The git service hands out the same list until git's index changes.
      if (!known || known.paths !== paths) {
        known = { paths, key: `${root}#${++this.keySeq}` };
        this.repoIndexes.set(root, known);
      }
      return { key: known.key, paths, walked: false, capped: false };
    }
    let walk = this.walks.get(root);
    if (!walk) {
      walk = walkProjectFiles(root, FILTER_WALK_LIMIT, this.walkStop.signal).then(({ paths, capped }) => ({ key: `${root}#${++this.keySeq}`, paths, walked: true, capped }));
      this.walks.set(root, walk);
      const started = walk;
      walk.catch(() => {
        if (this.walks.get(root) === started) this.walks.delete(root);
      });
    }
    return walk;
  }

  private ask(index: FileIndex, query: string, limit: number): Promise<FilterWorkerReply> {
    const worker = this.ensureWorker();
    if (this.sentKey !== index.key) {
      worker.postMessage({ type: "index", key: index.key, paths: index.paths } satisfies FilterWorkerRequest);
      this.sentKey = index.key;
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      worker.postMessage({ type: "match", id, key: index.key, query, limit } satisfies FilterWorkerRequest);
    });
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(this.workerPath);
    worker.on("message", (reply: FilterWorkerReply) => {
      const waiter = this.waiting.get(reply.id);
      this.waiting.delete(reply.id);
      waiter?.resolve(reply);
    });
    const lost = (error: Error): void => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.sentKey = undefined;
      for (const { reject } of this.waiting.values()) reject(error);
      this.waiting.clear();
    };
    worker.on("error", lost);
    worker.on("exit", (code) => lost(new Error(`The filter stopped (exit code ${code}).`)));
    // The thread never keeps the app from quitting.
    worker.unref();
    this.worker = worker;
    return worker;
  }
}
