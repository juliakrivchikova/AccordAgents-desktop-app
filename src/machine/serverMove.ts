import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { HubClient, HubHttpError } from "../main/services/hubClient";
import type { HubSigningIdentity } from "../main/services/hubAuth";
import { machineDiskKeyRecordText } from "../shared/machineDiskKey";
import { sameHubUrl } from "../shared/machineJoin";
import type { MachineServerAddress } from "../shared/machineLink";
import { DiskHelperRefused, type DiskPassHelper } from "./diskPass";

/**
 * The owner's server moved (agreement «единый механизм…», 2.2; on disk
 * encryption, §11): the machine's document, read on the server it is on,
 * names the one its owner's computer uses now. Only while the old server is
 * still there can the machine learn of it; a machine that lost its server
 * for good is replaced (2.7.5).
 *
 * An encrypted VM first keeps its disk key record on the new server, as the
 * old one kept it, and reads it back: the record must be exactly its own and
 * must open its key with the pass on /boot, or it does not move. Only then
 * does its boot name the new server, then its program; once it started on
 * the new server, the old one forgets its record.
 */

/** The servers it left, or gave up moving to, that may still hold its disk
 *  key record: each is asked to forget it (finishServerMove). */
export const SERVER_MOVED_FROM_FILE = "server-moved-from.json";
/** A move whose checks passed, from just before its boot names the new
 *  server until its enrollment does: cut short between the two, the program
 *  finishes it as it starts again, before it reaches either server. */
export const SERVER_MOVING_FILE = "server-moving.json";

export class ServerMoveRefused extends Error {}

/** SERVER_MOVING_FILE: where its boot goes, the server it is on, and the
 *  servers earlier moves given up may have put its record on. */
interface MoveIntent { target: MachineServerAddress; movedFrom: MachineServerAddress; left?: MachineServerAddress[] }

const records = new Map<string, Promise<unknown>>();
/** One move, give-up or pass of asking left servers to forget at a time:
 *  a server is never asked to forget while a move puts its record there,
 *  which would leave its boot naming a server without its key (closing review, 2026-12-20). */
function serially<T>(userDataDir: string, work: () => Promise<T>): Promise<T> {
  const run = (records.get(userDataDir) ?? Promise.resolve()).then(work, work);
  records.set(userDataDir, run.catch(() => undefined));
  return run;
}

/** A move to another server whose end is not known yet (SERVER_MOVING_FILE). */
export function moveUnfinished(userDataDir: string): boolean {
  return existsSync(path.join(userDataDir, SERVER_MOVING_FILE));
}

export interface ServerMoveOptions {
  target: MachineServerAddress;
  /** The machine's enrollment (its pairing), rewritten to name the new server. */
  enrollmentPath: string;
  userDataDir: string;
  identity: () => Promise<HubSigningIdentity>;
  /** The server it is on now. */
  current: HubClient;
  encrypted: boolean;
  helper: DiskPassHelper;
  log: (event: string, data: Record<string, unknown>) => void;
  /** A client of another server (a test's own). */
  client?: (target: MachineServerAddress) => HubClient;
}

/** Whether the document names another server than the enrollment does: by
 *  its address (a machine set up before servers had keys names none). */
export function namesAnotherServer(enrollment: { hubUrl?: string }, target: MachineServerAddress | undefined): target is MachineServerAddress {
  return Boolean(target) && !sameHubUrl(target!.url, enrollment.hubUrl ?? "");
}

const clientOf = (options: ServerMoveOptions, target: MachineServerAddress) => options.client?.(target)
  ?? new HubClient({ url: target.url, identity: options.identity, expect: async () => ({ hubId: target.hubId, hubKey: target.hubKey }) });

/** Moves to the server the document names. Resolves once the program, started
 *  again, would meet it there; refuses (and stays) on anything it cannot check. */
export function moveToServer(options: ServerMoveOptions): Promise<void> {
  return serially(options.userDataDir, () => move(options));
}

async function move(options: ServerMoveOptions): Promise<void> {
  const { target, userDataDir } = options;
  const next = clientOf(options, target);
  // The new server proves its key and has this machine on its roster.
  const me = await next.me();
  if (me.role !== "machine") throw new ServerMoveRefused(`The new server knows this device as ${me.role}, not as a machine.`);
  const enrollment = JSON.parse(await readFile(options.enrollmentPath, "utf8")) as Record<string, unknown> & { hubUrl?: string; hubId?: string; hubKey?: string };
  const movedFrom: MachineServerAddress = { url: enrollment.hubUrl ?? "", hubId: enrollment.hubId ?? "", hubKey: enrollment.hubKey ?? "" };
  if (!options.encrypted) return completeMove(options, enrollment, target, movedFrom, [], false);
  const held = await options.current.machineDiskKey();
  if (held.next) throw new Error("A change of the disk's pass is not finished; the move waits for it.");
  // Noted as one to forget at (if it was) until the move ends there: a
  // move cut short here leaves its record on it. No forget pass runs meanwhile (serially).
  const intent = path.join(userDataDir, SERVER_MOVING_FILE);
  let earlier: MoveIntent | undefined;
  let left: MachineServerAddress[] = [];
  try {
    await next.moveMachineDiskKey(held.current);
    const kept = (await next.machineDiskKey()).current;
    if (machineDiskKeyRecordText(me.deviceId, kept) !== machineDiskKeyRecordText(me.deviceId, held.current)) {
      throw new ServerMoveRefused("The new server keeps another disk key record than this machine's.");
    }
    // It opens this disk's key with the pass /boot holds (no key leaves a server for it).
    await options.helper(["disk-pass-check", String(kept.generation), kept.confirmKey, kept.wrappedKey]);
    earlier = await readIntent(userDataDir);
    // A move before it that is not finished went elsewhere: that server is left too.
    left = earlier ? [...(earlier.left ?? []), earlier.target].filter((server) => !sameHubUrl(server.url, target.url)) : [];
    await writeAtomically(intent, JSON.stringify({ target, movedFrom, left } satisfies MoveIntent));
  } catch (error) {
    // Nothing durable is left only when this disk cannot be written at all.
    await noteLeft(userDataDir, [target], [movedFrom.url]).catch((noteError: unknown) => noteFailed(options, noteError));
    throw error;
  }
  // Refused before it wrote /boot, with no move unfinished before it: no
  // move to finish, and the new server is one to forget at. Anything else (a
  // write stopped part-way, a helper that timed out or was ended) may leave
  // /boot naming either server: the move is finished or given up later, as
  // one cut short (closing review, 2026-12-20).
  await options.helper(["disk-server", target.url, target.hubId, target.hubKey]).catch(async (error: unknown) => {
    // Not noted, the intent stays: given up, the new server is noted then.
    if (error instanceof DiskHelperRefused && !earlier) {
      await noteLeft(userDataDir, [target], [movedFrom.url]).then(() => rm(intent, { force: true })).catch((noteError: unknown) => noteFailed(options, noteError));
    }
    throw error;
  });
  await completeMove(options, enrollment, target, movedFrom, left, true);
}

/** Finishes a move cut short after its checks passed (SERVER_MOVING_FILE):
 *  its boot names the new server, then its enrollment. True when it did. */
export function finishCutShortMove(options: Pick<ServerMoveOptions, "enrollmentPath" | "userDataDir" | "helper" | "log">): Promise<boolean> {
  return serially(options.userDataDir, async () => {
    const intent = await readIntent(options.userDataDir);
    if (!intent) return false;
    const { target } = intent;
    await options.helper(["disk-server", target.url, target.hubId, target.hubKey]);
    const enrollment = JSON.parse(await readFile(options.enrollmentPath, "utf8")) as Record<string, unknown>;
    await completeMove(options, enrollment, target, intent.movedFrom, intent.left ?? [], true);
    return true;
  });
}

/** The latest document names the server it is on again: a move cut short
 *  is given up, its boot naming this server once more. */
export function abandonCutShortMove(options: Pick<ServerMoveOptions, "enrollmentPath" | "userDataDir" | "helper" | "log">): Promise<void> {
  return serially(options.userDataDir, async () => {
    const intent = await readIntent(options.userDataDir);
    if (!intent) return;
    const file = path.join(options.userDataDir, SERVER_MOVING_FILE);
    const enrollment = JSON.parse(await readFile(options.enrollmentPath, "utf8")) as { hubUrl?: string; hubId?: string; hubKey?: string };
    const current: MachineServerAddress = { url: enrollment.hubUrl ?? "", hubId: enrollment.hubId ?? "", hubKey: enrollment.hubKey ?? "" };
    // The server it gave up may hold its record: one to forget at, once its boot names this one again.
    const left = [...(intent.left ?? []), intent.target].filter((server) => !sameHubUrl(server.url, current.url));
    // Cut short or stopped part-way from here, it ends on the server it is on.
    await writeAtomically(file, JSON.stringify({ target: current, movedFrom: current, left } satisfies MoveIntent));
    await options.helper(["disk-server", current.url, current.hubId, current.hubKey]);
    await noteLeft(options.userDataDir, left, [current.url]);
    await rm(file, { force: true });
    options.log("machine.server-move.given-up", { stays: enrollment.hubUrl ?? "" });
  });
}

async function completeMove(options: Pick<ServerMoveOptions, "enrollmentPath" | "userDataDir" | "log">, enrollment: Record<string, unknown>,
  target: MachineServerAddress, movedFrom: MachineServerAddress, left: MachineServerAddress[], encrypted: boolean): Promise<void> {
  // The servers it leaves are noted before its enrollment names the new one,
  // and a note that cannot be written keeps the move unfinished: each is
  // always asked to forget its record (§11), never the one its boot names
  // (finishServerMove; closing review, 2026-12-20).
  if (encrypted) await noteLeft(options.userDataDir, [movedFrom, ...left], [target.url]);
  await writeAtomically(options.enrollmentPath, JSON.stringify({ ...enrollment, hubUrl: target.url, hubId: target.hubId, hubKey: target.hubKey }, null, 2));
  options.log("machine.server-moved", { to: target.url });
  await rm(path.join(options.userDataDir, SERVER_MOVING_FILE), { force: true });
}

async function readIntent(userDataDir: string): Promise<MoveIntent | undefined> {
  const file = path.join(userDataDir, SERVER_MOVING_FILE);
  return existsSync(file) ? JSON.parse(await readFile(file, "utf8")) as MoveIntent : undefined;
}

async function readLeft(userDataDir: string): Promise<MachineServerAddress[]> {
  const file = path.join(userDataDir, SERVER_MOVED_FROM_FILE);
  if (!existsSync(file)) return [];
  // A test build of this branch noted one server, not a list.
  const noted = JSON.parse(await readFile(file, "utf8")) as MachineServerAddress[] | MachineServerAddress;
  return Array.isArray(noted) ? noted : [noted];
}

/** Adds `servers` to those to forget at, without the ones named in `not`;
 *  the latest address of a server is the one kept. */
async function noteLeft(userDataDir: string, servers: MachineServerAddress[], not: string[]): Promise<void> {
  await writeLeft(userDataDir, [...await readLeft(userDataDir), ...servers].filter((server) => !not.some((url) => url && sameHubUrl(url, server.url))));
}

async function writeLeft(userDataDir: string, servers: MachineServerAddress[]): Promise<void> {
  const kept = servers.filter((server, index) => server.url && !servers.slice(index + 1).some((later) => sameHubUrl(later.url, server.url)));
  const file = path.join(userDataDir, SERVER_MOVED_FROM_FILE);
  if (kept.length) await writeAtomically(file, JSON.stringify(kept));
  else await rm(file, { force: true });
}

/** A move that failed keeps its own reason; what could not be noted is logged. */
function noteFailed(options: Pick<ServerMoveOptions, "log">, error: unknown): void {
  options.log("machine.server-move.note-failed", { message: error instanceof Error ? error.message : String(error) });
}

async function writeAtomically(file: string, text: string): Promise<void> {
  await writeFile(`${file}.moving`, text, { mode: 0o600 });
  await rename(`${file}.moving`, file);
}

/** The servers it left forget its disk key record, never one its boot names
 *  or may name (the one it is on; while a move is unfinished, every server
 *  its intent lists), nor the one the running program still talks to after
 *  a move, until it starts on the new one. One server per turn among the
 *  moves (serially): a server that does not answer holds a move up for that
 *  one server's identity check and request at most. True once nothing is left to do. */
export async function finishServerMove(options: Pick<ServerMoveOptions, "userDataDir" | "enrollmentPath" | "identity" | "log" | "client"> & {
  /** The server this program started on. */
  connectedTo: string;
}): Promise<boolean> {
  const dir = options.userDataDir;
  for (const server of await serially(dir, () => readLeft(dir))) await serially(dir, () => forgetAt(options, server.url));
  return serially(dir, async () => (await readLeft(dir)).length === 0);
}

async function forgetAt(options: Parameters<typeof finishServerMove>[0], url: string): Promise<void> {
  const servers = await readLeft(options.userDataDir);
  const left = servers.find((server) => sameHubUrl(server.url, url));
  if (!left) return;
  const without = (list: MachineServerAddress[]) => list.filter((server) => !sameHubUrl(server.url, url));
  const on = (JSON.parse(await readFile(options.enrollmentPath, "utf8")) as { hubUrl?: string }).hubUrl ?? "";
  if (sameHubUrl(url, on)) return writeLeft(options.userDataDir, without(servers));
  const intent = await readIntent(options.userDataDir);
  const held = [options.connectedTo, ...(intent ? [intent.target, intent.movedFrom, ...(intent.left ?? [])].map((server) => server.url) : [])];
  if (held.some((other) => other && sameHubUrl(other, url))) return;
  try {
    await (options.client?.(left) ?? new HubClient({ url: left.url, identity: options.identity, expect: async () => ({ hubId: left.hubId, hubKey: left.hubKey }) }))
      .forgetMachineDiskKey();
    options.log("machine.server-move.forgotten", { server: left.url });
  } catch (error) {
    // Not on its roster any more there (removed, or that server set up anew
    // with its key): it holds nothing of this machine's. A server that does
    // not prove its key is asked again, as the hub's queues do (HubIdentityError).
    if (!(error instanceof HubHttpError && (error.status === 401 || error.status === 404))) {
      options.log("machine.server-move.forget-failed", { server: left.url, message: error instanceof Error ? error.message : String(error) });
      return;
    }
  }
  await writeLeft(options.userDataDir, without(await readLeft(options.userDataDir)));
}

/** Asks the servers it left to forget its record (finishServerMove): once
 *  started, then every `retryMs` (a server noted meanwhile, say by a move
 *  that failed, is asked within that time), and at once when poked (a move
 *  given up); poked during a pass, once more after it. */
export function forgetLeftServers(options: Parameters<typeof finishServerMove>[0] & { retryMs: number }): { start(): void; poke(): void; stop(): void } {
  let started = false;
  let stopped = false;
  let running = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = (): void => {
    if (!started || stopped) return;
    if (running) {
      again = true;
      return;
    }
    clearTimeout(timer);
    timer = undefined;
    running = true;
    void finishServerMove(options).catch((error: unknown) => {
      options.log("machine.server-move.forget-pass-failed", { message: error instanceof Error ? error.message : String(error) });
    }).then(() => {
      running = false;
      if (stopped) return;
      if (again) {
        again = false;
        run();
        return;
      }
      timer = setTimeout(run, options.retryMs);
      timer.unref?.();
    });
  };
  return { start: () => { started = true; run(); }, poke: run, stop: () => { stopped = true; clearTimeout(timer); } };
}
