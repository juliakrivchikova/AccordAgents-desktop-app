import { signMachineAwsProof } from "../main/services/machineAwsProof";
import type { MachineAwsProof } from "../shared/machineJoin";

const IMDS = "http://169.254.169.254/latest";

/**
 * An AWS instance's proof of which instance it is (src/main/services/
 * machineAwsProof.ts), signed with the credentials of its identity role,
 * read from the instance metadata service with a session token (IMDSv2,
 * which the owner's computer requires when it launches the instance).
 */
export async function awsInstanceIdentityProof(challenge: string, hubId: string, machinePublicKeyDerBase64: string,
  fetchImpl: typeof fetch = fetch): Promise<MachineAwsProof> {
  const token = await (await imds(fetchImpl, `${IMDS}/api/token`, {
    method: "PUT", headers: { "x-aws-ec2-metadata-token-ttl-seconds": "300" }
  })).text();
  const read = async (pathName: string): Promise<string> => (await imds(fetchImpl, `${IMDS}/meta-data/${pathName}`, {
    headers: { "x-aws-ec2-metadata-token": token }
  })).text();
  const region = (await read("placement/region")).trim();
  const credentials = JSON.parse(await read("identity-credentials/ec2/security-credentials/ec2-instance")) as {
    AccessKeyId?: unknown; SecretAccessKey?: unknown; Token?: unknown;
  };
  if (typeof credentials.AccessKeyId !== "string" || typeof credentials.SecretAccessKey !== "string" || typeof credentials.Token !== "string") {
    throw new Error("This instance's identity credentials could not be read from its metadata service.");
  }
  return signMachineAwsProof({
    credentials: { accessKeyId: credentials.AccessKeyId, secretAccessKey: credentials.SecretAccessKey, sessionToken: credentials.Token },
    region, challenge, hubId, machinePublicKeyDerBase64
  });
}

async function imds(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  let last: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(5_000) });
      if (response.ok) return response;
      last = new Error(`The instance metadata service answered ${response.status} for ${url}.`);
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000 * (attempt + 1)));
  }
  throw last instanceof Error ? last : new Error(String(last));
}
