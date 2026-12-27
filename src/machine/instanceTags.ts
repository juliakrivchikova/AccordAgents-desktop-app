const IMDS = "http://169.254.169.254/latest";

/**
 * This AWS instance's tags whose names start with `prefix`, as its metadata
 * service gives them (IMDSv2). None when the instance does not let its tags
 * be read from inside, or when it is not on AWS at all.
 */
export async function awsInstanceTags(prefix: string, fetchImpl: typeof fetch = fetch): Promise<Record<string, string>> {
  const ask = async (url: string, init: RequestInit = {}): Promise<Response | undefined> => {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
    return response?.ok ? response : undefined;
  };
  const token = await (await ask(`${IMDS}/api/token`, { method: "PUT", headers: { "x-aws-ec2-metadata-token-ttl-seconds": "60" } }))?.text();
  if (!token) return {};
  const headers = { "x-aws-ec2-metadata-token": token };
  const names = await (await ask(`${IMDS}/meta-data/tags/instance`, { headers }))?.text();
  const tags: Record<string, string> = {};
  for (const name of (names ?? "").split("\n").map((line) => line.trim()).filter((line) => line.startsWith(prefix))) {
    const response = await ask(`${IMDS}/meta-data/tags/instance/${encodeURIComponent(name)}`, { headers });
    if (!response) throw new Error(`The instance's tag ${name} could not be read from its metadata service.`);
    tags[name] = await response.text();
  }
  return tags;
}
