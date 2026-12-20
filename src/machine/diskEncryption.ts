import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { MACHINE_BOOTSTRAP_PATH, MACHINE_LOADER_PATH } from "../main/services/machineBootstrap";
import {
  HOSTED_STATE_UNIT, LOADER_ENCRYPTING_LINE, LOADER_TOOLS_LINE, MACHINE_DISK_HOOK_PATH, MACHINE_DISK_INITRAMFS_NEEDS, MACHINE_DISK_KEY_FILE, MACHINE_DISK_KEYSCRIPT_PATH,
  MACHINE_DISK_MAPPER, MACHINE_DISK_STATE_DIR, MACHINE_DISK_UNLOCK_PATH, MACHINE_DISK_WATCHDOG_PATH, MACHINE_DISK_WATCHDOG_STOP_PATH,
  machineDiskInitramfsHook, machineDiskKeyscript, machineDiskLibScript, machineDiskPassFunctions, machineDiskUnlockScript,
  machineDiskWatchdogScript, machineDiskWatchdogStopScript
} from "../main/services/machineDiskScripts";
import { MACHINE_ROOT_HELPER_PATH } from "../main/services/machineRootHelper";
import { isHex32 } from "../shared/machineDiskKey";
import { CommandFailed, Refused, output, run, say } from "./loaderSteps";

/**
 * A virtual machine's disk, encrypted while the machine is made (agreement
 * «шифрование диска виртуальных машин на Mac», v6, §5): run by the loader as
 * root on the image's open root, before anything of its owner's is written.
 *
 * 1. A second partition takes the rest of the disk; K and the first pass are
 *    made in memory; LUKS2 over it; the system is copied in.
 * 2. In the new root (chroot): the system packages, the program, its identity
 *    and its join go there and nowhere else (the open root got Node alone, to
 *    run this loader), and the machine is closed to its Mac (§9) before it
 *    ever boots from it.
 * 3. The pass and the server go on /boot; the claim carries the key's record
 *    and its hash; the machine goes on only when the server stored that very
 *    record (--join checks it).
 * 4. The boot switches to the encrypted root, and the machine restarts: that
 *    start, like every one, waits for its owner's yes.
 * Cut short, it goes on from what is there; a disk is made anew only while
 * no server may hold its record, and never once the boot was switched.
 */

const NEW_ROOT = "/mnt/accordagents-root";
const LIB_PATH = "/usr/local/lib/accordagents/disk-lib.sh";
const RECORD_FILE = "/run/accordagents/disk-record.json";
/** On the new root: the system is copied in whole. */
const COPIED = "/var/lib/accordagents/disk-copied";
/** On /boot: a claim with this disk's record may have reached the server. */
const CLAIMING = `${MACHINE_DISK_STATE_DIR}/claiming`;
/** On /boot: the boot goes to the encrypted root. Nothing is made anew after it. */
const SWITCHED = `${MACHINE_DISK_STATE_DIR}/switched`;
const CREATED = `${MACHINE_DISK_STATE_DIR}/created`;
const PORT22 = "accordagents-port22";
const DISK_BOOT_UNIT = "accordagents-disk-boot";

interface Disk {
  disk: string;
  /** The image's open root. */
  root: string;
  /** The encrypted partition, made or to be made. */
  part: string;
}

async function lsblk(device: string, column: string): Promise<string> {
  return (await output("lsblk", ["-n", "-d", "-o", column, device])).trim();
}

/** The disk the open root is on, and its second partition. */
async function rootDisk(): Promise<Disk> {
  const root = (await output("findmnt", ["-n", "-o", "SOURCE", "/"])).trim();
  if ((await lsblk(root, "PARTN")) !== "1") throw new Error(`The image's root is not its disk's first partition (${root}).`);
  const disk = `/dev/${await lsblk(root, "PKNAME")}`;
  const part = /\d$/.test(disk) ? `${disk}p2` : `${disk}2`;
  return { disk, root, part };
}

async function succeeds(command: string, args: string[], input?: string): Promise<boolean> {
  try {
    await run(command, args, input === undefined ? {} : { input });
    return true;
  } catch {
    return false;
  }
}

const isMounted = (point: string): Promise<boolean> => succeeds("findmnt", ["-n", point]);

/** Whether K in memory opens the partition. */
async function keyOpens(part: string): Promise<boolean> {
  if (!existsSync(MACHINE_DISK_KEY_FILE) || !existsSync(part)) return false;
  return succeeds("cryptsetup", ["open", "--test-passphrase", "--key-file", MACHINE_DISK_KEY_FILE, part]);
}

/** A claim may hold this disk's record: its key only by the narrow request,
 *  which waits for the owner's yes like any start (§5.7). "removed": the
 *  server keeps no record, and the disk may be made anew. */
async function keyFromServer(part: string): Promise<"opened" | "removed"> {
  await mkdir(path.dirname(MACHINE_DISK_KEY_FILE), { recursive: true, mode: 0o700 });
  const unlock = path.join(path.dirname(MACHINE_DISK_KEY_FILE), "disk-unlock");
  await writeFile(unlock, machineDiskUnlockScript(), { mode: 0o700 });
  say("Asking its owner's server for the disk's key.");
  try {
    const key = await output("sh", [unlock, MACHINE_DISK_STATE_DIR, part, "creating"]);
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("The unlock program gave no key.");
    await writeFile(`${MACHINE_DISK_KEY_FILE}.new`, key, { mode: 0o600 });
    await rename(`${MACHINE_DISK_KEY_FILE}.new`, MACHINE_DISK_KEY_FILE);
    return "opened";
  } catch (error) {
    if (error instanceof CommandFailed && error.code === 3) return "removed";
    throw error;
  }
}

async function unmountNewRoot(): Promise<void> {
  if (await isMounted(NEW_ROOT)) await run("umount", ["-R", NEW_ROOT]);
  if (existsSync(`/dev/mapper/${MACHINE_DISK_MAPPER}`)) await run("cryptsetup", ["close", MACHINE_DISK_MAPPER]);
}

/** A new partition, a new K, LUKS2 over it. Only before the boot switched. */
async function makeAnew(disk: Disk): Promise<void> {
  if (existsSync(SWITCHED) || existsSync(CREATED)) throw new Error("This machine's boot already goes to its encrypted disk; the disk is never made again.");
  await unmountNewRoot();
  if (existsSync(disk.part)) {
    await run("sgdisk", ["-d", "2", disk.disk]);
    await succeeds("partx", ["-d", "--nr", "2", disk.disk]);
  }
  await rm(path.join(MACHINE_DISK_STATE_DIR, "state.1"), { force: true });
  await rm(path.join(MACHINE_DISK_STATE_DIR, "state.2"), { force: true });
  await rm(CLAIMING, { force: true });
  // Lima grew the disk's file: its second header goes to the new end first.
  await run("sgdisk", ["-e", disk.disk]);
  await run("sgdisk", ["-n", "2:0:0", "-t", "2:8309", "-c", `2:${MACHINE_DISK_MAPPER}`, disk.disk]);
  if (!await succeeds("partx", ["-a", "--nr", "2", disk.disk])) await run("partprobe", [disk.disk]);
  await run("udevadm", ["settle"]);
  if (!existsSync(disk.part)) throw new Error(`The new partition ${disk.part} did not appear.`);
  await mkdir(path.dirname(MACHINE_DISK_KEY_FILE), { recursive: true, mode: 0o700 });
  await chmod(path.dirname(MACHINE_DISK_KEY_FILE), 0o700);
  const key = (await output("openssl", ["rand", "-hex", "32"])).trim();
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("No key was made.");
  await writeFile(`${MACHINE_DISK_KEY_FILE}.new`, key, { mode: 0o600 });
  await rename(`${MACHINE_DISK_KEY_FILE}.new`, MACHINE_DISK_KEY_FILE);
  await run("cryptsetup", ["luksFormat", "--batch-mode", "--type", "luks2", "--cipher", "aes-xts-plain64", "--key-size", "512",
    "--pbkdf", "pbkdf2", "--pbkdf-force-iterations", "1000", "--key-file", MACHINE_DISK_KEY_FILE, disk.part]);
}

/** The encrypted root open, with a file system, mounted, the system in it. */
async function openAndCopy(disk: Disk): Promise<void> {
  if (!existsSync(`/dev/mapper/${MACHINE_DISK_MAPPER}`)) {
    await run("cryptsetup", ["open", "--allow-discards", "--key-file", MACHINE_DISK_KEY_FILE, disk.part, MACHINE_DISK_MAPPER]);
  }
  const mapper = `/dev/mapper/${MACHINE_DISK_MAPPER}`;
  if ((await output("blkid", ["-o", "value", "-s", "TYPE", mapper]).catch(() => "")).trim() !== "ext4") {
    if (existsSync(SWITCHED) || existsSync(CREATED)) throw new Error("The encrypted disk has no file system, and it is never made again.");
    await run("mkfs.ext4", ["-q", "-L", MACHINE_DISK_MAPPER, mapper]);
  }
  await mkdir(NEW_ROOT, { recursive: true, mode: 0o755 });
  if (!await isMounted(NEW_ROOT)) await run("mount", ["-o", "discard", mapper, NEW_ROOT]);
  if (!existsSync(`${NEW_ROOT}${COPIED}`)) {
    say("Copying the system to the encrypted disk.");
    // One file system: /proc, /run, /boot and the new root itself stay out.
    await run("rsync", ["-aHAXx", "--numeric-ids", "/", `${NEW_ROOT}/`]);
    await mkdir(path.dirname(`${NEW_ROOT}${COPIED}`), { recursive: true, mode: 0o700 });
    await writeFile(`${NEW_ROOT}${COPIED}`, `${new Date().toISOString()}\n`);
    await run("sync", []);
  }
  for (const dir of ["dev", "proc", "sys", "run"]) {
    if (!await isMounted(`${NEW_ROOT}/${dir}`)) {
      await run("mount", ["--rbind", `/${dir}`, `${NEW_ROOT}/${dir}`]);
      await run("mount", ["--make-rslave", `${NEW_ROOT}/${dir}`]);
    }
  }
  for (const dir of ["boot", "boot/efi"]) {
    if (!await isMounted(`${NEW_ROOT}/${dir}`)) await run("mount", ["--bind", `/${dir}`, `${NEW_ROOT}/${dir}`]);
  }
}

async function writeIn(file: string, text: string, mode: number): Promise<void> {
  const target = `${NEW_ROOT}${file}`;
  await mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
  await writeFile(`${target}.new`, text, { mode });
  await chmod(`${target}.new`, mode);
  await rename(`${target}.new`, target);
}

const chroot = (args: string[], options: { input?: string; lines?: (line: string) => void } = {}): Promise<void> => run("chroot", [NEW_ROOT, ...args], options);

/** The new root boots encrypted and closed to its Mac (§4, §9, §11). */
async function configureNewRoot(disk: Disk): Promise<void> {
  const luksUuid = (await output("cryptsetup", ["luksUUID", disk.part])).trim();
  const fstab = (await readFile(`${NEW_ROOT}/etc/fstab`, "utf8")).split("\n")
    .map((line) => line.trim().split(/\s+/)[1] === "/" && !line.trim().startsWith("#")
      ? `/dev/mapper/${MACHINE_DISK_MAPPER} / ext4 discard,errors=remount-ro 0 1` : line);
  await writeIn("/etc/fstab", fstab.join("\n"), 0o644);
  await writeIn("/etc/crypttab", `${MACHINE_DISK_MAPPER} UUID=${luksUuid} none luks,discard,initramfs,tries=0,keyscript=${MACHINE_DISK_KEYSCRIPT_PATH}\n`, 0o644);
  await writeIn(LIB_PATH, `${machineDiskLibScript()}\n${machineDiskPassFunctions()}`, 0o644);
  await writeIn(MACHINE_DISK_UNLOCK_PATH, machineDiskUnlockScript(), 0o755);
  await writeIn(MACHINE_DISK_KEYSCRIPT_PATH, machineDiskKeyscript(), 0o755);
  await writeIn(MACHINE_DISK_HOOK_PATH, machineDiskInitramfsHook(), 0o755);
  await writeIn(MACHINE_DISK_WATCHDOG_PATH, machineDiskWatchdogScript(), 0o755);
  await writeIn(MACHINE_DISK_WATCHDOG_STOP_PATH, machineDiskWatchdogStopScript(), 0o755);
  // Kernel and initramfs change only with a trial boot (§11): a kernel's
  // own package brings its initramfs, an update of anything else leaves the
  // one that boots as it is; a newer kernel boots once, and the menu's
  // default moves to it only once the machine started on it (the root
  // helper's kernel-trial and kernel-confirm). A panic restarts the machine.
  const conf = `${NEW_ROOT}/etc/initramfs-tools/update-initramfs.conf`;
  await writeFile(conf, (await readFile(conf, "utf8")).replace(/^update_initramfs=.*$/m, "update_initramfs=no"));
  await writeIn("/etc/default/grub.d/90-accordagents.cfg", [
    "# AccordAgents: a new kernel boots once on trial; the default is the kernel the machine last started on.",
    "GRUB_DEFAULT=saved", "GRUB_SAVEDEFAULT=false", "GRUB_DISABLE_SUBMENU=y", "GRUB_DISABLE_RECOVERY=true",
    "GRUB_TIMEOUT=0", "GRUB_RECORDFAIL_TIMEOUT=0", 'GRUB_CMDLINE_LINUX_DEFAULT="${GRUB_CMDLINE_LINUX_DEFAULT:-} panic=10"', ""
  ].join("\n"), 0o644);
  await writeIn("/etc/apt/apt.conf.d/90accordagents-kernel", [
    "// AccordAgents: a kernel just installed boots once on trial at the next start.",
    `DPkg::Post-Invoke { "if [ -x ${MACHINE_ROOT_HELPER_PATH} ]; then ${MACHINE_ROOT_HELPER_PATH} kernel-trial || true; fi"; };`, ""
  ].join("\n"), 0o644);
  // Closed to its Mac: no cloud-init, no Lima user, its key or its boot
  // script, no sshd, no console login; port 22 accepts and closes, so Lima
  // can still stop the machine.
  await writeIn("/etc/cloud/cloud-init.disabled", "Disabled by AccordAgents: this machine is closed to its Mac.\n", 0o644);
  await rm(`${NEW_ROOT}/var/lib/cloud/scripts/per-boot/00-lima.boot.sh`, { force: true });
  const lima = (await output("chroot", [NEW_ROOT, "getent", "passwd", "1500"]).catch(() => "")).split(":")[0]?.trim();
  if (lima && lima !== "root") await chroot(["userdel", "-r", "-f", lima]).catch(() => chroot(["userdel", "-f", lima]));
  await rm(`${NEW_ROOT}/etc/sudoers.d/90-cloud-init-users`, { force: true });
  await writeIn(`/etc/systemd/system/${PORT22}.socket`, [
    "[Unit]", "Description=Port 22 accepts and closes (AccordAgents: this machine has no SSH)",
    "[Socket]", "ListenStream=22", "Accept=yes", "[Install]", "WantedBy=sockets.target", ""
  ].join("\n"), 0o644);
  await writeIn(`/etc/systemd/system/${PORT22}@.service`, [
    "[Unit]", "Description=Closes the connection", "[Service]", "ExecStart=/bin/true", "StandardInput=socket", ""
  ].join("\n"), 0o644);
  await writeIn(`/etc/systemd/system/${DISK_BOOT_UNIT}.service`, [
    "[Unit]", "Description=AccordAgents encrypted disk: finishes its making, grows it",
    "After=local-fs.target", "Before=multi-user.target",
    "[Service]", "Type=oneshot", `ExecStart=${MACHINE_ROOT_HELPER_PATH} disk-boot`,
    "[Install]", "WantedBy=multi-user.target", ""
  ].join("\n"), 0o644);
  // A disk not finished (its open system not wiped, or not grown) is no
  // ready machine: the console keeps the helper's disk-failed line.
  await writeIn(`/etc/systemd/system/${HOSTED_STATE_UNIT}.service.d/accordagents-disk.conf`, [
    "[Unit]", `Requires=${DISK_BOOT_UNIT}.service`, `After=${DISK_BOOT_UNIT}.service`, ""
  ].join("\n"), 0o644);
  await run("systemctl", ["--root", NEW_ROOT, "mask", "ssh.service", "ssh.socket", "getty@.service", "serial-getty@.service", "console-getty.service"]);
  await run("systemctl", ["--root", NEW_ROOT, "enable", `${PORT22}.socket`, `${DISK_BOOT_UNIT}.service`]);
}

/** In the new root (`--in-new-root`): the first pass and its record, for the
 *  claim. The machine's id, its server and the pass go on /boot first. */
export async function firstDiskKeyRecord(hub: { url: string; hubId: string; hubKey: string }, deviceId: string): Promise<string> {
  if (!/^[A-Za-z0-9_:.-]{1,200}$/.test(deviceId) || !/^https:\/\/[^\s]+$/.test(hub.url) || !/^[A-Za-z0-9_-]{1,200}$/.test(hub.hubId) ||
      !/^[A-Za-z0-9+/=]{1,2000}$/.test(hub.hubKey)) {
    throw new Error("The server or the machine's id cannot go on the boot partition as they are.");
  }
  const line = await output("bash", ["-c", `. ${LIB_PATH}; aa_first_record "$@"`, "first", MACHINE_DISK_STATE_DIR, MACHINE_DISK_KEY_FILE,
    hub.url, hub.hubId, hub.hubKey, deviceId]);
  const [generation, confirmKey, wrappedKey] = line.trim().split(/\s+/);
  if (generation !== "1" || !isHex32(confirmKey) || !isHex32(wrappedKey)) throw new Error("The first disk key record was not made.");
  await writeFile(RECORD_FILE, JSON.stringify({ generation: 1, confirmKey, wrappedKey }), { mode: 0o600 });
  await writeFile(CLAIMING, `${new Date().toISOString()}\n`, { mode: 0o600 });
  await run("sync", []);
  return RECORD_FILE;
}

/** The boot goes to the encrypted root: its initramfs first (the open root
 *  still boots with it, asking for the key), then GRUB. */
async function switchBoot(): Promise<void> {
  const mapper = `/dev/mapper/${MACHINE_DISK_MAPPER}`;
  const fsUuid = (await output("blkid", ["-o", "value", "-s", "UUID", mapper])).trim();
  const versions = (await readdir(`${NEW_ROOT}/lib/modules`)).filter((name) => existsSync(`/boot/vmlinuz-${name}`));
  if (!versions.length) throw new Error("No kernel to boot the encrypted disk with.");
  for (const version of versions) {
    const initrd = `/boot/initrd.img-${version}`;
    await chroot(["mkinitramfs", "-o", `${initrd}.accordagents`, version]);
    const listed = await output("chroot", [NEW_ROOT, "lsinitramfs", `${initrd}.accordagents`]);
    for (const needed of MACHINE_DISK_INITRAMFS_NEEDS) {
      if (!listed.includes(needed)) throw new Error(`The new initramfs has no ${needed}.`);
    }
  }
  if (!existsSync("/boot/grub/grub.cfg.before-encryption")) await run("cp", ["-p", "/boot/grub/grub.cfg", "/boot/grub/grub.cfg.before-encryption"]);
  for (const version of versions) await rename(`/boot/initrd.img-${version}.accordagents`, `/boot/initrd.img-${version}`);
  await chroot(["update-grub"]);
  const roots = [...(await readFile("/boot/grub/grub.cfg", "utf8")).matchAll(/^\s*linux\s+\S+\s+root=(\S+)/gm)].map((match) => match[1]);
  if (!roots.length || roots.some((root) => root !== `UUID=${fsUuid}` && root !== mapper)) {
    await run("cp", ["-p", "/boot/grub/grub.cfg.before-encryption", "/boot/grub/grub.cfg"]);
    throw new Error(`GRUB did not point at the encrypted root (${roots.join(", ") || "no entry"}).`);
  }
  // It boots the kernel it runs on now, the one known to work (§11).
  const running = (await output("uname", ["-r"])).trim();
  const kernel = versions.includes(running) ? running : [...versions].sort(compareKernelVersions).at(-1)!;
  const entry = (await readFile("/boot/grub/grub.cfg", "utf8")).match(new RegExp(`\\$menuentry_id_option '(gnulinux-${kernel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-advanced-[^']+)'`))?.[1];
  if (!entry) throw new Error(`GRUB's menu has no entry of its own for the kernel ${kernel}.`);
  await chroot(["grub-set-default", entry]);
  await writeFile(SWITCHED, `${new Date().toISOString()}\n`);
  await run("sync", []);
}

/** Kernel versions by their numbers, as `sort -V` orders them (6.8.0-10 after 6.8.0-9). */
export function compareKernelVersions(a: string, b: string): number {
  const parts = (version: string) => version.split(/[.-]/);
  const [left, right] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const [x, y] = [left[i] ?? "", right[i] ?? ""];
    const difference = /^\d+$/.test(x) && /^\d+$/.test(y) ? Number(x) - Number(y) : x.localeCompare(y);
    if (difference) return difference;
  }
  return 0;
}

/**
 * The whole making, run by the hosted setup's loader with the Server link.
 * Returns once the machine is restarting into its encrypted disk.
 */
export async function encryptAndSetUp(options: { user: string; name: string }, linkText: string): Promise<void> {
  if (existsSync(SWITCHED) || existsSync(CREATED)) {
    throw new Error("This machine's boot goes to its encrypted disk already, yet it started from the open one. It cannot be set up again; make a new machine.");
  }
  say(LOADER_ENCRYPTING_LINE);
  const disk = await rootDisk();
  if (!await keyOpens(disk.part)) {
    const claimed = existsSync(CLAIMING) && existsSync(disk.part) && await succeeds("cryptsetup", ["isLuks", disk.part]);
    if (!claimed || await keyFromServer(disk.part) === "removed") await makeAnew(disk);
  }
  await openAndCopy(disk);
  await configureNewRoot(disk);
  // What a machine needs goes onto the encrypted disk, not the small open
  // root it was copied from (§5.3); run again, it does only what is missing.
  say(LOADER_TOOLS_LINE);
  await chroot(["/bin/bash", MACHINE_BOOTSTRAP_PATH], { lines: (line) => process.stdout.write(`${line}\n`) });
  // The program, its identity, the claim with the disk's record: all on the
  // encrypted disk, by this same loader run inside it.
  await chroot([process.execPath, MACHINE_LOADER_PATH, "--user", options.user, "--name", options.name, "--in-new-root"], {
    input: `${linkText}\n`, lines: (line) => process.stdout.write(`${line}\n`)
  }).catch((error: unknown) => {
    if (error instanceof CommandFailed && error.code === 2) throw new Refused("This machine was not accepted.");
    throw error;
  });
  say("Switching its boot to the encrypted disk.");
  await switchBoot();
  say("Restarting from the encrypted disk.");
  await run("systemctl", ["reboot"]);
}
