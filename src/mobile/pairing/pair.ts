import { createHubDeviceClient, createHubDeviceIdentity, enrollHubPhone, HubAnswerError, HubUnreachableError, sealHubDeviceIdentity, sha256Hex, type HubDeviceIdentity } from "../../shared/hubDeviceClient";
import { HUB_PHONE_PROTOCOL_VERSION } from "../../shared/hubProtocol";
import { readEnrolled } from "../protocol/answers";
import { AnswerError, failureOf, saidIn } from "../protocol/failures";
import { readMeta, writeMeta, type Database } from "../storage/database";
import type { LocalStore, Pairing } from "../storage/local";
import { canSign, keepPairing, readPairing, serverName, signingIdentity } from "../storage/pairing";
import type { Invite } from "./invite";

const UPDATE_FIRST = "Update AccordAgents on your computer, then pair this phone again.";

interface PairDeps {
  database: Database;
  local: LocalStore;
  /** What her server lists this phone as. */
  phoneName: string;
}

/** The code names a server that is not the one at its address. */
class OtherServerError extends AnswerError {}

/**
 * Enrolls this phone with the server of a code. What it is paired with now
 * stays as it is until the new server has said yes. `current`: the pairing
 * she was asked about; one made meanwhile in another tab is not hers to lose.
 */
export const pairWith = async ({ database, local, phoneName }: PairDeps, invite: Invite, current: Pairing | undefined): Promise<void> => {
  const health = await createHubDeviceClient({ hubUrl: invite.hubUrl, identity: signingIdentity(database) }).health();
  if (!(health.protocol >= HUB_PHONE_PROTOCOL_VERSION)) throw new AnswerError(UPDATE_FIRST);
  if (health.hubId !== invite.hubId) throw new OtherServerError("This code is for another server. Make a new one on your computer.");

  const again = current !== undefined && serverName(current) === serverName(invite);
  const tokenHash = await sha256Hex(invite.token);
  const identity = await sealHubDeviceIdentity(await keyFor(database, tokenHash, again ? current.deviceId : undefined));
  // Before the request: if its answer is lost, the same code with the same key is let in again.
  await writeMeta(database, "hub-identity-pending", { tokenHash, identity });
  const enrolled = readEnrolled(await enrollHubPhone({ ...invite, identity, name: phoneName }));
  if (enrolled?.hubId !== invite.hubId || enrolled.deviceId !== identity.deviceId) throw new AnswerError("The server answered something this app cannot read.");
  if (readPairing(local)?.pairedAt !== current?.pairedAt) throw new AnswerError("This phone was paired in another tab meanwhile.");
  const pairing = { hubUrl: invite.hubUrl, hubId: invite.hubId, deviceId: identity.deviceId, scope: enrolled.scope, pairedAt: new Date().toISOString(), protocol: enrolled.protocol };
  await keepPairing({ database, local }, { identity, pairing, anew: current !== undefined && !again });
};

/** `pairedAs`: this phone on that very server. It stays the same phone there, unless the server took it off its list. */
const keyFor = async (database: Database, tokenHash: string, pairedAs: string | undefined): Promise<HubDeviceIdentity> => {
  const [offered, held, revoked] = await Promise.all([readMeta(database, "hub-identity-pending"), readMeta(database, "hub-identity"), readMeta(database, "hub-identity-revoked")]);
  if (offered?.tokenHash === tokenHash && canSign(offered.identity)) return offered.identity;
  if (canSign(held) && held.deviceId === pairedAs && held.deviceId !== revoked?.deviceId) return held;
  return createHubDeviceIdentity();
};

/** Why it did not pair, and what to do about it. */
export const pairingProblem = (error: unknown): string => {
  if (error instanceof AnswerError) return error.message;
  if (error instanceof HubUnreachableError) return "Could not reach your server. Check the phone's connection and try again.";
  if (error instanceof HubAnswerError) {
    if (error.status === 410) return "This pairing code was already used or has expired. Make a new one on your computer (Settings → Device Pairing).";
    if (error.status === 404 || error.status === 405) return UPDATE_FIRST;
    // It says what was wrong: a clock that is off, too many tries.
    if (error.status === 400 || error.status === 429) return saidIn(error.body) || failureOf(error).reason;
  }
  return `Pairing did not work. ${failureOf(error).reason}`;
};

/** Only a new code helps: this one is spent, or was never for that server. */
export const isCodeOver = (error: unknown): boolean => error instanceof OtherServerError || (error instanceof HubAnswerError && error.status === 410);

export const phoneNameFrom = (userAgent: string): string =>
  /iPhone/.test(userAgent) ? "iPhone" : /iPad/.test(userAgent) ? "iPad" : /Android/.test(userAgent) ? "Android phone" : "Phone";
