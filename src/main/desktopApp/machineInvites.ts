import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import os from "node:os";
import { promisify } from "node:util";
import { MACHINE_CLAIM_POLL_MS, type HubMachineClaimRecord, type HubMachineInvite } from "../../shared/machineJoin";
import type { HubRosterResponse } from "../../shared/hubProtocol";
import type { CreateMachineInviteResult } from "../../shared/machineLink";
import { HubHttpError, type HubClient } from "../services/hubClient";
import { machineName } from "../services/machineJoinClient";
import { machineClaimRefusal, makeMachineInvite, sealMachineEnrollment, type MachineInviteOwner } from "../services/machineJoinOwner";
import { machineRuntimeArchive, type MachineRuntimeArchive } from "../services/machineRuntimeArchive";
import { awsClaimProven } from "./awsMachineJoin";
import { SET_UP_SERVER_FOR_MACHINES, createMachine, machineRuntimePayload, requireMachineLink } from "./machines";
import { machineListResult } from "./machineRequests";
import { publishHubRoster, scheduleEnrolledPhones } from "./hubRoster";
import { sendToMainWindow } from "./windowState";
import type { StoredMachineInvite } from "../services/settings";
import type { DesktopApp } from "./desktopApp";

/** The name whoever creates the machine sees: "<name>'s server". */
async function ownerName(): Promise<string> {
  if (process.platform === "darwin") {
    const full = await promisify(execFile)("id", ["-F"], { timeout: 2_000 }).then(({ stdout }) => stdout.trim()).catch(() => "");
    if (full) return full;
  }
  return os.userInfo().username;
}

/**
 * A Server link for a remote VM (agreement «единый механизм обслуживания
 * машин через сервер», 2.2): saved here first, then registered with the
 * User's server, which keeps only what lets it check the link. The machine
 * made with it claims it on the server; this computer accepts it from the
 * roster it reads (admitMachineClaims).
 */
export async function createMachineInvite(desktopApp: DesktopApp): Promise<CreateMachineInviteResult> {
  const { client, hubId, owner } = await machineInviteOwner(desktopApp);
  // The program the machine installs goes to the server first; the link's
  // package names it, so the server cannot give the machine another one.
  const runtime = await machineRuntimeArchive(machineRuntimePayload());
  const made = await makeMachineInvite({ ...owner, runtime: runtime.offer });
  await desktopApp.settingsService.saveMachineInvite({
    inviteId: made.invite.inviteId, issuedAt: made.invite.issuedAt, expiresAt: made.invite.expiresAt, confirmKey: made.confirmKey
  });
  try {
    await putInvite(client, hubId, runtime, made.invite, made.signature, { sealedPackage: made.sealedPackage });
  } catch (error) {
    // The server does not have it, so nothing can claim it: not kept, and
    // the roster is not read faster for it.
    await desktopApp.settingsService.dropMachineInvite(made.invite.inviteId).catch(() => undefined);
    throw error;
  }
  void desktopApp.debugLogService.write("machine.invite.created", { inviteId: made.invite.inviteId });
  // The machine claims it on the server: the roster is read often while the
  // link waits to be used, so the machine is accepted soon after.
  scheduleEnrolledPhones(desktopApp, MACHINE_CLAIM_POLL_MS);
  return { link: made.link, expiresAt: made.invite.expiresAt };
}

/** Who makes an invite on this computer, for the server it is linked to. */
export async function machineInviteOwner(desktopApp: DesktopApp): Promise<{ client: HubClient; hubId: string; owner: MachineInviteOwner }> {
  const hub = await desktopApp.settingsService.getHubConfig().catch(() => undefined);
  const client = desktopApp.hubClient;
  if (!hub || !client) throw new Error(SET_UP_SERVER_FOR_MACHINES);
  if (!hub.hubId || !hub.hubKey) throw new Error("This computer does not know your server's key yet. Update your server from Settings → Your server, then try again.");
  if (!desktopApp.hubOwnerConfirmed) throw new Error("Your server has not confirmed this computer yet. Try again in a moment.");
  const identity = await desktopApp.deviceIdentityService.getOrCreateDeviceIdentity();
  return { client, hubId: hub.hubId, owner: { identity, hub: { url: hub.url, hubId: hub.hubId, hubKey: hub.hubKey }, ownerName: await ownerName() } };
}

/** The machine programs this desktop has put on a server in this run. A
 *  second link does not send them again: the server keeps one while a link or
 *  a claim names it, and says when it no longer has it (409), and then it is
 *  sent again. Each fragment sent to a server that has the whole program
 *  makes it read the program through once more. */
const runtimeOnServer = new Set<string>();

/** The program this desktop ships, read and packed once per run: its files
 *  do not change while it runs, and every publication of a machine's
 *  document names it. */
let shipped: Promise<MachineRuntimeArchive> | undefined;
export function shippedRuntime(): Promise<MachineRuntimeArchive> {
  shipped ??= machineRuntimeArchive(machineRuntimePayload()).catch((error: unknown) => { shipped = undefined; throw error; });
  return shipped;
}

/** The program on the server once per server and run of this desktop, for
 *  the machines that update themselves from their documents (2.6). */
export async function putRuntimeOnce(client: HubClient, hubId: string, runtime: MachineRuntimeArchive): Promise<void> {
  const key = `${hubId} ${runtime.offer.archive.blobHash}`;
  if (runtimeOnServer.has(key)) return;
  await client.uploadBytes(runtime.bytes, runtime.offer.archive);
  runtimeOnServer.add(key);
}

/** The server said it no longer has this program: it goes up again. */
export function forgetRuntimeOnServer(blobHashes: readonly string[]): void {
  for (const key of [...runtimeOnServer]) if (blobHashes.some((hash) => key.endsWith(` ${hash}`))) runtimeOnServer.delete(key);
}

/** The program first, then the invite that names it. */
export async function putInvite(
  client: HubClient, hubId: string, runtime: MachineRuntimeArchive, invite: HubMachineInvite, signature: string,
  sealed: { sealedPackage: string } | { challenge: string }
): Promise<void> {
  const key = `${hubId} ${runtime.offer.archive.blobHash}`;
  const known = runtimeOnServer.has(key);
  if (!known) await client.uploadBytes(runtime.bytes, runtime.offer.archive);
  runtimeOnServer.add(key);
  try {
    await client.putMachineInvite(invite, signature, sealed);
  } catch (error) {
    runtimeOnServer.delete(key);
    if (error instanceof HubHttpError && error.status === 404) {
      throw new Error("Your server runs an older program. Update it from Settings → Your server, then try again.");
    }
    if (!known || !(error instanceof HubHttpError && error.status === 409)) throw error;
    await client.uploadBytes(runtime.bytes, runtime.offer.archive);
    runtimeOnServer.add(key);
    await client.putMachineInvite(invite, signature, sealed);
  }
}

/** True while a link this computer made may still be claimed or is being
 *  accepted: the roster is read more often until it lapses. A claim still
 *  open after that is taken at the usual pace. */
export async function machineInviteWaiting(desktopApp: DesktopApp): Promise<boolean> {
  const invites = await desktopApp.settingsService.listMachineInvites().catch(() => []);
  return invites.some((invite) => (invite.state === "pending" || invite.state === "accepting") && Date.parse(invite.expiresAt) > Date.now());
}

/** One pass over the claims at a time, and a removal waits for it: two
 *  passes would both make the machine a claim names. */
const claimPasses = new WeakMap<DesktopApp, Promise<void>>();

function oneClaimPassAtATime(desktopApp: DesktopApp, work: () => Promise<void>): Promise<void> {
  const next = (claimPasses.get(desktopApp) ?? Promise.resolve()).then(work, work);
  const settled = next.catch(() => undefined);
  claimPasses.set(desktopApp, settled);
  void settled.then(() => { if (claimPasses.get(desktopApp) === settled) claimPasses.delete(desktopApp); });
  return next;
}

/**
 * A remote VM removed while it was still being accepted: its claim is
 * refused (on the next pass), so it is not made again. One already accepted
 * is only dropped from the roster, as any machine.
 */
export function refuseRemovedMachineClaim(desktopApp: DesktopApp, machine: { id: string; joinedByLink?: string }): Promise<void> {
  const inviteId = machine.joinedByLink;
  if (!inviteId) return Promise.resolve();
  return oneClaimPassAtATime(desktopApp, async () => {
    const invite = (await desktopApp.settingsService.listMachineInvites()).find((item) => item.inviteId === inviteId);
    if (invite?.state !== "accepting" || !invite.deviceId || invite.machineId !== machine.id) return;
    await desktopApp.settingsService.advanceMachineInvite(inviteId, { state: "refused", deviceId: invite.deviceId });
  });
}

/**
 * The machines that claimed this computer's Server links, as the roster
 * names them: each checked here (its own link, the machine's key, its
 * confirmation from the link's secret) and accepted, or refused. Accepting
 * is repeated until the server has the answer: the machine record is chosen
 * once, then made, named on the roster and its enrollment sealed for it.
 */
export function admitMachineClaims(desktopApp: DesktopApp, roster: HubRosterResponse): Promise<void> {
  const claims = roster.machineClaims ?? [];
  if (claims.length === 0) return Promise.resolve();
  return oneClaimPassAtATime(desktopApp, () => admitClaims(desktopApp, roster, claims));
}

async function admitClaims(desktopApp: DesktopApp, roster: HubRosterResponse, claims: HubMachineClaimRecord[]): Promise<void> {
  const invites = await desktopApp.settingsService.listMachineInvites();
  for (const record of claims) {
    await admitMachineClaim(desktopApp, roster, record, invites.find((invite) => invite.inviteId === record.invite.inviteId)).catch((error: unknown) => {
      void desktopApp.debugLogService.write("machine.claim.error", {
        inviteId: record.invite.inviteId, deviceId: record.claim.deviceId, message: error instanceof Error ? error.message : String(error)
      });
    });
  }
}

async function admitMachineClaim(desktopApp: DesktopApp, roster: HubRosterResponse, record: HubMachineClaimRecord,
  invite: StoredMachineInvite | undefined): Promise<void> {
  const client = desktopApp.hubClient;
  const hub = await desktopApp.settingsService.getHubConfig();
  if (!client || !hub?.hubId) return;
  const identity = await desktopApp.deviceIdentityService.getOrCreateDeviceIdentity();
  const deviceId = record.claim.deviceId;
  const machines = await desktopApp.settingsService.listMachines();
  const refuse = async (reason: string): Promise<void> => {
    await client.settleMachineClaim({ inviteId: record.invite.inviteId, deviceId, outcome: "refused" });
    if (invite) await desktopApp.settingsService.advanceMachineInvite(invite.inviteId, { state: "refused", deviceId }).catch(() => undefined);
    void desktopApp.debugLogService.write("machine.claim.refused", { inviteId: record.invite.inviteId, deviceId, reason });
  };
  if (invite?.state === "refused") return refuse("refused-before");
  let machineId: string;
  if (invite?.state === "accepted") {
    // Accepted here, and the server did not keep the answer: sent again,
    // only for the very key that was accepted.
    const machine = machines.find((item) => item.id === invite.machineId);
    // Removed here before the server kept the answer: the machine is told
    // no, instead of waiting on for good.
    if (!machine) return refuse("removed");
    if (machine.deviceId !== deviceId || machine.devicePublicKeyDerBase64 !== record.claim.publicKeyDerBase64) return;
    machineId = machine.id;
  } else {
    // A link not made here, or a machine that did not prove its key and the
    // link's secret, is refused.
    const confirmKey = invite ? desktopApp.settingsService.machineInviteConfirmKey(invite) : undefined;
    const refusal = machineClaimRefusal(record, { identity, hubId: hub.hubId }, confirmKey ? { confirmKey } : invite?.aws ? { aws: true } : undefined);
    if (refusal) return refuse(refusal);
    if (invite!.deviceId && invite!.deviceId !== deviceId) return refuse("other-machine");
    // An AWS instance: the instance this computer launched, as STS says.
    let awsInstanceId: string | undefined;
    if (invite!.aws) {
      const proven = await awsClaimProven(desktopApp, client, invite!, record, hub.hubId);
      if (proven === "wait") return;
      if (typeof proven === "string") return refuse(proven);
      awsInstanceId = proven.instanceId;
    }
    // A device this computer already knows as something else does not
    // become a machine by a link.
    const known = machines.find((machine) => machine.deviceId === deviceId);
    if (deviceId === identity.originId || (known && known.joinedByLink !== record.invite.inviteId) ||
        (await desktopApp.settingsService.listTrustedDevices()).some((device) => device.deviceId === deviceId)) {
      return refuse("known-device");
    }
    // The machine record is chosen once; every step after it is repeated
    // until the server has the answer.
    machineId = (await desktopApp.settingsService.advanceMachineInvite(record.invite.inviteId, {
      state: "accepting", deviceId, machineId: invite!.machineId ?? randomUUID()
    })).machineId!;
    const machine = machines.find((item) => item.id === machineId);
    if (machine) await requireMachineLink(desktopApp).connectMachine(machine);
    // An AWS machine is its instance's: the AWS page, its power and its idle
    // stop find it by that.
    else await createMachine(desktopApp, { name: machineName(record.claim.name) }, awsInstanceId, { id: machineId, inviteId: record.invite.inviteId });
    await requireMachineLink(desktopApp).adoptMachineIdentity(machineId, { originId: deviceId, publicKeyDerBase64: record.claim.publicKeyDerBase64 });
  }
  // The machine reads nothing until the server's roster names it: the
  // answer goes once it does (the roster is read again soon).
  if (!roster.devices.some((device) => device.deviceId === deviceId && device.role === "machine")) {
    publishHubRoster(desktopApp);
    return;
  }
  const enrollment = JSON.parse(await requireMachineLink(desktopApp).enrollmentJson(machineId)) as unknown;
  await client.settleMachineClaim({
    inviteId: record.invite.inviteId, deviceId, outcome: "accepted", sealedEnrollment: await sealMachineEnrollment(identity, record, enrollment)
  });
  await desktopApp.settingsService.advanceMachineInvite(record.invite.inviteId, { state: "accepted", deviceId, machineId });
  void desktopApp.debugLogService.write("machine.claim.accepted", { inviteId: record.invite.inviteId, deviceId, machineId });
  sendToMainWindow(desktopApp, "machines:updated", await machineListResult(desktopApp));
}
