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

/** What the machine keeps until the server it left forgot its record. */
export const SERVER_MOVED_FROM_FILE = "server-moved-from.json";
/** A move whose checks passed, from just before its boot names the new
 *  server until its enrollment does: cut short between the two, the program
 *  finishes it as it starts again, before it reaches either server. */
export const SERVER_MOVING_FILE = "server-moving.json";

export class ServerMoveRefused extends Error {}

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
export async function moveToServer(options: ServerMoveOptions): Promise<void> {
  const { target } = options;
  const next = clientOf(options, target);
  // The new server proves its key and has this machine on its roster.
  const me = await next.me();
  if (me.role !== "machine") throw new ServerMoveRefused(`The new server knows this device as ${me.role}, not as a machine.`);
  const enrollment = JSON.parse(await readFile(options.enrollmentPath, "utf8")) as Record<string, unknown> & { hubUrl?: string; hubId?: string; hubKey?: string };
  if (options.encrypted) {
    const held = await options.current.machineDiskKey();
    if (held.next) throw new Error("A change of the disk's pass is not finished; the move waits for it.");
    await next.moveMachineDiskKey(held.current);
    const kept = (await next.machineDiskKey()).current;
    if (machineDiskKeyRecordText(me.deviceId, kept) !== machineDiskKeyRecordText(me.deviceId, held.current)) {
      throw new ServerMoveRefused("The new server keeps another disk key record than this machine's.");
    }
    // It opens this disk's key with the pass /boot holds (no key leaves a server for it).
    await options.helper(["disk-pass-check", String(kept.generation), kept.confirmKey, kept.wrappedKey]);
  }
  const movedFrom: MachineServerAddress = { url: enrollment.hubUrl ?? "", hubId: enrollment.hubId ?? "", hubKey: enrollment.hubKey ?? "" };
  if (options.encrypted) {
    const intent = path.join(options.userDataDir, SERVER_MOVING_FILE);
    const earlier = existsSync(intent);
    await writeAtomically(intent, JSON.stringify({ target, movedFrom }));
    // Refused before it wrote /boot, with no move unfinished before it: no
    // move to finish. Anything else (a write stopped part-way, a helper that
    // timed out or was ended) may leave /boot naming either server: the move
    // is finished or given up later, as one cut short (closing review, 2026-12-20).
    await options.helper(["disk-server", target.url, target.hubId, target.hubKey]).catch(async (error: unknown) => {
      if (error instanceof DiskHelperRefused && !earlier) await rm(intent, { force: true });
      throw error;
    });
  }
  await completeMove(options, enrollment, target, movedFrom, options.encrypted);
}

/** Finishes a move cut short after its checks passed (SERVER_MOVING_FILE):
 *  its boot names the new server, then its enrollment. True when it did. */
export async function finishCutShortMove(options: Pick<ServerMoveOptions, "enrollmentPath" | "userDataDir" | "helper" | "log">): Promise<boolean> {
  const file = path.join(options.userDataDir, SERVER_MOVING_FILE);
  if (!existsSync(file)) return false;
  const { target, movedFrom } = JSON.parse(await readFile(file, "utf8")) as { target: MachineServerAddress; movedFrom: MachineServerAddress };
  await options.helper(["disk-server", target.url, target.hubId, target.hubKey]);
  const enrollment = JSON.parse(await readFile(options.enrollmentPath, "utf8")) as Record<string, unknown>;
  await completeMove(options, enrollment, target, movedFrom, true);
  return true;
}

/** The latest document names the server it is on again: a move cut short
 *  is given up, its boot naming this server once more. */
export async function abandonCutShortMove(options: Pick<ServerMoveOptions, "enrollmentPath" | "userDataDir" | "helper" | "log">): Promise<void> {
  const file = path.join(options.userDataDir, SERVER_MOVING_FILE);
  if (!existsSync(file)) return;
  const enrollment = JSON.parse(await readFile(options.enrollmentPath, "utf8")) as { hubUrl?: string; hubId?: string; hubKey?: string };
  const current: MachineServerAddress = { url: enrollment.hubUrl ?? "", hubId: enrollment.hubId ?? "", hubKey: enrollment.hubKey ?? "" };
  // Cut short or stopped part-way from here, it ends on the server it is on.
  await writeAtomically(file, JSON.stringify({ target: current, movedFrom: current }));
  await options.helper(["disk-server", current.url, current.hubId, current.hubKey]);
  await rm(file, { force: true });
  options.log("machine.server-move.given-up", { stays: enrollment.hubUrl ?? "" });
}

async function completeMove(options: Pick<ServerMoveOptions, "enrollmentPath" | "userDataDir" | "log">, enrollment: Record<string, unknown>,
  target: MachineServerAddress, movedFrom: MachineServerAddress, encrypted: boolean): Promise<void> {
  // The server it leaves is noted before its enrollment names the new one,
  // and a note that cannot be written keeps the move unfinished: the one it
  // left is always asked to forget its record once it starts on the new one
  // (§11), never while it is still on it (finishServerMove; closing review, 2026-12-20).
  if (encrypted && movedFrom.url && !sameHubUrl(movedFrom.url, target.url)) {
    await writeAtomically(path.join(options.userDataDir, SERVER_MOVED_FROM_FILE), JSON.stringify(movedFrom));
  }
  await writeAtomically(options.enrollmentPath, JSON.stringify({ ...enrollment, hubUrl: target.url, hubId: target.hubId, hubKey: target.hubKey }, null, 2));
  options.log("machine.server-moved", { to: target.url });
  await rm(path.join(options.userDataDir, SERVER_MOVING_FILE), { force: true });
}

async function writeAtomically(file: string, text: string): Promise<void> {
  await writeFile(`${file}.moving`, text, { mode: 0o600 });
  await rename(`${file}.moving`, file);
}

/** Started on the new server: the one it left forgets its disk key record.
 *  True once nothing is left to do. */
export async function finishServerMove(options: Pick<ServerMoveOptions, "userDataDir" | "identity" | "log" | "client"> & {
  /** The server it is on now: never the one asked to forget. */
  serverUrl: string;
}): Promise<boolean> {
  const file = path.join(options.userDataDir, SERVER_MOVED_FROM_FILE);
  if (!existsSync(file)) return true;
  const left = JSON.parse(await readFile(file, "utf8")) as MachineServerAddress;
  if (sameHubUrl(left.url, options.serverUrl)) {
    await rm(file, { force: true });
    return true;
  }
  try {
    await (options.client?.(left) ?? new HubClient({ url: left.url, identity: options.identity, expect: async () => ({ hubId: left.hubId, hubKey: left.hubKey }) }))
      .forgetMachineDiskKey();
  } catch (error) {
    // Not on its roster any more there (removed, or that server set up
    // anew): it holds nothing of this machine's.
    if (!(error instanceof HubHttpError && (error.status === 401 || error.status === 404))) {
      options.log("machine.server-move.forget-failed", { message: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }
  await rm(file, { force: true });
  options.log("machine.server-move.forgotten", { server: left.url });
  return true;
}
