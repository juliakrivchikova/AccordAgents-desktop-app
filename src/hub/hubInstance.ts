/** How long the cloud's metadata service has to answer at start. */
const METADATA_TIMEOUT_MS = 1_500;
const METADATA = "http://169.254.169.254/latest";

/**
 * The cloud instance this server runs on (EC2 and Lightsail answer the
 * instance metadata service), or undefined anywhere else. A server restored
 * from a snapshot always comes up on a new instance: that is how it learns it
 * was restored (agreement on disk encryption, 11).
 */
export async function readCloudInstanceId(fetchImpl: typeof fetch = fetch, tries = 1): Promise<string | undefined> {
  for (let attempt = 1; ; attempt += 1) {
    const id = await readOnce(fetchImpl);
    if (id || attempt >= tries) return id;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

async function readOnce(fetchImpl: typeof fetch): Promise<string | undefined> {
  try {
    const token = await fetchImpl(`${METADATA}/api/token`, {
      method: "PUT", headers: { "x-aws-ec2-metadata-token-ttl-seconds": "60" }, signal: AbortSignal.timeout(METADATA_TIMEOUT_MS)
    });
    if (!token.ok) return undefined;
    const answer = await fetchImpl(`${METADATA}/meta-data/instance-id`, {
      headers: { "x-aws-ec2-metadata-token": await token.text() }, signal: AbortSignal.timeout(METADATA_TIMEOUT_MS)
    });
    const id = answer.ok ? (await answer.text()).trim() : "";
    return /^i-[0-9a-f]{8,32}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}
