/**
 * The User's agent setup (rules, MCP servers, skills) as a machine's settings
 * name it (agreement «единый механизм обслуживания машин через сервер», 2.3:
 * "настройки агентов — в запечатанном документе; крупное — запечатанным
 * blob'ом"). It is the same bundle the computer copied over SSH
 * (src/main/services/remoteAgentSetup), cut into units: each skill, each rule
 * and each file a CLI reads goes as its own archive, and the rest as one more.
 * A unit is sealed with its own key and put on the User's server in pieces;
 * the keys travel only inside the document, which is sealed for the machine,
 * so the server keeps bytes it cannot read. A unit that did not change is not
 * put up again, and a machine that has it already does not fetch it again.
 */

import { isDeviceEventBlobReference, type DeviceEventBlobReference } from "./deviceEventBlobs";

export const MACHINE_AGENT_SETUP_VERSION = 1;

/** A unit's archive is sealed in pieces of at most this many bytes, so
 *  neither side holds more than one piece in memory. */
export const AGENT_SETUP_PIECE_BYTES = 16 * 1024 * 1024;

export interface MachineAgentSetupUnit {
  /** SHA-256 (hex) of what the unit holds: its paths, their kinds, the
   *  executable bit and every byte. Two units with the same hash are the same. */
  hash: string;
  /** Where in the bundle the unit is: a skill folder, a rule, a file. */
  roots: string[];
  /** AES-256-GCM key, base64url, made for this unit alone. */
  key: string;
  /** Length of the unit's archive (a tar). */
  bytes: number;
  /** The archive's sealed pieces on the User's server, in order. */
  pieces: DeviceEventBlobReference[];
}

export interface MachineAgentSetupPack {
  version: typeof MACHINE_AGENT_SETUP_VERSION;
  /** The bundle's fingerprint, as its manifest says (the same the SSH path
   *  activates under). */
  fingerprint: string;
  /** What the computer built it from (stat-only), to tell whether it changed. */
  sourceFingerprint: string;
  units: MachineAgentSetupUnit[];
}

const HEX64 = /^[0-9a-f]{64}$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;

export function isMachineAgentSetupPack(value: unknown): value is MachineAgentSetupPack {
  if (!value || typeof value !== "object") return false;
  const pack = value as Partial<MachineAgentSetupPack>;
  return pack.version === MACHINE_AGENT_SETUP_VERSION && typeof pack.fingerprint === "string" && HEX64.test(pack.fingerprint) &&
    typeof pack.sourceFingerprint === "string" && Array.isArray(pack.units) && pack.units.every(isMachineAgentSetupUnit);
}

export function isMachineAgentSetupUnit(value: unknown): value is MachineAgentSetupUnit {
  if (!value || typeof value !== "object") return false;
  const unit = value as Partial<MachineAgentSetupUnit>;
  return typeof unit.hash === "string" && HEX64.test(unit.hash) && typeof unit.key === "string" && KEY.test(unit.key) &&
    Array.isArray(unit.roots) && unit.roots.every(isBundlePath) &&
    typeof unit.bytes === "number" && Number.isSafeInteger(unit.bytes) && unit.bytes >= 0 &&
    Array.isArray(unit.pieces) && unit.pieces.length === Math.ceil(unit.bytes / AGENT_SETUP_PIECE_BYTES) &&
    unit.pieces.every(isDeviceEventBlobReference);
}

/** A relative path inside the bundle: no way out of it. */
export function isBundlePath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.startsWith("/") &&
    !value.includes("\0") && value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** The bodies the pack names, for the server to keep while it is named. */
export function agentSetupBodies(pack: MachineAgentSetupPack | undefined): string[] {
  return [...new Set((pack?.units ?? []).flatMap((unit) => unit.pieces.map((piece) => piece.blobHash)))];
}

/** What a piece is bound to: its unit, its place and how many there are, so
 *  no piece can be swapped, moved or dropped unnoticed. */
export function agentSetupPieceAad(unitHash: string, index: number, count: number): string {
  return `accordagents-agent-setup-v${MACHINE_AGENT_SETUP_VERSION}\0${unitHash}\0${index}\0${count}`;
}
