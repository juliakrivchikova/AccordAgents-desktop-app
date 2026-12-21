import { readFile, unlink } from "node:fs/promises";
import path from "node:path";

// The SSH key an earlier version of this app made for an instance it set up
// over SSH. Nothing makes one any more: it stays only until the instance's
// one-time move to the User's server (agreement «единый механизм…», 2.9)
// and its cleanup delete it.

const MANIFEST_FILE = "device-key.json";

interface AwsWorkerKeyManifest {
  keyName: string;
  createdAt: string;
}

export function awsWorkerKeyDir(userDataPath: string): string {
  return path.join(userDataPath, "cloud-runs-keys");
}

export function awsWorkerPrivateKeyPath(keyDir: string, keyName: string): string {
  return path.join(keyDir, `${assertKeyName(keyName)}.pem`);
}

export async function deleteAwsWorkerKeyMaterial(keyDir: string, keyName: string): Promise<void> {
  const privateKeyPath = awsWorkerPrivateKeyPath(keyDir, keyName);
  await unlinkIfExists(privateKeyPath);
  await unlinkIfExists(`${privateKeyPath}.pub`);
  const manifest = await readManifest(keyDir);
  if (manifest?.keyName === keyName) {
    await unlinkIfExists(path.join(keyDir, MANIFEST_FILE));
  }
}

async function readManifest(keyDir: string): Promise<AwsWorkerKeyManifest | undefined> {
  try {
    const parsed = JSON.parse(await readFile(path.join(keyDir, MANIFEST_FILE), "utf8")) as Partial<AwsWorkerKeyManifest>;
    if (typeof parsed.keyName === "string" && typeof parsed.createdAt === "string") {
      return { keyName: parsed.keyName, createdAt: parsed.createdAt };
    }
  } catch {
    // Missing or invalid: nothing of it is named.
  }
  return undefined;
}

async function unlinkIfExists(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

function assertKeyName(value: string): string {
  const trimmed = value.trim();
  if (!/^accordagents-worker(?:-[A-Za-z0-9._-]+)?$/.test(trimmed)) {
    throw new Error(`Invalid AWS worker key name: ${value}`);
  }
  return trimmed;
}
