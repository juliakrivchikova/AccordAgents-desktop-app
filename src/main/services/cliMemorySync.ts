import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  CLI_MEMORY_FILE_MAX_CHARS,
  CLI_MEMORY_NAME_MAX_CHARS,
  CLI_MEMORY_SYNC_PAGE,
  type CliMemoryEntry,
  type CliMemoryProvider,
  type CliMemorySyncValue,
  type LinkedMemoryFolder,
  type LinkedMemoryFolderRequest
} from "../../shared/cliMemory";
import { MEMORY_IMPORT_PAGE_BYTES, isUnknownMemoryAction } from "../../shared/memory";
import { lineHoldsSecret } from "../../shared/secretPatterns";
import { displayPath, noteBody, noteTitle } from "./cliMemorySync/entryText";
import { AllowedMemoryLinks, linkedFolderTarget } from "./cliMemorySync/linkedFolders";
import { ProjectFolders, gitRepositoryRoot, type ClaudeFolderWithin, type DeviceProject } from "./cliMemorySync/projects";
import { claudeIndex, claudeLoadedIndex, claudeMemoryEntry, type ClaudeIndexLine, codexSummaryEntry, codexTaskGroups, type ReadEntry } from "./cliMemorySync/stores";
import { claudeProjectFolderName, claudeProjectsDir } from "./memberSessionFiles";
import { sqlString as quote } from "./storage/database/sqlText";
import type { MemoryServerAccess } from "./memoryTools";

/** How often the CLIs' stores are looked at (a stat of each file). */
const LOOK_INTERVAL_MS = 30_000;
/** The first look after the app starts, so it never slows the start. */
const FIRST_LOOK_MS = 10_000;
/** How often the User's projects are read again. */
const PROJECTS_REFRESH_MS = 5 * 60_000;
/** After a request without an answer, the next one waits this long. */
const FAILED_PAUSE_MS = 5 * 60_000;
/** A server older than this app keeps no CLI memory: asked again this late. */
const OLD_SERVER_PAUSE_MS = 60 * 60_000;
/** A file larger than this is not a memory entry (Claude Code: one memory
 *  per file). */
const ENTRY_FILE_MAX_BYTES = 1024 * 1024;
/** Codex keeps every task group in one handbook. */
const HANDBOOK_MAX_BYTES = 8 * 1024 * 1024;

export interface Database {
  queryJson<T>(sql: string): Promise<T[]>;
  runSql(sql: string): Promise<void>;
}

export interface CliMemorySyncOptions {
  /** The User's server (ServerChatLink): members' memory goes only there. */
  access: () => MemoryServerAccess | undefined;
  /** The server this device is linked to (its id), or none yet. */
  serverId: () => Promise<string | undefined>;
  /** This device's own database: what was sent to which server. */
  database: () => Database;
  /** The environment members' CLIs run in: it says where they keep their
   *  data (HOME, CLAUDE_CONFIG_DIR, CODEX_HOME). */
  env: () => Promise<NodeJS.ProcessEnv>;
  /** The User's projects as this device has them. */
  projects: () => Promise<DeviceProject[]>;
  log: (event: string, payload: Record<string, unknown>) => void;
  /** For QA only (ACCORDAGENTS_CLI_MEMORY_HOME): read `.claude` and `.codex`
   *  under this folder instead of where members' CLIs keep them. */
  homeOverride?: string;
  folders?: ProjectFolders;
  intervalMs?: number;
  firstLookMs?: number;
  /** How long a refused entry waits before it is offered again (tests). */
  refusedRetryMs?: number;
}

/** One entry as this device read it. */
interface LocalEntry {
  key: string;
  hash: string;
  entry: CliMemoryEntry;
}

interface Projects {
  at: number;
  list: DeviceProject[];
  claude: Map<string, string>;
  /** Claude Code folders inside a project, found on disk (null: in none). */
  within: Map<string, ClaudeFolderWithin | null>;
  /** Folders whose look at the disk failed: looked at again with the projects. */
  failed: Set<string>;
  signature: string;
}

export interface CliMemorySyncPass {
  /** Why nothing was looked at (not linked to a server, paused after a failure). */
  skipped?: string;
  entries: number;
  sent: number;
  outcomes: Record<string, number>;
}

/**
 * What members' CLIs remember on their own, kept in members' memory on the
 * User's server (shared/cliMemory.ts): every half a minute this device looks
 * at its CLIs' stores (a stat per file; a folder whose files did not change
 * is not read again) and sends the entries that are new or changed since it
 * last sent them to this server. It only reads the CLIs' files; a file that
 * went away changes nothing on the server.
 */
export class CliMemorySync {
  private timer?: NodeJS.Timeout;
  private firstLook?: NodeJS.Timeout;
  private running?: Promise<CliMemorySyncPass>;
  private stopped = true;
  /** start() was called at least once (a pass run alone by syncNow before
   *  that is never cut short). */
  private started = false;
  private ready?: Promise<void>;
  private readonly folders: ProjectFolders;
  private readonly allowedLinks: AllowedMemoryLinks;
  /** What this device sent to the server it is linked to: entry → hash. */
  private sent?: { hubId: string; hashes: Map<string, string>; earlier: Map<string, string> };
  /** Entries the server refused in this run: offered again once they change,
   *  after a restart, or an hour later (a server older than this app refuses
   *  what it does not take yet, such as a body over its smaller limit, and
   *  updates itself soon after the app). */
  private readonly refused = new Map<string, { hash: string; at: number }>();
  /** Per store folder: what its files were when they were last read, and the entries read. */
  private readonly read = new Map<string, { signature: string; entries: LocalEntry[] }>();
  private projectsCache?: Projects;
  /** The repository each member's working folder is in (ownMemoryPlaces). */
  private readonly repositoryRoots = new Map<string, { root: string | undefined; at: number }>();
  /** Where each Claude Code folder inside a project was last found: kept
   *  while that project is known when a look fails (a disk not answering),
   *  so its entries do not move out of the project and back. */
  private readonly lastWithin = new Map<string, ClaudeFolderWithin>();
  /** Folders whose last look at the disk failed (said once). */
  private readonly lookFailed = new Set<string>();
  /** Where the CLIs keep their memory, read with the projects. */
  private storesCache?: { at: number; home: string; claudeDir: string; codexDirs: readonly string[] };
  /** After a failure, the server not asked again until then (that server only). */
  private paused?: { hubId: string; until: number };
  /** Servers that rejected `cli-sync-unmatched` (older servers that would
   *  store unmatched CLI imports as global): unmatched entries wait until this
   *  pause expires. Sending unmatched entries via a distinct action prevents
   *  leaks even if a server rolls back mid-pass under the same hubId. */
  private readonly unmatchedUnsupportedUntil = new Map<string, number>();

  constructor(private readonly options: CliMemorySyncOptions) {
    this.folders = options.folders ?? new ProjectFolders();
    this.allowedLinks = new AllowedMemoryLinks(options.database);
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.started = true;
    const tick = () => { void this.look(); };
    this.firstLook = setTimeout(tick, this.options.firstLookMs ?? FIRST_LOOK_MS);
    this.firstLook.unref?.();
    this.timer = setInterval(tick, this.options.intervalMs ?? LOOK_INTERVAL_MS);
    this.timer.unref?.();
  }

  /** Stops looking; a pass under way is given a moment to end. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.firstLook) clearTimeout(this.firstLook);
    if (this.timer) clearInterval(this.timer);
    this.firstLook = undefined;
    this.timer = undefined;
    let wait: NodeJS.Timeout | undefined;
    await Promise.race([this.running?.catch(() => undefined), new Promise((resolve) => { wait = setTimeout(resolve, 2_000); })]);
    if (wait) clearTimeout(wait);
  }

  /**
   * The memory a member's own CLI loads by itself, named as the notes copied
   * from it name their files. Claude Code: the topic files its MEMORY.md
   * links in the part it loads at a session's start (claudeLoadedIndex), as
   * they are on disk now, in the folder of the repository its working folder
   * is in (its main checkout for a worktree, the folder itself outside one);
   * a file it does not link there, or one gone, is not its own memory any
   * more. Codex: its memory summary (`memory_summary.md`; the rest of its
   * memories it reads only when it looks). Its list of notes and the notes
   * picked for its messages leave those out (MemberSessions.ownCliMemoryPlaces).
   */
  async ownMemoryPlaces(provider: CliMemoryProvider, cwd: string): Promise<string[]> {
    const { home, claudeDir, codexDirs } = await this.storesNow();
    if (provider === "codex") {
      const chosen = await this.activeCodexDir(codexDirs);
      return [displayPath(path.join(chosen ?? codexDirs[codexDirs.length - 1], "memory_summary.md"), home)];
    }
    const dir = cwd.trim();
    if (!dir) return [];
    const cached = this.repositoryRoots.get(dir);
    let root = cached?.root;
    if (!cached || Date.now() - cached.at >= PROJECTS_REFRESH_MS) {
      // A lookup that found nothing never replaces a repository known before
      // (git that timed out says nothing either).
      root = (await gitRepositoryRoot(dir)) ?? cached?.root;
      this.repositoryRoots.set(dir, { root, at: Date.now() });
    }
    const folder = claudeProjectFolderName(root ?? dir);
    if (!folder) return [];
    const memory = path.join(claudeDir, folder, "memory");
    const source = await this.claudeMemorySource(path.dirname(memory));
    if (source === undefined) return [];
    const [index, names] = await Promise.all([readRegularFile(path.join(source, "MEMORY.md"), HANDBOOK_MAX_BYTES), readdir(source).catch(() => [] as string[])]);
    const present = new Set(names);
    return [...claudeIndex(claudeLoadedIndex(index ?? "")).keys()].filter((name) => present.has(name)).map((name) => displayPath(path.join(memory, name), home));
  }

  /** The User's projects (or where the CLIs keep their memory) changed:
   *  read again at the next look. */
  projectsChanged(): void {
    this.projectsCache = undefined;
    this.storesCache = undefined;
  }

  /** Claude Code's `memory` folders here that are links to another folder,
   *  for Settings → Memory (no note is read for it). */
  async linkedFolders(): Promise<LinkedMemoryFolder[]> {
    const { claudeDir } = await this.storesNow();
    const linked: LinkedMemoryFolder[] = [];
    for (const folder of (await readdir(claudeDir).catch(() => [] as string[])).sort()) {
      const link = path.join(claudeDir, folder, "memory");
      if (await directoryKind(path.dirname(link)) !== "dir" || await directoryKind(link) !== "symlink") continue;
      const target = await linkedFolderTarget(link);
      if (target === undefined) continue;
      // Its files are not listed for this: the User may not have allowed it.
      const place = await this.claudePlace(folder, undefined, await this.projectsNow());
      const projectPath = place === "unknown" ? undefined : place?.projectPath;
      linked.push({ link, target, folder, ...(projectPath ? { projectPath } : {}), allowed: await this.allowedLinks.targetOf(link) === target });
    }
    return linked;
  }

  /** The User's switch for a linked folder: only one that is there now and
   *  leads where she saw it lead can be allowed. Answers once its notes were
   *  looked for, so she sees them; switched off, what was sent stays. */
  async setLinkedFolderAllowed({ link, target, allowed }: LinkedMemoryFolderRequest): Promise<LinkedMemoryFolder[]> {
    if (allowed && !(await this.linkedFolders()).some((folder) => folder.link === link && folder.target === target)) {
      throw new Error("This linked folder has changed. Check where it leads now before you allow it.");
    }
    await this.allowedLinks.set(link, allowed ? target : undefined);
    if (allowed) {
      // A look under way may be past this folder already: another one follows it.
      await this.running?.catch(() => undefined);
      // She asks for it now: a pause after an earlier failure does not hold it.
      this.paused = undefined;
      await this.look();
    }
    return this.linkedFolders();
  }

  private async look(): Promise<void> {
    try {
      await this.syncNow();
    } catch (error) {
      this.options.log("cli-memory.error", { message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** One look at the stores, and what is new or changed sent (one at a time). */
  syncNow(): Promise<CliMemorySyncPass> {
    if (this.running) return this.running;
    const run = this.pass().finally(() => { if (this.running === run) this.running = undefined; });
    this.running = run;
    return run;
  }

  private init(): Promise<void> {
    this.ready ??= this.options.database().runSql(`
      create table if not exists cli_memory_sync_state (
        hub_id text not null,
        entry_key text not null,
        entry_hash text not null,
        note_id text,
        outcome text not null,
        synced_at text not null,
        primary key (hub_id, entry_key)
      );
    `).catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }

  private async pass(): Promise<CliMemorySyncPass> {
    const none = (skipped: string): CliMemorySyncPass => ({ skipped, entries: 0, sent: 0, outcomes: {} });
    const access = this.options.access();
    const hubId = access ? await this.options.serverId().catch(() => undefined) : undefined;
    if (!access || !hubId) return none("not linked to a server");
    // A pause is the server's that failed: another one (or the same one
    // updated and linked again) is asked at once.
    if (this.paused?.hubId === hubId && Date.now() < this.paused.until) return none("paused after a failure");
    await this.init();
    const sent = await this.sentTo(hubId);
    const entries = await this.readStores();
    const retryMs = this.options.refusedRetryMs ?? OLD_SERVER_PAUSE_MS;
    const due = entries.filter((item) => {
      if (sent.get(item.key) === item.hash) return false;
      const refused = this.refused.get(item.key);
      return !refused || refused.hash !== item.hash || Date.now() - refused.at >= retryMs;
    });
    const safeDue = due.filter((item) => !item.entry.unmatchedFolder);
    const unmatchedDue = due.filter((item) => Boolean(item.entry.unmatchedFolder));
    const outcomes: Record<string, number> = {};
    let count = 0;
    let failed = false;
    const sendBatch = async (batch: LocalEntry[], action: "cli-sync" | "cli-sync-unmatched"): Promise<boolean> => {
      for (const page of pages(batch)) {
        // Stopped (the app quits): nothing more is sent or written.
        if (this.stopped && this.started) return false;
        // The first time to this server: the note the entry filled on the one before.
        const entriesSent = page.map((item) => {
          const knownNoteId = sent.has(item.key) ? undefined : this.sent?.earlier.get(item.key);
          return knownNoteId ? { ...item.entry, knownNoteId } : item.entry;
        });
        const result = await access.memory<CliMemorySyncValue>({ action, entries: entriesSent });
        if (this.stopped && this.started) return false;
        if (!result.ok) {
          const old = isUnknownMemoryAction(result);
          if (action === "cli-sync-unmatched" && old) {
            if (!this.unmatchedUnsupportedUntil.has(hubId)) {
              this.options.log("cli-memory.unmatched-held-back", { hubId, reason: "server does not support cli-sync-unmatched yet" });
            }
            this.unmatchedUnsupportedUntil.set(hubId, Date.now() + OLD_SERVER_PAUSE_MS);
            return false;
          }
          this.paused = { hubId, until: Date.now() + (old || result.error.code === "access_denied" ? OLD_SERVER_PAUSE_MS : FAILED_PAUSE_MS) };
          this.options.log("cli-memory.send-failed", { code: result.error.code, message: result.error.message.slice(0, 300), olderServer: old });
          failed = true;
          return false;
        }
        if (action === "cli-sync-unmatched") this.unmatchedUnsupportedUntil.delete(hubId);
        const rows: string[] = [];
        const now = new Date().toISOString();
        page.forEach((item, index) => {
          const answer = result.value.results[index];
          // An answer that is not this entry's is taken as a refusal: the
          // entry is not sent again until it changes (never every look).
          const matched = Boolean(answer && answer.file === item.entry.file && answer.provider === item.entry.provider);
          const outcome = matched ? answer!.outcome : "refused";
          outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
          if (outcome === "refused") {
            this.refused.set(item.key, { hash: item.hash, at: Date.now() });
            this.options.log("cli-memory.entry-refused", { file: item.entry.file, reason: matched ? answer!.reason?.slice(0, 200) : "the server's answer did not name this entry" });
            return;
          }
          sent.set(item.key, item.hash);
          rows.push(`(${quote(hubId)}, ${quote(item.key)}, ${quote(item.hash)}, ${answer!.noteId ? quote(answer!.noteId) : "null"}, ${quote(outcome)}, ${quote(now)})`);
        });
        count += page.length;
        if (rows.length) {
          await this.options.database().runSql(`insert or replace into cli_memory_sync_state(hub_id, entry_key, entry_hash, note_id, outcome, synced_at) values ${rows.join(", ")};`);
        }
      }
      return true;
    };
    if (safeDue.length) await sendBatch(safeDue, "cli-sync");
    // Unmatched entries travel under `cli-sync-unmatched` so an older server
    // (or one rolled back mid-pass) atomically rejects them instead of filing
    // them into global.
    if (!failed && unmatchedDue.length && !(this.stopped && this.started)) {
      const pauseUntil = this.unmatchedUnsupportedUntil.get(hubId);
      if (pauseUntil === undefined || Date.now() >= pauseUntil) {
        await sendBatch(unmatchedDue, "cli-sync-unmatched");
      }
    }
    if (count) this.options.log("cli-memory.synced", { entries: entries.length, sent: count, ...outcomes });
    return { entries: entries.length, sent: count, outcomes };
  }

  /** What this device sent to this server before (read once per server). */
  private async sentTo(hubId: string): Promise<Map<string, string>> {
    if (this.sent?.hubId === hubId) return this.sent.hashes;
    // What another server refused is offered to this one.
    this.refused.clear();
    const rows = await this.options.database().queryJson<{ key: string; hash: string }>(`select entry_key as key, entry_hash as hash
      from cli_memory_sync_state where hub_id = ${quote(hubId)};`);
    // The notes the entries filled on other servers, the latest last.
    // Also map legacy `codex:<path>/memory_summary.md` / `codex:<path>/MEMORY.md#...`
    // keys onto the new `codex:<name>` key so upgrading preserves knownNoteId.
    const earlierRows = await this.options.database().queryJson<{ key: string; noteId: string }>(`select entry_key as key, note_id as noteId
      from cli_memory_sync_state where hub_id <> ${quote(hubId)} and note_id is not null order by synced_at;`);
    const earlier = new Map<string, string>();
    for (const row of earlierRows) {
      earlier.set(row.key, row.noteId);
      const legacyCodex = legacyCodexEntryKey(row.key);
      if (legacyCodex && !earlier.has(legacyCodex)) earlier.set(legacyCodex, row.noteId);
    }
    this.sent = { hubId, hashes: new Map(rows.map((row) => [row.key, row.hash])), earlier };
    return this.sent.hashes;
  }

  private async projectsNow(): Promise<Projects> {
    if (this.projectsCache && Date.now() - this.projectsCache.at < PROJECTS_REFRESH_MS) return this.projectsCache;
    const list = await this.options.projects().catch((error: unknown) => {
      this.options.log("cli-memory.projects-failed", { message: error instanceof Error ? error.message : String(error) });
      return this.projectsCache?.list ?? [];
    });
    const claude = await this.folders.claudeFolders(list);
    this.projectsCache = { at: Date.now(), list, claude, within: new Map(), failed: new Set(), signature: JSON.stringify(list.map((project) => [project.projectPath, project.localPath]).sort()) };
    return this.projectsCache;
  }

  private async readStores(): Promise<LocalEntry[]> {
    const { home, claudeDir, codexDirs } = await this.storesNow();
    const projects = await this.projectsNow();
    return [...await this.claudeEntries(claudeDir, home, projects), ...await this.codexEntries(codexDirs, home, projects)];
  }

  /** Where members' CLIs keep their memory (members' environment, read
   *  again with the projects: it decrypts Settings → Environment). */
  private async storesNow(): Promise<{ home: string; claudeDir: string; codexDirs: readonly string[] }> {
    if (this.storesCache && Date.now() - this.storesCache.at < PROJECTS_REFRESH_MS) return this.storesCache;
    const override = this.options.homeOverride?.trim();
    const env = override ? {} : await this.options.env();
    const home = override || env.HOME?.trim() || homedir();
    const claudeDir = claudeProjectsDir(override ? { CLAUDE_CONFIG_DIR: path.join(override, ".claude") } : env);
    const codexHome = override ? path.join(override, ".codex") : (env.CODEX_HOME?.trim() || path.join(home, ".codex"));
    // Codex 0.165+ profiles may keep memories in memories_v2/ instead of memories/.
    const codexDirs = [path.join(codexHome, "memories_v2"), path.join(codexHome, "memories")] as const;
    this.storesCache = { at: Date.now(), home, claudeDir, codexDirs };
    return this.storesCache;
  }

  private async claudeEntries(projectsDir: string, home: string, projects: Projects): Promise<LocalEntry[]> {
    const folders = await readdir(projectsDir).catch(() => [] as string[]);
    const entries: LocalEntry[] = [];
    for (const folder of folders) {
      const folderDir = path.join(projectsDir, folder);
      const dir = path.join(folderDir, "memory");
      const source = await this.claudeMemorySource(folderDir);
      if (source === undefined) {
        this.read.delete(dir);
        continue;
      }
      const place = await this.claudePlace(folder, source, projects);
      // Its project could not be looked for: nothing sent for it this time
      // (never as of no project because a disk did not answer).
      if (place === "unknown") continue;
      const projectPath = place?.projectPath;
      const unmatchedFolder = projectPath ? undefined : folder;
      entries.push(...await this.readFolder(dir, source, `claude:${projectPath ?? ""}:${place?.within ?? ""}:${unmatchedFolder ?? ""}`, async (files) => {
        const index = files.has("MEMORY.md") ? claudeIndex(await readRegularFile(path.join(source, "MEMORY.md")) ?? "") : new Map<string, ClaudeIndexLine>();
        const read: LocalEntry[] = [];
        for (const name of [...files.keys()].sort()) {
          if (name === "MEMORY.md") continue;
          const text = await readRegularFile(path.join(source, name));
          const entry = text === undefined ? undefined : claudeMemoryEntry(name, text, index.get(name));
          if (!entry) continue;
          const file = displayPath(path.join(dir, name), home);
          // Two folders of no project the app knows are two places, and so
          // are two folders inside one project: the folder is part of what
          // the entry is.
          const entryName = !place ? `${folder}/${name}` : place.within ? `${place.within}/${name}` : name;
          const local = this.localEntry("claude-code", file, entryName, entry, projectPath, unmatchedFolder);
          if (local) read.push(local);
        }
        return read;
      }));
    }
    return entries;
  }

  /** Where the memory of a Claude Code project folder is read from: its
   *  `memory` folder itself, or, for a link the User allowed, the real folder
   *  she allowed it with (never through the link, which could be pointed
   *  elsewhere meanwhile). Any other link out of the store is not followed (an
   *  agent could point one at files it may not read itself); skipping it is
   *  logged once. */
  private async claudeMemorySource(folderDir: string): Promise<string | undefined> {
    const folderKind = await directoryKind(folderDir);
    if (folderKind === "symlink") this.logSkippedSymlink(folderDir);
    if (folderKind !== "dir") return undefined;
    const dir = path.join(folderDir, "memory");
    const kind = await directoryKind(dir);
    if (kind !== "symlink") return kind === "dir" ? dir : undefined;
    // Where a link that was never allowed leads is not even looked at (it can
    // be a disk that does not answer, and this runs at every look).
    const allowed = await this.allowedLinks.targetOf(dir);
    if (allowed !== undefined && await linkedFolderTarget(dir) === allowed) return allowed;
    this.logSkippedSymlink(dir);
    return undefined;
  }

  /** The project a Claude Code memory folder belongs to: the one that gives
   *  it its name (or whose repository does), else the deepest one holding it
   *  on disk (looked for once per reading of the projects, and only for a
   *  folder with memory files in it; without `dir` they are not looked at). */
  private async claudePlace(folder: string, dir: string | undefined, projects: Projects): Promise<{ projectPath: string; within?: string } | "unknown" | undefined> {
    const exact = projects.claude.get(folder);
    if (exact) return { projectPath: exact };
    const known = projects.within.get(folder);
    if (known !== undefined) return known ?? undefined;
    const last = this.lastWithin.get(folder);
    const lastKnown = last && projects.list.some((project) => project.projectPath === last.projectPath) ? last : undefined;
    if (projects.failed.has(folder)) return lastKnown ?? "unknown";
    if (dir !== undefined && !(await readdir(dir).catch(() => [] as string[])).some((name) => /\.md$/i.test(name) && name !== "MEMORY.md")) return undefined;
    let found: ClaudeFolderWithin | undefined;
    let failed = false;
    try {
      found = await this.folders.claudeFolderWithin(folder, projects.list);
    } catch (error) {
      failed = true;
      // Said once per folder until a look succeeds (not every half a minute).
      if (!this.lookFailed.has(folder)) this.options.log("cli-memory.folder-look-failed", { folder, message: error instanceof Error ? error.message : String(error) });
      this.lookFailed.add(folder);
    }
    if (!failed) this.lookFailed.delete(folder);
    if (failed) {
      // Looked for again with the projects; meanwhile where it was found last.
      projects.failed.add(folder);
      return lastKnown ?? "unknown";
    }
    if (found) this.lastWithin.set(folder, found);
    else this.lastWithin.delete(folder);
    projects.within.set(folder, found ?? null);
    return found;
  }

  /** Picks the active Codex memories directory (`memories_v2/` when it holds
   *  at least one regular `MEMORY.md` or `memory_summary.md` file, else `memories/`).
   *  Shared by `codexEntries` and `ownMemoryPlaces` so both always agree. */
  private async activeCodexDir(dirs: readonly string[]): Promise<string | undefined> {
    for (const dir of dirs) {
      const kind = await directoryKind(dir);
      if (kind === "symlink") {
        this.logSkippedSymlink(dir);
        continue;
      }
      if (kind !== "dir") continue;
      for (const name of ["MEMORY.md", "memory_summary.md"] as const) {
        const fullPath = path.join(dir, name);
        const info = await lstat(fullPath).catch(() => undefined);
        if (info?.isSymbolicLink()) {
          this.logSkippedSymlink(fullPath);
          continue;
        }
        if (info?.isFile()) return dir;
      }
    }
    return undefined;
  }

  private async codexEntries(dirs: readonly string[], home: string, projects: Projects): Promise<LocalEntry[]> {
    const chosen = await this.activeCodexDir(dirs);
    for (const dir of dirs) if (dir !== chosen) this.read.delete(dir);
    if (!chosen) return [];
    return this.readFolder(chosen, chosen, `codex:${projects.signature}`, async (files) => {
      const read: LocalEntry[] = [];
      if (files.has("MEMORY.md")) {
        const text = await readRegularFile(path.join(chosen, "MEMORY.md"), HANDBOOK_MAX_BYTES) ?? "";
        const file = displayPath(path.join(chosen, "MEMORY.md"), home);
        for (const group of codexTaskGroups(text)) {
          const projectPath = group.cwd ? this.folders.projectFor(projects.list, group.cwd) : undefined;
          const unmatchedFolder = !projectPath && group.cwd ? group.cwd : undefined;
          const local = this.localEntry("codex", `${file}#${group.name.slice("MEMORY.md#".length)}`, group.name, group, projectPath, unmatchedFolder);
          if (local) read.push(local);
        }
      }
      if (files.has("memory_summary.md")) {
        const entry = codexSummaryEntry(await readRegularFile(path.join(chosen, "memory_summary.md")) ?? "");
        const local = entry ? this.localEntry("codex", displayPath(path.join(chosen, "memory_summary.md"), home), "memory_summary.md", entry, undefined, undefined) : undefined;
        if (local) read.push(local);
      }
      return read;
    }, (name) => name === "MEMORY.md" || name === "memory_summary.md", (name) => name === "MEMORY.md" ? HANDBOOK_MAX_BYTES : ENTRY_FILE_MAX_BYTES);
  }

  private logSkippedSymlink(target: string): void {
    if (skippedSymlinks.has(target)) return;
    skippedSymlinks.add(target);
    this.options.log("cli-memory.symlink-skipped", { path: target });
  }

  /** A store folder's entries: read again only when its files (or what
   *  decides their project) changed since the last look. `source` is where
   *  its files are: the folder itself unless it is an allowed link. */
  private async readFolder(
    dir: string,
    source: string,
    context: string,
    readEntries: (files: Map<string, string>) => Promise<LocalEntry[]>,
    wanted: (name: string) => boolean = (name) => /\.md$/i.test(name),
    maxBytes: (name: string) => number = () => ENTRY_FILE_MAX_BYTES
  ): Promise<LocalEntry[]> {
    const names = (await readdir(source).catch(() => [] as string[])).filter(wanted);
    if (!names.length) {
      this.read.delete(dir);
      return [];
    }
    const files = new Map<string, string>();
    for (const name of names) {
      // Regular files only: a link is not followed (logged once).
      const fullPath = path.join(source, name);
      const info = await lstat(fullPath).catch(() => undefined);
      if (info?.isSymbolicLink()) {
        this.logSkippedSymlink(fullPath);
        continue;
      }
      if (!info?.isFile()) continue;
      if (info.size > maxBytes(name)) {
        if (!skippedLarge.has(fullPath)) this.options.log("cli-memory.entry-skipped", { file: fullPath, reason: "too large", bytes: info.size });
        skippedLarge.add(fullPath);
        continue;
      }
      files.set(name, `${info.mtimeMs}:${info.size}`);
    }
    const signature = `${source}|${context}|${[...files].map(([name, mark]) => `${name}:${mark}`).sort().join("|")}`;
    const known = this.read.get(dir);
    if (known?.signature === signature) return known.entries;
    const entries = await readEntries(files);
    this.read.set(dir, { signature, entries });
    return entries;
  }

  private localEntry(
    provider: CliMemoryProvider,
    file: string,
    name: string,
    read: ReadEntry,
    projectPath: string | undefined,
    unmatchedFolder: string | undefined
  ): LocalEntry | undefined {
    // Beyond what the server keeps for a file's name: not sent (said once).
    if ([...file].length > CLI_MEMORY_FILE_MAX_CHARS || [...name].length > CLI_MEMORY_NAME_MAX_CHARS) {
      this.options.log("cli-memory.entry-skipped", { file: [...file].slice(0, 200).join(""), reason: "its file name is too long" });
      return undefined;
    }
    const { body, dropped } = noteBody(read.body, file);
    // A title that looks like it holds a secret gives way to the entry's name.
    const title = lineHoldsSecret(read.title) ? noteTitle((name.split(/[/#]/).pop() ?? name).replace(/\.md$/i, "").replace(/[-_]+/g, " ")) : read.title;
    if (dropped || title !== read.title) this.options.log("cli-memory.secret-lines-left-out", { file, lines: dropped, title: title !== read.title });
    if (!body || !title) return undefined;
    const entry: CliMemoryEntry = {
      provider, file, name, kind: read.kind, title, body, tags: read.tags,
      ...(projectPath ? { projectPath } : {}),
      ...(!projectPath && unmatchedFolder ? { unmatchedFolder } : {})
    };
    // Codex entries key by logical name (`memory_summary.md` / `MEMORY.md#...`)
    // while `hash` includes `file`, so switching memories_v2/ <-> memories/
    // always re-syncs the newly active store even when v1 text is unchanged.
    const key = provider === "codex" ? `${provider}:${name}` : `${provider}:${file}`;
    return { key, hash: createHash("sha256").update(JSON.stringify(entry)).digest("hex"), entry };
  }
}

/** Maps a legacy `codex:<path>/memory_summary.md` or `codex:<path>/MEMORY.md#<group>`
 *  state key to its logical `codex:<name>` key so upgrading preserves knownNoteId. */
function legacyCodexEntryKey(key: string): string | undefined {
  if (!key.startsWith("codex:")) return undefined;
  const rest = key.slice("codex:".length);
  if (/[\\/]memory_summary\.md$/i.test(rest)) return "codex:memory_summary.md";
  const group = /[\\/](MEMORY\.md#.+)$/i.exec(rest);
  return group ? `codex:${group[1]}` : undefined;
}

/** Files left out for their size, said once per run. */
const skippedLarge = new Set<string>();
/** Symlinks left out without following, said once per run. */
const skippedSymlinks = new Set<string>();

async function directoryKind(dir: string): Promise<"dir" | "symlink" | "other"> {
  const info = await lstat(dir).catch(() => undefined);
  if (info?.isSymbolicLink()) return "symlink";
  return info?.isDirectory() ? "dir" : "other";
}

/** A regular file's text, never through a link (also not one put there
 *  after it was looked at); undefined when it cannot be read so. */
async function readRegularFile(file: string, maxBytes = ENTRY_FILE_MAX_BYTES): Promise<string | undefined> {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => undefined);
  if (!handle) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) return undefined;
    return await handle.readFile("utf8");
  } catch {
    return undefined;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** Entries in requests under the server's limits (count and size). */
function pages(entries: LocalEntry[]): LocalEntry[][] {
  const out: LocalEntry[][] = [];
  let page: LocalEntry[] = [];
  let size = 0;
  for (const item of entries) {
    const itemSize = Buffer.byteLength(JSON.stringify(item.entry)) + 1;
    if (page.length && (page.length >= CLI_MEMORY_SYNC_PAGE || size + itemSize > MEMORY_IMPORT_PAGE_BYTES)) {
      out.push(page);
      page = [];
      size = 0;
    }
    page.push(item);
    size += itemSize;
  }
  if (page.length) out.push(page);
  return out;
}
