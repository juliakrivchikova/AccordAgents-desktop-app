import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { isMachineAwsJoinParams, type MachineAwsJoinParams } from "../../shared/machineJoin";

/**
 * Another computer's environment on an AWS instance that already is a
 * machine (the User, 2026-12-18: a home and a work laptop, each with its own
 * server, share one instance, docs/parity-requirements.md). That computer
 * cannot reach the instance (no key pair, no inbound port), so it puts the
 * environment's start-up line in the instance's tags, which the instance
 * reads from its metadata service and sets up as it sets up its first one
 * (src/machine/loader.ts, `--from-tags`). Nothing in it is secret, as in
 * start-up data: the instance still proves itself to that computer with its
 * identity (machineAwsProof.ts), and only whoever holds the AWS account can
 * write the tags.
 *
 * One environment's tags are `accordagents-env-<key>-<n>`: the line gzipped,
 * in base64url, in pieces of at most 256 characters (a tag's limit). <key>
 * names the computer the environment belongs to, so it always lands in that
 * computer's own folders on the instance.
 */
export const MACHINE_ENV_TAG_PREFIX = "accordagents-env-";

const TAG_VALUE_MAX = 256;

/** At most this many tags per environment: an instance takes 50 in all. */
export const MACHINE_ENV_TAGS_MAX = 16;

/** The most a line unpacks to; anything longer is not one. */
const LINE_MAX_BYTES = 64 * 1024;

const TAG_KEY = new RegExp(`^${MACHINE_ENV_TAG_PREFIX}([0-9a-f]{24})-(\\d{1,2})$`);

export interface MachineEnvRequest {
  params: MachineAwsJoinParams;
  /** The machine's name as its owner gave it. */
  name: string;
}

export interface MachineEnvTag {
  Key: string;
  Value: string;
}

/** The environment of the computer with this device id, on any instance. */
export function machineEnvKey(ownerDeviceId: string): string {
  return createHash("sha256").update(ownerDeviceId, "utf8").digest("hex").slice(0, 24);
}

/** Every tag name an environment can use: taken off before it is written
 *  again, and once its computer accepted or refused the instance. */
export function machineEnvTagKeys(key: string): string[] {
  return Array.from({ length: MACHINE_ENV_TAGS_MAX }, (_, index) => `${MACHINE_ENV_TAG_PREFIX}${key}-${index}`);
}

/** An environment's line as the instance keeps it until the environment is
 *  set up: its tags may be taken off before that (a reboot in between). */
export function machineEnvLine(request: MachineEnvRequest): string {
  return JSON.stringify({ version: 1, params: request.params, name: request.name });
}

/** A kept line, when it is one for the environment `key`. */
export function readMachineEnvLine(text: string, key: string): MachineEnvRequest | undefined {
  const request = requestFrom(() => text);
  return request && machineEnvKey(request.params.package.ownerDeviceId) === key ? request : undefined;
}

export function machineEnvTags(request: MachineEnvRequest): MachineEnvTag[] {
  const key = machineEnvKey(request.params.package.ownerDeviceId);
  const text = gzipSync(Buffer.from(machineEnvLine(request), "utf8"), { level: 9 }).toString("base64url");
  const pieces: string[] = [];
  for (let at = 0; at < text.length; at += TAG_VALUE_MAX) pieces.push(text.slice(at, at + TAG_VALUE_MAX));
  if (pieces.length > MACHINE_ENV_TAGS_MAX) throw new Error("This computer's start-up line does not fit in the instance's tags.");
  return pieces.map((value, index) => ({ Key: `${MACHINE_ENV_TAG_PREFIX}${key}-${index}`, Value: value }));
}

/**
 * The environments an instance's tags ask for, by key. One whose pieces do
 * not make a whole line (written or taken off a moment ago, as the metadata
 * service catches up) is left out until they do; one that names another
 * computer than its key is never taken.
 */
export function readMachineEnvTags(tags: Readonly<Record<string, string>>): Map<string, MachineEnvRequest> {
  const pieces = new Map<string, Map<number, string>>();
  for (const [name, value] of Object.entries(tags)) {
    const match = TAG_KEY.exec(name);
    if (!match) continue;
    const of = pieces.get(match[1]!) ?? new Map<number, string>();
    of.set(Number(match[2]), value);
    pieces.set(match[1]!, of);
  }
  const requests = new Map<string, MachineEnvRequest>();
  for (const [key, of] of pieces) {
    const ordered = Array.from({ length: of.size }, (_, index) => of.get(index));
    if (ordered.includes(undefined)) continue;
    const text = ordered.join("");
    const request = requestFrom(() => gunzipSync(Buffer.from(text, "base64url"), { maxOutputLength: LINE_MAX_BYTES }).toString("utf8"));
    if (request && machineEnvKey(request.params.package.ownerDeviceId) === key) requests.set(key, request);
  }
  return requests;
}

function requestFrom(line: () => string): MachineEnvRequest | undefined {
  try {
    const parsed = JSON.parse(line()) as { version?: unknown; params?: unknown; name?: unknown };
    if (parsed.version !== 1 || !isMachineAwsJoinParams(parsed.params) || typeof parsed.name !== "string") return undefined;
    return { params: parsed.params, name: parsed.name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 100) || "AWS machine" };
  } catch {
    return undefined;
  }
}
