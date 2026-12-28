/**
 * Setting up the User's own hub: the command she runs once in Terminal with
 * her AWS administrator account (it creates the server), the line it prints,
 * and what the desktop does with that line (it installs the hub over SSH).
 */

/** What the setup command prints for the app; the rest is base64 JSON. */
export const HUB_SETUP_BLOB_PREFIX = "accord-hub-v1:";

/** The server the command created (or found): where it is and how to reach
 *  it. No secret: the key the desktop logs in with never leaves the desktop. */
export interface HubServerBlob {
  version: 1;
  region: string;
  instanceName: string;
  ip: string;
  user: string;
  /** Names the command this desktop issued, so a line from anywhere else
   *  (a message, a document) is not taken for it. */
  nonce?: string;
  /** The server's SSH host keys as AWS reports them ("<algorithm> <key>"):
   *  the desktop trusts exactly these instead of the first key it sees. */
  hostKeys?: string[];
  /** The only addresses the server lets in (IPv4 ranges, "a.b.c.d/n"), as
   *  the command set them in AWS's firewall; none: any address. */
  allowedAddresses?: string[];
}

/** The server as the desktop remembers it after setup. */
export interface HubServerRecord extends Omit<HubServerBlob, "nonce" | "hostKeys"> {
  installedAt?: string;
  /** The hub program version last installed there. */
  installedVersion?: string;
}

/** The hub this desktop syncs with, as settings keep it. */
export interface HubLinkConfig {
  url: string;
  hubId?: string;
  /** The server's own key, learned over SSH when this computer set it up or
   *  updated it: every link checks the server proves it holds it. */
  hubKey?: string;
  server?: HubServerRecord;
}

/** Setup's steps, in order. */
export const HUB_SETUP_STEPS = ["connecting", "preparing", "uploading", "owner", "starting", "certificate", "checking"] as const;
export type HubSetupStep = typeof HUB_SETUP_STEPS[number];
export type HubSetupPhase = HubSetupStep | "ready" | "error";

/** What Settings shows about the hub. */
export interface HubSetupState {
  /** Nothing set up yet, an installation running, set up, or the last one failed. */
  status: "none" | "installing" | "ready" | "failed";
  phase?: HubSetupPhase;
  message?: string;
  /** The address the desktop syncs with, once set up. */
  url?: string;
  server?: HubServerRecord;
  /** The hub program version this app would install. */
  bundledVersion: string;
  /** Why setup stopped when it needs the User: the server belongs to another
   *  computer and starting it over is hers to decide. */
  reason?: "another-owner";
  /** Whether this desktop's writes reach the server right now. */
  reachable?: boolean;
  /** This network's address, while the server does not let this desktop in
   *  because it is not among the allowed ones. */
  refusedAddress?: string;
  /** Plain lines about this desktop's link to the server: what it wrote and
   *  has not got there yet, and why the last attempt failed. */
  notices?: string[];
  /** The region to offer for a new server: the one AWS is used in already. */
  defaultRegion?: string;
  updatedAt?: string;
}

export interface HubSetupCommandRequest {
  region: string;
  /** The addresses the server is to let in, as typed; empty: any address. */
  allowedAddresses?: string;
}

export interface HubSetupCommandResult {
  command: string;
  region: string;
}

export interface HubInstallRequest {
  /** The line the setup command printed; without it, the server this desktop
   *  already uses is updated. */
  blob?: string;
  /** The User agreed to start over a server another computer set up. */
  startOver?: boolean;
}

/** AWS's firewall takes this many ranges per port at most. */
export const HUB_MAX_ALLOWED_ADDRESSES = 30;
const ALLOWED_RANGE = /^((?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d))\/(3[0-2]|[12]?\d)$/;

/** Addresses as typed (commas, spaces or lines between them): each an IPv4
 *  address or range, written as AWS's firewall takes it ("a.b.c.d/n"). */
export function parseAllowedAddresses(text: string): string[] {
  const ranges: string[] = [];
  for (const part of text.split(/[\s,;]+/).filter(Boolean)) {
    const range = part.includes("/") ? part : `${part}/32`;
    if (!ALLOWED_RANGE.test(range)) throw new Error(`"${part.slice(0, 64)}" is not an IPv4 address or range such as 203.0.113.7 or 203.0.113.0/24.`);
    if (!ranges.includes(range)) ranges.push(range);
  }
  if (ranges.length > HUB_MAX_ALLOWED_ADDRESSES) throw new Error(`At most ${HUB_MAX_ALLOWED_ADDRESSES} addresses or ranges.`);
  return ranges;
}

export function isAllowedAddressList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= HUB_MAX_ALLOWED_ADDRESSES &&
    value.every((range) => typeof range === "string" && ALLOWED_RANGE.test(range));
}

/** Whether an address is in the list (IPv4 ranges). An IPv6
 *  address never is, but for an IPv4 one written the IPv6 way. */
export function addressAllowed(allowed: readonly string[], remote: string | undefined): boolean {
  const address = ipv4Number((remote ?? "").replace(/^::ffff:/i, ""));
  if (address === undefined) return false;
  return allowed.some((range) => {
    const [base, bits] = range.split("/");
    const start = ipv4Number(base);
    const size = Number(bits);
    if (start === undefined) return false;
    const mask = size === 0 ? 0 : (~0 << (32 - size)) >>> 0;
    return ((address & mask) >>> 0) === ((start & mask) >>> 0);
  });
}

function ipv4Number(text: string): number | undefined {
  const parts = text.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return undefined;
  return parts.reduce((total, part) => total * 256 + Number(part), 0);
}

const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
const USER = /^[a-z_][a-z0-9_-]{0,31}$/;

export function isHubRegion(value: unknown): value is string {
  return typeof value === "string" && REGION.test(value);
}

const HOST_KEY = /^(?:ssh-ed25519|ecdsa-sha2-nistp(?:256|384|521)|ssh-rsa) [A-Za-z0-9+/=]{40,1024}$/;
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;

/** A setup command's label, as the command and the line it prints carry it. */
export function isHubNonce(value: unknown): value is string {
  return typeof value === "string" && NONCE.test(value);
}

/** Where a server is and who logs in there: the fields every SSH command
 *  and script on it is built from, whether they came from a pasted line or
 *  from settings. */
export function isHubServerAddress(value: { version?: unknown; region?: unknown; instanceName?: unknown; ip?: unknown; user?: unknown }): boolean {
  return value.version === 1 && isHubRegion(value.region) && typeof value.instanceName === "string" && NAME.test(value.instanceName) &&
    typeof value.ip === "string" && IPV4.test(value.ip) && typeof value.user === "string" && USER.test(value.user);
}

/** Base64 (either alphabet) to text, the same in Node and the browser. */
function decodeBase64Text(value: string): string {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

/** Reads the setup command's line (with anything around it pasted too). */
export function parseHubServerBlob(text: string): HubServerBlob {
  const match = new RegExp(`${HUB_SETUP_BLOB_PREFIX}([A-Za-z0-9+/=_-]+)`).exec(text);
  if (!match) throw new Error(`Paste the line the command printed; it starts with ${HUB_SETUP_BLOB_PREFIX}`);
  let value: Partial<HubServerBlob>;
  try {
    value = JSON.parse(decodeBase64Text(match[1])) as Partial<HubServerBlob>;
  } catch {
    throw new Error("The pasted line is incomplete; copy the whole line the command printed.");
  }
  if (!isHubServerAddress(value) ||
      (value.nonce !== undefined && !isHubNonce(value.nonce)) ||
      (value.hostKeys !== undefined && (!Array.isArray(value.hostKeys) || value.hostKeys.length > 8 || !value.hostKeys.every((key) => typeof key === "string" && HOST_KEY.test(key)))) ||
      (value.allowedAddresses !== undefined && !isAllowedAddressList(value.allowedAddresses))) {
    throw new Error("The pasted line does not describe a server; run the command again and paste its last line.");
  }
  return {
    version: 1, region: value.region as string, instanceName: value.instanceName as string, ip: value.ip as string, user: value.user as string,
    ...(value.nonce ? { nonce: value.nonce } : {}),
    ...(value.hostKeys?.length ? { hostKeys: value.hostKeys } : {}),
    ...(value.allowedAddresses?.length ? { allowedAddresses: value.allowedAddresses } : {})
  };
}
