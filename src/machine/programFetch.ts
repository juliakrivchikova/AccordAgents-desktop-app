import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeviceEventBlobReference } from "../shared/deviceEventBlobs";
import { MACHINE_PROGRAM_ARCHIVES_DIR, MACHINE_PROGRAM_DIR, type MachineProgramInstallState } from "../shared/machineProgram";
import { createHeadlessPlatform, setHostPlatform } from "../main/platform";
import { DeviceIdentityService } from "../main/services/deviceIdentity";
import { HubClient } from "../main/services/hubClient";
import { StorageService } from "../main/services/storage";

/**
 * `--fetch-release`, run by the watchdog (machineWatchdog.ts, step 3 of the
 * repair ladder) when the archive of the release confirmed last is gone from
 * the machine: it is downloaded from the machine's server with the machine's
 * own key, checked, and kept where the watchdog unpacks it. The server keeps
 * it while the machine's document names it. Never a new identity: a machine
 * without its own key has nothing to ask with.
 */
export async function fetchConfirmedRelease(options: { userDataDir: string; enrollmentPath: string; installRoot: string }): Promise<void> {
  const state = JSON.parse(await readFile(path.join(options.installRoot, "install-state.json"), "utf8")) as Partial<MachineProgramInstallState>;
  if (!isDeviceEventBlobReference(state.archive)) throw new Error("The release confirmed last names no archive.");
  const enrollment = JSON.parse(await readFile(options.enrollmentPath, "utf8")) as { hubUrl?: unknown; hubId?: unknown; hubKey?: unknown };
  if (typeof enrollment.hubUrl !== "string") throw new Error("The enrollment names no server.");
  setHostPlatform(createHeadlessPlatform({ userDataDir: options.userDataDir }));
  const storage = new StorageService({ sqliteExecutable: "sqlite3" });
  await storage.init();
  if (!(await storage.getDeviceIdentityRecord())) throw new Error("This machine has no identity of its own.");
  const identity = new DeviceIdentityService(storage);
  const pin = typeof enrollment.hubId === "string" && typeof enrollment.hubKey === "string" ? { hubId: enrollment.hubId, hubKey: enrollment.hubKey } : undefined;
  const client = new HubClient({ url: enrollment.hubUrl, identity: () => identity.getOrCreateDeviceIdentity(), ...(pin ? { expect: async () => pin } : {}) });
  const bytes = await client.downloadBytes(state.archive);
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (`sha256:${hash}` !== state.archive.blobHash || bytes.length !== state.archive.byteLength) throw new Error("The archive from the server is not the confirmed release.");
  const dir = path.join(options.installRoot, MACHINE_PROGRAM_DIR, MACHINE_PROGRAM_ARCHIVES_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${hash}.tar.gz.partial`), bytes);
  await rename(path.join(dir, `${hash}.tar.gz.partial`), path.join(dir, `${hash}.tar.gz`));
  console.log(JSON.stringify({ ok: true, bytes: bytes.length }));
}
