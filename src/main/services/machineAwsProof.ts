import { createHash, createHmac } from "node:crypto";
import { MACHINE_AWS_PROOF_HEADERS, isMachineAwsProof, type MachineAwsProof } from "../../shared/machineJoin";

/*
 * An AWS instance proves which instance it is (agreement «единый механизм
 * обслуживания машин через сервер», 2.2): it signs an STS GetCallerIdentity
 * request with its instance identity role (every instance has one, with no
 * instance profile), naming in signed headers the challenge its owner's
 * computer issued, the server's id and its own key. The computer sends that
 * request to STS itself, to its own address with its own body, and takes the
 * machine only when STS answers with the role of the very instance it
 * launched, in its account.
 */

const STS_BODY = "Action=GetCallerIdentity&Version=2011-06-15";
const STS_CONTENT_TYPE = "application/x-www-form-urlencoded; charset=utf-8";
/** STS refuses a signature older than this; the computer does not send one. */
const SIGNATURE_LIFETIME_MS = 15 * 60_000;

export interface AwsSigningCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
}

/** The hash a proof names a machine's key by. */
export function machineAwsKeyHash(publicKeyDerBase64: string): string {
  return createHash("sha256").update(publicKeyDerBase64, "utf8").digest("hex");
}

function stsHost(region: string): string {
  return `sts.${region}.amazonaws.com`;
}

/** The machine's side: the signed request, headers only. */
export function signMachineAwsProof(input: {
  credentials: AwsSigningCredentials;
  region: string;
  challenge: string;
  hubId: string;
  machinePublicKeyDerBase64: string;
  now?: number;
}): MachineAwsProof {
  const at = new Date(input.now ?? Date.now());
  const amzDate = at.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    "content-type": STS_CONTENT_TYPE,
    host: stsHost(input.region),
    "x-amz-date": amzDate,
    "x-amz-security-token": input.credentials.sessionToken,
    "x-accordagents-challenge": input.challenge,
    "x-accordagents-server": input.hubId,
    "x-accordagents-machine-key": machineAwsKeyHash(input.machinePublicKeyDerBase64)
  };
  const signedHeaders = Object.keys(headers).sort().join(";");
  const signature = stsRequestSignature(headers, input.credentials.secretAccessKey, input.region);
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${day}/${input.region}/sts/aws4_request, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { region: input.region, headers };
}

/** SigV4 over a GetCallerIdentity request with these headers (each one
 *  signed, the host among them), as STS computes it. */
export function stsRequestSignature(headers: Record<string, string>, secretAccessKey: string, region: string): string {
  const amzDate = headers["x-amz-date"]!;
  const day = amzDate.slice(0, 8);
  const names = Object.keys(headers).filter((name) => name !== "authorization").sort();
  const canonical = ["POST", "/", "", names.map((name) => `${name}:${headers[name]!.trim()}\n`).join(""), names.join(";"), sha256(STS_BODY)].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amzDate, `${day}/${region}/sts/aws4_request`, sha256(canonical)].join("\n");
  let key: Buffer = Buffer.from(`AWS4${secretAccessKey}`, "utf8");
  for (const part of [day, region, "sts", "aws4_request"]) key = hmac(key, part);
  return hmac(key, toSign).toString("hex");
}

export type MachineAwsProofCheck =
  | { ok: true }
  /** expired: a fresh challenge gets a fresh proof; refused: this claim is
   *  not the instance; unreachable: STS did not answer, asked again later. */
  | { ok: false; outcome: "expired" | "refused" | "unreachable"; reason: string };

/** The owner's side: what the proof must say, then STS's own answer. */
export async function checkMachineAwsProof(
  proof: MachineAwsProof,
  expected: { region: string; accountId: string; instanceId: string; challenge: string; hubId: string; machinePublicKeyDerBase64: string },
  options: { fetchImpl?: typeof fetch; now?: number } = {}
): Promise<MachineAwsProofCheck> {
  const refused = (reason: string): MachineAwsProofCheck => ({ ok: false, outcome: "refused", reason });
  if (!isMachineAwsProof(proof)) return refused("malformed");
  const headers = proof.headers;
  if (proof.region !== expected.region || headers.host !== stsHost(expected.region) || headers["content-type"] !== STS_CONTENT_TYPE) {
    return refused("other-region");
  }
  if (headers["x-accordagents-server"] !== expected.hubId || headers["x-accordagents-machine-key"] !== machineAwsKeyHash(expected.machinePublicKeyDerBase64)) {
    return refused("other-machine");
  }
  if (headers["x-accordagents-challenge"] !== expected.challenge) return { ok: false, outcome: "expired", reason: "old-challenge" };
  const authorization = /^AWS4-HMAC-SHA256 Credential=[A-Z0-9]{16,128}\/(\d{8})\/([a-z0-9-]+)\/sts\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=[0-9a-f]{64}$/
    .exec(headers.authorization!);
  if (!authorization || authorization[2] !== expected.region || authorization[1] !== headers["x-amz-date"]!.slice(0, 8)) return refused("bad-authorization");
  const signed = new Set(authorization[3]!.split(";"));
  if (MACHINE_AWS_PROOF_HEADERS.some((name) => name !== "authorization" && !signed.has(name))) return refused("unsigned-header");
  const signedAt = Date.parse(headers["x-amz-date"]!.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z"));
  if (!Number.isFinite(signedAt)) return refused("bad-date");
  if ((options.now ?? Date.now()) - signedAt > SIGNATURE_LIFETIME_MS) return { ok: false, outcome: "expired", reason: "old-signature" };

  const { host: _host, ...sent } = headers;
  let response: Response;
  try {
    response = await (options.fetchImpl ?? fetch)(`https://${stsHost(expected.region)}/`, {
      method: "POST", headers: { ...sent, accept: "application/json" }, body: STS_BODY, signal: AbortSignal.timeout(20_000)
    });
  } catch (error) {
    return { ok: false, outcome: "unreachable", reason: error instanceof Error ? error.message : String(error) };
  }
  const body = await response.json().catch(() => undefined) as {
    GetCallerIdentityResponse?: { GetCallerIdentityResult?: { Arn?: unknown; Account?: unknown } };
    Error?: { Code?: unknown; Message?: unknown };
  } | undefined;
  if (response.status >= 500 || response.status === 429) return { ok: false, outcome: "unreachable", reason: `sts-${response.status}` };
  if (!response.ok) {
    const code = typeof body?.Error?.Code === "string" ? body.Error.Code : `sts-${response.status}`;
    const message = typeof body?.Error?.Message === "string" ? body.Error.Message : "";
    // A signature or an instance's role credentials that aged out: the
    // machine signs again with fresh ones.
    if (code === "ExpiredToken" || /expired/i.test(message)) return { ok: false, outcome: "expired", reason: code };
    return refused(code);
  }
  const result = body?.GetCallerIdentityResponse?.GetCallerIdentityResult;
  // The full ARN: a role of another name with the instance id as its session
  // name is not the instance's identity role (no role may be named so).
  if (result?.Account !== expected.accountId || result.Arn !== `arn:aws:sts::${expected.accountId}:assumed-role/aws:ec2-instance/${expected.instanceId}`) {
    return refused("other-instance");
  }
  return { ok: true };
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function hmac(key: Buffer, text: string): Buffer {
  return createHmac("sha256", key).update(text, "utf8").digest();
}
