import { deriveMachineChannelKey } from "../../shared/machineChannelKey";
import {
  MACHINE_CLAIM_POLL_MS, canonicalMachineClaim, hubMachineClaimSigningText, isMachineJoinPackage, machineJoinEnrollmentRoom,
  normalHubUrl, parseMachineServerLink, type HubMachineClaim, type MachineJoinPackage
} from "../../shared/machineJoin";
import { assertMobilePairingPackage, type MobilePairingPackage } from "../../shared/mobilePairing";
import { deviceIdForPublicKey, sha256Hex, signHubText, type HubSigningIdentity } from "./hubAuth";
import { HubClient, HubHttpError, HubIdentityError, HubTransientError } from "./hubClient";
import { openChannelPayload } from "./machineChannelSealing";
import { machineClaimConfirmation, machineJoinKeys } from "./machineJoinCrypto";

/** A machine's enrollment once its owner accepted it: the server it is on,
 *  pinned (its id and own key, from the link's package). */
export type JoinedMachineEnrollment = MobilePairingPackage & { hubUrl: string; hubId: string; hubKey: string };

export type MachineJoinProgress =
  | { step: "checked"; ownerName: string; hubUrl: string }
  | { step: "waiting" }
  | { step: "unreachable"; message: string };

export class MachineJoinRefused extends Error {}

/** Tries again on what may pass (no answer, a server error, too many tries
 *  from this address): a waiting machine waits. A server that cannot prove
 *  the key the link names is not the owner's: nothing goes to it. */
function retryable(error: unknown): boolean {
  if (error instanceof HubIdentityError) return false;
  return error instanceof HubTransientError || (error instanceof HubHttpError && (error.status >= 500 || error.status === 429));
}

function refusal(error: unknown): Error {
  if (error instanceof HubHttpError && error.status === 410) return new MachineJoinRefused("This Server link was already used or has expired. Ask for a new one.");
  if (error instanceof HubHttpError && error.status === 409) return new MachineJoinRefused("This machine is already connected to that server.");
  if (error instanceof HubHttpError && error.status === 404) return new MachineJoinRefused("That server does not take machines by a Server link yet. Its owner updates the server, then sends a new link.");
  // Said to whoever creates the machine, not to the server's owner; the link
  // is kept, so a run on a working network tries it again.
  if (error instanceof HubIdentityError) {
    return new Error("The server in this Server link could not prove it is that server. Nothing was sent to it. Check this machine's network and run this again; if it keeps failing, ask the link's owner for a new one.");
  }
  return error instanceof Error ? error : new Error(String(error));
}

const pause = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return; }
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  const stop = (): void => { clearTimeout(timer); reject(signal?.reason); };
  signal?.addEventListener("abort", stop, { once: true });
});

/** What the link opens, checked against the invite the server keeps. */
async function openJoinPackage(client: HubClient, link: { hubUrl: string }, token: string, sealKey: string): Promise<MachineJoinPackage> {
  const checked = await client.checkMachineJoin(token);
  let opened: unknown;
  try { opened = await openChannelPayload(checked.sealedPackage, sealKey); } catch {
    throw new MachineJoinRefused("This Server link does not match what its server holds. Ask for a new one.");
  }
  if (!isMachineJoinPackage(opened) || opened.inviteId !== checked.invite?.inviteId || opened.hubId !== checked.invite.hubId ||
      checked.invite.tokenHash !== sha256Hex(token) || opened.ownerDeviceId !== checked.invite.issuerDeviceId ||
      deviceIdForPublicKey(opened.ownerPublicKeyDerBase64) !== opened.ownerDeviceId || normalHubUrl(opened.hubUrl) !== link.hubUrl) {
    throw new MachineJoinRefused("This Server link does not match what its server holds. Ask for a new one.");
  }
  return opened;
}

/**
 * Joins the server a Server link names (shared/machineJoin.ts): checks the
 * link, has the server prove it holds the key the link's package names,
 * claims the link with this machine's key and waits until the owner's
 * computer accepts it. Returns the enrollment the owner sealed for this
 * machine. Asked again after a restart, the same machine is told how its
 * claim stands; nothing is claimed twice.
 */
export async function joinByServerLink(options: {
  link: string;
  identity: HubSigningIdentity;
  name: string;
  platform: string;
  fetchImpl?: typeof fetch;
  pollMs?: number;
  signal?: AbortSignal;
  onProgress?: (progress: MachineJoinProgress) => void;
  /** Asked once the link is opened, before anything is claimed with it:
   *  throws to stop (a machine that already serves another owner). */
  beforeClaim?: (joinPackage: MachineJoinPackage) => Promise<void>;
  now?: () => number;
}): Promise<JoinedMachineEnrollment> {
  const link = parseMachineServerLink(options.link);
  if (!link) throw new MachineJoinRefused("This is not a Server link. It looks like https://<server>/join#…");
  const keys = machineJoinKeys(link.secret);
  const pollMs = options.pollMs ?? MACHINE_CLAIM_POLL_MS;
  const identity = async (): Promise<HubSigningIdentity> => options.identity;
  const retrying = async <T>(work: () => Promise<T>): Promise<T> => {
    for (;;) {
      try { return await work(); } catch (error) {
        if (!retryable(error)) throw refusal(error);
        options.onProgress?.({ step: "unreachable", message: error instanceof Error ? error.message : String(error) });
        await pause(pollMs, options.signal);
      }
    }
  };
  const joinPackage = await retrying(() => openJoinPackage(new HubClient({ url: link.hubUrl, identity, fetchImpl: options.fetchImpl }), link, keys.token, keys.sealKey));
  options.onProgress?.({ step: "checked", ownerName: joinPackage.ownerName, hubUrl: joinPackage.hubUrl });
  await options.beforeClaim?.(joinPackage);
  // From here on only the server that proves it holds the package's key.
  const pinned = new HubClient({
    url: joinPackage.hubUrl, identity, fetchImpl: options.fetchImpl,
    expect: async () => ({ hubId: joinPackage.hubId, hubKey: joinPackage.hubPublicKeyDerBase64 })
  });
  // Signed afresh for every try: a first claim that waited for the network
  // longer than the server's clock check allows is not refused for it (a
  // claim already filed is answered by the machine's key alone).
  const claimRequest = () => {
    const claim: HubMachineClaim = canonicalMachineClaim({
      version: 1, inviteId: joinPackage.inviteId, hubId: joinPackage.hubId, deviceId: options.identity.originId,
      publicKeyDerBase64: options.identity.publicKeyDerBase64, name: machineName(options.name), platform: options.platform,
      claimedAt: new Date(options.now?.() ?? Date.now()).toISOString()
    });
    return {
      token: keys.token, claim, claimSignature: signHubText(options.identity, hubMachineClaimSigningText(claim)),
      confirmation: machineClaimConfirmation(keys.confirmKey, claim)
    };
  };
  for (;;) {
    const answer = await retrying(() => pinned.enrollMachine(claimRequest()));
    if (answer.state === "refused") throw new MachineJoinRefused("The owner's computer did not accept this machine. Ask its owner for a new Server link.");
    if (answer.state === "accepted" && answer.sealedEnrollment) {
      return openEnrollment(answer.sealedEnrollment, options.identity, joinPackage);
    }
    options.onProgress?.({ step: "waiting" });
    await pause(pollMs, options.signal);
  }
}

async function openEnrollment(sealed: string, identity: HubSigningIdentity, joinPackage: MachineJoinPackage): Promise<JoinedMachineEnrollment> {
  const key = deriveMachineChannelKey(identity, joinPackage.ownerPublicKeyDerBase64, machineJoinEnrollmentRoom(joinPackage.inviteId));
  const enrollment = await openChannelPayload<unknown>(sealed, key);
  assertMobilePairingPackage(enrollment);
  // Only the computer that made the link commands this machine, and only
  // on the server the link named.
  if (enrollment.issuer.originId !== joinPackage.ownerDeviceId || enrollment.issuer.publicKeyDerBase64 !== joinPackage.ownerPublicKeyDerBase64 ||
      normalHubUrl(enrollment.hubUrl ?? "") !== normalHubUrl(joinPackage.hubUrl)) {
    throw new MachineJoinRefused("The enrollment this machine was sent does not come from the link's owner.");
  }
  return { ...enrollment, hubUrl: joinPackage.hubUrl, hubId: joinPackage.hubId, hubKey: joinPackage.hubPublicKeyDerBase64 };
}

/** What the machine calls itself, as a claim may carry it. */
export function machineName(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  return clean || "Machine";
}
