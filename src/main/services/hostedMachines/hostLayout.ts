import path from "node:path";

/**
 * Where virtual machines live on this Mac (plan «Виртуалки на Mac», «Как
 * устроено»): Lima, pinned and checked, under a root-owned folder; the
 * machines' own folder belongs to a hidden service account no one logs in to;
 * the admin's app reaches them only through one root-owned command run as
 * that account.
 */
export interface HostedLayout {
  /** /Library/AccordAgents: root-owned. */
  root: string;
  /** The one command the admin's app may run as the service account. */
  command: string;
  /** Lima, one folder per version, and `current`. */
  limaRoot: string;
  /** The service account's home: Lima's caches and the machines. */
  vmsHome: string;
  /** LIMA_HOME: one folder per machine. */
  limaHome: string;
  account: string;
  /** A test copy: everything under a folder of the tester's, run as the
   *  tester, no service account, no root. */
  qa: boolean;
}

export const HOSTED_ACCOUNT = "_accordagentsvm";
export const HOSTED_ACCOUNT_REAL_NAME = "AccordAgents virtual machines";
export const HOSTED_SERVICE_LABEL = "com.accordagents.vms";
export const HOSTED_NETWORK_LABEL = "com.accordagents.vms-network";
/** Under macOS's own pf anchor point (/etc/pf.conf loads `com.apple/*`), so
 *  the system's rules file is not edited. */
export const HOSTED_PF_ANCHOR = "com.apple/250.AccordAgents";

/** Where a prepared Mac keeps its machines, root-owned. */
export const HOSTED_ROOT = "/Library/AccordAgents";

/** Set only for a test copy (QA): the machines under that folder, as the
 *  tester, with nothing installed system-wide. */
const QA_ROOT_ENV = "ACCORDAGENTS_HOSTED_ROOT";

export function hostedLayout(env: NodeJS.ProcessEnv = process.env): HostedLayout {
  const qaRoot = env[QA_ROOT_ENV]?.trim();
  const root = qaRoot && path.isAbsolute(qaRoot) ? qaRoot : HOSTED_ROOT;
  const vmsHome = path.join(root, "VMs");
  return {
    root,
    command: path.join(root, "bin", "accordagents-vms"),
    limaRoot: path.join(root, "lima"),
    vmsHome,
    limaHome: path.join(vmsHome, "lima"),
    account: HOSTED_ACCOUNT,
    qa: Boolean(qaRoot && path.isAbsolute(qaRoot))
  };
}

/**
 * Lima as the plan pins it: downloaded while this Mac is prepared, checked
 * against its SHA-256, never shipped inside the app. A new version is a
 * change of these lines, checked again (Accord 2, Ш0: «Повторять при смене
 * версии Lima»).
 */
export const LIMA_VERSION = "2.3.1";
export const LIMA_ARCHIVE_URL = `https://github.com/lima-vm/lima/releases/download/v${LIMA_VERSION}/lima-${LIMA_VERSION}-Darwin-arm64.tar.gz`;
export const LIMA_ARCHIVE_SHA256 = "79d2b6c357cfd1c4a93ead440d7f545c5b5e159d1c2090c4a2b418cfa4198bc1";

/** The system image every machine starts from, by its digest: Ubuntu's
 *  dated release, the one the encryption probe was run on (Accord 2, §3). */
export const HOSTED_IMAGE = {
  system: "Ubuntu 24.04",
  location: "https://cloud-images.ubuntu.com/releases/noble/release-20261017/ubuntu-24.04-server-cloudimg-arm64.img",
  digest: "sha256:50e24e1fb79e89116e939d90aa7738f7af48c442fa1bc2510131e0b39c50348e"
} as const;

/** A machine's name in Lima: never the admin's words. */
export function isHostedVmId(value: unknown): value is string {
  return typeof value === "string" && /^aa-[a-z0-9]{10}$/.test(value);
}
