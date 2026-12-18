import type { DeviceEventBlobReference } from "../../shared/deviceEventBlobs";
import { HUB_AUTH_MAX_SKEW_MS, type HubDevice } from "../../shared/hubProtocol";
import {
  canonicalMachineClaim, canonicalMachineInvite, hubMachineClaimSigningText, hubMachineInviteSigningText, isHubMachineClaim, isHubMachineInvite,
  isMachineAwsProof, isMachineInviteId, isMachineJoinNonce, MACHINE_CLAIM_KEPT_MS, MACHINE_INVITE_LIFETIME_MS, type HubMachineClaimSettlement,
  type HubMachineClaim, type HubMachineEnrollRequest, type HubMachineEnrollResponse, type HubMachineJoinCheckResponse
} from "../../shared/machineJoin";
import { canonicalMachineDiskKeyRecord, isMachineDiskKeyRecord, machineDiskKeyRecordText } from "../../shared/machineDiskKey";
import { deviceIdForPublicKey, sha256Hex, verifyHubText } from "../../main/services/hubAuth";
import { ENROLL_ATTEMPTS_ALL } from "./constants";
import { HubRequestError } from "./httpAnswers";
import type { HubServerModules } from "./modules";
import type { HubServerDependencies } from "./dependencies";

/** Requests a machine sends while it joins, per address and minute: a waiting
 *  machine asks every 15 seconds, and a few on one Mac share its address. */
const JOIN_ATTEMPTS_PER_ADDRESS = 30;
/** A sealed package or enrollment is a small JSON envelope. */
const SEALED_MAX_LENGTH = 16 * 1024;
/** An AWS instance's proof: its role's session token is the long part. */
const PROOF_MAX_LENGTH = 12 * 1024;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const SEALED = /^\{"v":1,"alg":"A256GCM",/;
/** Why the server keeps a machine program's archive: a link names it. */
const RUNTIME_PIN = "machine-runtime";

/** Machines that join by a Server link (shared/machineJoin.ts). The server
 *  keeps the link's token hash and the package sealed with a key it does not
 *  have; it holds one claim per link for the owner, who decides. */
export class MachineEnrollment {
  private readonly attempts = new Map<string, number[]>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly server: Pick<HubServerModules, "deviceAuth">,
    private readonly deps: Pick<HubServerDependencies, "now" | "options">
  ) {}

  limit(address: string): void {
    const now = this.deps.now();
    const recent = (this.attempts.get(address) ?? []).filter((at) => now - at < 60_000);
    const all = [...this.attempts.values()].reduce((count, list) => count + list.filter((at) => now - at < 60_000).length, 0);
    if (recent.length >= JOIN_ATTEMPTS_PER_ADDRESS || all >= ENROLL_ATTEMPTS_ALL) throw new HubRequestError(429, "Too many requests; try again in a minute.");
    recent.push(now);
    this.attempts.set(address, recent);
    if (this.attempts.size > 1_000) {
      for (const [key, list] of this.attempts) if (!list.some((at) => now - at < 60_000)) this.attempts.delete(key);
    }
  }

  /** The owner registers a link it made. */
  async saveInvite(owner: HubDevice, value: unknown): Promise<{ ok: true; inviteId: string }> {
    if (owner.role !== "owner") throw new HubRequestError(403, "Only the desktop that set up this hub makes Server links.");
    const body = value as { invite?: unknown; signature?: unknown; sealedPackage?: unknown; challenge?: unknown } | undefined;
    if (!isHubMachineInvite(body?.invite)) throw new HubRequestError(400, "Invalid invite.");
    const invite = canonicalMachineInvite(body.invite);
    const now = this.deps.now();
    const expiresAt = Date.parse(invite.expiresAt);
    if (invite.hubId !== this.deps.options.hubId || invite.issuerDeviceId !== owner.deviceId ||
        expiresAt <= now || expiresAt - now > MACHINE_INVITE_LIFETIME_MS + HUB_AUTH_MAX_SKEW_MS) {
      throw new HubRequestError(400, "Invalid invite.");
    }
    if (typeof body.signature !== "string" || !verifyHubText(owner.publicKeyDerBase64, hubMachineInviteSigningText(invite), body.signature)) {
      throw new HubRequestError(400, "The invite's signature does not verify.");
    }
    // A link's package is sealed with its secret; an AWS instance's is in
    // its start-up data, and it signs the challenge kept here instead.
    const aws = invite.proof === "aws";
    if (aws ? body.sealedPackage !== undefined || !isMachineJoinNonce(body.challenge)
      : typeof body.sealedPackage !== "string" || body.sealedPackage.length > SEALED_MAX_LENGTH || !SEALED.test(body.sealedPackage) || body.challenge !== undefined) {
      throw new HubRequestError(400, "Invalid invite.");
    }
    if (invite.runtime) {
      // The program a machine made with this link installs: put up first,
      // and kept as long as the link can be used.
      const blobs = this.deps.options.storage.deviceEventBlobs();
      if (!await blobs.verify(invite.runtime).catch(() => false)) {
        throw new HubRequestError(409, "The machine program this link names is not on the server. Get the link again.");
      }
      await blobs.pin([invite.runtime.blobHash], RUNTIME_PIN, expiresAt);
    }
    await this.deps.options.storage.hubMachineJoin().saveInvite(invite, body.signature, aws ? "" : body.sealedPackage as string, new Date(now).toISOString(),
      aws ? body.challenge as string : undefined);
    return { ok: true, inviteId: invite.inviteId };
  }

  /** The owner's computer names what an AWS instance signs next: a proof
   *  that aged out while it was away is made again over a fresh one. */
  async setChallenge(owner: HubDevice, value: unknown): Promise<{ ok: true }> {
    if (owner.role !== "owner") throw new HubRequestError(403, "Only the desktop that set up this hub accepts machines.");
    const body = value as { inviteId?: unknown; challenge?: unknown } | undefined;
    if (!isMachineInviteId(body?.inviteId) || !isMachineJoinNonce(body.challenge)) throw new HubRequestError(400, "Invalid challenge.");
    if (!await this.deps.options.storage.hubMachineJoin().setChallenge(body.inviteId, body.challenge)) throw gone();
    return { ok: true };
  }

  /** The owner withdraws an invite nothing claimed (an instance that was
   *  never launched, or did not claim in time). */
  async revoke(owner: HubDevice, value: unknown): Promise<{ ok: true }> {
    if (owner.role !== "owner") throw new HubRequestError(403, "Only the desktop that set up this hub makes Server links.");
    const inviteId = (value as { inviteId?: unknown } | undefined)?.inviteId;
    if (!isMachineInviteId(inviteId)) throw new HubRequestError(400, "Invalid invite.");
    if (!await this.deps.options.storage.hubMachineJoin().revoke(inviteId)) throw new HubRequestError(409, "A machine has claimed it already.");
    return { ok: true };
  }

  /** A link checked before a machine is made with it: whose server, and
   *  whether it is still good. Nothing is spent. */
  async check(value: unknown): Promise<HubMachineJoinCheckResponse> {
    const token = (value as { token?: unknown } | undefined)?.token;
    if (typeof token !== "string" || !TOKEN.test(token)) throw new HubRequestError(400, "Invalid Server link.");
    const stored = await this.deps.options.storage.hubMachineJoin().byTokenHash(sha256Hex(token));
    if (!stored || (!stored.claim && Date.parse(stored.invite.expiresAt) <= this.deps.now())) throw gone();
    return {
      ok: true, invite: stored.invite, sealedPackage: stored.sealedPackage, state: stored.claim?.state ?? "open",
      ...(stored.challenge ? { challenge: stored.challenge } : {})
    };
  }

  /**
   * The machine program a link names, for a machine that has no key yet:
   * the token is the only right to it, as long as the link can be used or
   * the machine that claimed it may still be setting up. The archive is
   * named by the link's sealed package, so the machine checks what it got.
   */
  async runtime(value: unknown): Promise<DeviceEventBlobReference> {
    const token = (value as { token?: unknown } | undefined)?.token;
    if (typeof token !== "string" || !TOKEN.test(token)) throw new HubRequestError(400, "Invalid Server link.");
    const stored = await this.deps.options.storage.hubMachineJoin().byTokenHash(sha256Hex(token));
    if (!stored || (!stored.claim && Date.parse(stored.invite.expiresAt) <= this.deps.now()) || stored.claim?.state === "refused") throw gone();
    if (!stored.invite.runtime) throw new HubRequestError(404, "This Server link names no machine program. Its owner updates AccordAgents, then sends a new link.");
    return stored.invite.runtime;
  }

  /** A machine claims a link with its key; asked again, it learns how its
   *  claim stands. One at a time, so a link is claimed once. */
  enroll(value: unknown): Promise<HubMachineEnrollResponse> {
    const run = this.queue.then(() => this.enrollNow(value));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async enrollNow(value: unknown): Promise<HubMachineEnrollResponse> {
    const request = value as Partial<HubMachineEnrollRequest> | undefined;
    const refused = () => new HubRequestError(400, "Invalid join request.");
    if (!request || typeof request.token !== "string" || !TOKEN.test(request.token) || !isHubMachineClaim(request.claim) ||
        typeof request.claimSignature !== "string" || request.claimSignature.length > 200) {
      throw refused();
    }
    const byLink = typeof request.confirmation === "string" && /^[A-Za-z0-9_-]{43}$/.test(request.confirmation) && request.awsProof === undefined;
    const proof = request.confirmation === undefined && isMachineAwsProof(request.awsProof) ? JSON.stringify(request.awsProof) : undefined;
    if (!byLink && (!proof || proof.length > PROOF_MAX_LENGTH)) throw refused();
    const claim = canonicalMachineClaim(request.claim);
    if (claim.hubId !== this.deps.options.hubId || deviceIdForPublicKey(claim.publicKeyDerBase64) !== claim.deviceId) throw refused();
    // A virtual machine's disk key record: exactly the one its claim names.
    const diskKey = request.diskKey === undefined ? undefined : isMachineDiskKeyRecord(request.diskKey) ? canonicalMachineDiskKeyRecord(request.diskKey) : null;
    if (diskKey === null || Boolean(diskKey) !== Boolean(claim.diskKeyHash) ||
        (diskKey && sha256Hex(machineDiskKeyRecordText(claim.deviceId, diskKey)) !== claim.diskKeyHash)) {
      throw refused();
    }
    if (!verifyHubText(claim.publicKeyDerBase64, hubMachineClaimSigningText(claim), request.claimSignature)) {
      throw new HubRequestError(400, "The join request's signature does not verify.");
    }
    const joins = this.deps.options.storage.hubMachineJoin();
    const stored = await joins.byTokenHash(sha256Hex(request.token));
    if (!stored || claim.inviteId !== stored.invite.inviteId) throw gone();
    if ((stored.invite.proof === "aws") !== Boolean(proof)) throw refused();
    // An AWS instance's proof counts only over the challenge that stands; one
    // over an older challenge is answered with the new one, to sign again.
    const signed = request.awsProof?.headers["x-accordagents-challenge"];
    const current = proof !== undefined && signed !== undefined && signed === stored.challenge;
    const challenge = stored.challenge ? { challenge: stored.challenge } : {};
    if (stored.claim) {
      // The same machine asking again (to learn whether it was accepted, or
      // its answer was lost) is told; any other is refused.
      if (stored.claim.deviceId !== claim.deviceId) throw gone();
      if (current && stored.claim.state === "pending" && stored.claim.confirmation !== proof) {
        await joins.replaceProof(stored.invite.inviteId, claim.deviceId, proof!, signed!);
      }
      // Sent again, a claim never changes or brings back a disk key record.
      return {
        ok: true, state: stored.claim.state, ...challenge,
        ...(stored.claim.state === "accepted" && stored.claim.sealedEnrollment ? { sealedEnrollment: stored.claim.sealedEnrollment } : {}),
        ...await this.storedDiskKeyHash(claim)
      };
    }
    if (proof && !current) return { ok: true, state: "pending", ...challenge };
    const now = this.deps.now();
    if (Date.parse(stored.invite.expiresAt) <= now) throw gone();
    if (Math.abs(Date.parse(claim.claimedAt) - now) > HUB_AUTH_MAX_SKEW_MS) {
      throw new HubRequestError(400, "This machine's clock is off. Set it to update automatically, then try again.");
    }
    // A key already on the roster is a device the owner knows as something
    // else: it does not become a machine by a link.
    if ((await this.deps.options.storage.hub().devices()).some((device) => device.deviceId === claim.deviceId)) {
      throw new HubRequestError(409, "This machine is already connected to this server.");
    }
    const at = new Date(now).toISOString();
    if (!await joins.claim(stored.invite.inviteId, claim, request.claimSignature, proof ?? request.confirmation!, at, diskKey)) throw gone();
    // Claimed: the machine may still be setting up when the link lapses, so
    // its program stays as long as the claim does.
    if (stored.invite.runtime) {
      await this.deps.options.storage.deviceEventBlobs().pin([stored.invite.runtime.blobHash], RUNTIME_PIN, now + MACHINE_CLAIM_KEPT_MS).catch(() => undefined);
    }
    this.deps.options.debugLog?.("hub.machine.claimed", { deviceId: claim.deviceId, inviteId: stored.invite.inviteId });
    return { ok: true, state: "pending", ...challenge, ...await this.storedDiskKeyHash(claim) };
  }

  /** The hash of the disk key record as the server stored it (read back,
   *  not echoed), for a claim that filed one. */
  private async storedDiskKeyHash(claim: HubMachineClaim): Promise<{ diskKeyHash?: string }> {
    if (!claim.diskKeyHash) return {};
    const kept = (await this.deps.options.storage.hubMachineDiskKeys().keys(claim.deviceId)).current;
    return kept ? { diskKeyHash: sha256Hex(machineDiskKeyRecordText(claim.deviceId, kept)) } : {};
  }

  /** The owner accepts (with the machine's sealed enrollment) or refuses a claim. */
  async settle(owner: HubDevice, value: unknown): Promise<{ ok: true }> {
    if (owner.role !== "owner") throw new HubRequestError(403, "Only the desktop that set up this hub accepts machines.");
    const body = value as Partial<HubMachineClaimSettlement> | undefined;
    if (!body || !isMachineInviteId(body.inviteId) || typeof body.deviceId !== "string" || body.deviceId.length > 200 ||
        (body.outcome !== "accepted" && body.outcome !== "refused") ||
        (body.outcome === "accepted" && (typeof body.sealedEnrollment !== "string" || body.sealedEnrollment.length > SEALED_MAX_LENGTH || !SEALED.test(body.sealedEnrollment))) ||
        (body.outcome === "refused" && body.sealedEnrollment !== undefined)) {
      throw new HubRequestError(400, "Invalid settlement.");
    }
    const settled = await this.deps.options.storage.hubMachineJoin().settle(body.inviteId, body.deviceId, body.outcome,
      body.sealedEnrollment, new Date(this.deps.now()).toISOString());
    if (!settled) throw new HubRequestError(409, "That claim was already settled another way, or is gone.");
    this.server.deviceAuth.invalidateRoster();
    this.deps.options.debugLog?.("hub.machine.settled", { deviceId: body.deviceId, inviteId: body.inviteId, outcome: body.outcome });
    return { ok: true };
  }
}

function gone(): HubRequestError {
  return new HubRequestError(410, "This Server link was already used or has expired. Ask for a new one.");
}
