import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { hubMachineClaimSigningText, isMachineJoinSecret, type HubMachineClaim } from "../../shared/machineJoin";
import { sha256Hex } from "./hubAuth";

/** Keys from a Server link's secret S (shared/machineJoin.ts). */
export interface MachineJoinKeys {
  /** What the machine shows the server. */
  token: string;
  tokenHash: string;
  /** AES-256-GCM key (base64url) the join package is sealed with. */
  sealKey: string;
  /** HMAC key the machine confirms its own key with; never sent. */
  confirmKey: Buffer;
}

const SALT = Buffer.from("accordagents.machine-join.v1", "utf8");

function derive(secret: string, label: string): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "base64url"), SALT, Buffer.from(label, "utf8"), 32));
}

export function newMachineJoinSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function machineJoinKeys(secret: string): MachineJoinKeys {
  if (!isMachineJoinSecret(secret)) throw new Error("Invalid Server link.");
  const token = derive(secret, "token").toString("base64url");
  return { token, tokenHash: sha256Hex(token), sealKey: derive(secret, "seal").toString("base64url"), confirmKey: derive(secret, "confirm") };
}

export function machineClaimConfirmation(confirmKey: Buffer, claim: HubMachineClaim): string {
  return createHmac("sha256", confirmKey).update(hubMachineClaimSigningText(claim), "utf8").digest("base64url");
}

export function machineClaimConfirmed(confirmKey: Buffer, claim: HubMachineClaim, confirmation: unknown): boolean {
  if (typeof confirmation !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(confirmation)) return false;
  const expected = Buffer.from(machineClaimConfirmation(confirmKey, claim), "base64url");
  const given = Buffer.from(confirmation, "base64url");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
