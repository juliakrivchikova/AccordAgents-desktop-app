import assert from "node:assert/strict";
import { constants } from "node:fs";
import { access, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { awsWorkerPrivateKeyPath, deleteAwsWorkerKeyMaterial } from "./awsWorkerKeyMaterial";

async function tempKeyDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "accordagents-key-test-"));
}

test("awsWorkerPrivateKeyPath supports the legacy unsuffixed key name", async () => {
  const keyDir = await tempKeyDir();
  assert.equal(
    awsWorkerPrivateKeyPath(keyDir, "accordagents-worker"),
    path.join(keyDir, "accordagents-worker.pem")
  );
});

test("deleteAwsWorkerKeyMaterial removes key files and current manifest", async () => {
  const keyDir = await tempKeyDir();
  // A key an earlier version made: its two halves and its manifest.
  const privateKeyPath = awsWorkerPrivateKeyPath(keyDir, "accordagents-worker-device-a");
  await writeFile(privateKeyPath, "private", { mode: 0o600 });
  await writeFile(`${privateKeyPath}.pub`, "ssh-ed25519 AAAA accordagents-worker-device-a");
  await writeFile(path.join(keyDir, "device-key.json"), JSON.stringify({ keyName: "accordagents-worker-device-a", createdAt: new Date().toISOString() }));
  await deleteAwsWorkerKeyMaterial(keyDir, "accordagents-worker-device-a");
  await assert.rejects(() => access(privateKeyPath, constants.F_OK), /ENOENT/);
  await assert.rejects(() => access(`${privateKeyPath}.pub`, constants.F_OK), /ENOENT/);
  await assert.rejects(() => access(path.join(keyDir, "device-key.json"), constants.F_OK), /ENOENT/);
});
