import {
  MACHINE_DISK_INITRAMFS_NEEDS, MACHINE_DISK_KEY_FILE, MACHINE_DISK_STATE_DIR, machineDiskLibScript, machineDiskPassFunctions
} from "./machineDiskScripts";
import { machineBrowserFunctions, type MachineBrowserProfile } from "./machineBrowserScripts";

/**
 * The machine's root helper (agreement «единый механизм…», 2.1 and
 * disposition 5): what maintenance does as root, a fixed set of actions in one
 * root-owned file. The machine's program never runs anything else as root; it
 * calls `sudo -n <helper> <action> …`. Its user may run the helper without a
 * password even where it has no other sudo. The rights of the members on the
 * machine are not changed by it.
 */

export const MACHINE_ROOT_HELPER_PATH = "/usr/local/libexec/accordagents-helper";
/** The kernels an encrypted VM gave a trial, one version a line, on its encrypted disk. */
export const MACHINE_KERNEL_TRIED_PATH = "/var/lib/accordagents/kernel-tried";

/** The packages the helper installs, all from the system's own archive. */
export const MACHINE_HELPER_APT_PACKAGES = ["rsync", "git", "gh", "openjdk-21-jdk", "build-essential", "xvfb", "sqlite3", "python3"] as const;
export const MACHINE_HELPER_NPM_PACKAGES = ["@openai/codex", "@anthropic-ai/claude-code"] as const;
export type MachineHelperAptPackage = typeof MACHINE_HELPER_APT_PACKAGES[number];

export type MachineRootAction =
  | { action: "apt"; packages: MachineHelperAptPackage[] }
  | { action: "node22" }
  | { action: "chrome" }
  | { action: "npm-global"; package: typeof MACHINE_HELPER_NPM_PACKAGES[number] }
  | { action: "userns" }
  | { action: "cloud-init" }
  | { action: "grow-filesystem"; sizeGb: number }
  | { action: "reboot" }
  /** An encrypted VM's pass (agreement on disk encryption, §6). */
  | { action: "disk-pass-next"; generation: number }
  | { action: "disk-pass-check"; generation: number; confirmKey: string; wrappedKey: string }
  | { action: "disk-pass-done"; generation: number }
  /** Its kernel (§11): a newer one boots once on trial; the one it started
   *  on and reached its server with becomes the one that boots. */
  | { action: "kernel-trial" }
  | { action: "kernel-confirm" }
  /** Its owner removed it (§11): its disk's key slots are erased, then it
   *  powers off. */
  | { action: "disk-retire" }
  | { action: "poweroff" }
  /** Its owner's server moved (§11): its boot asks the new one. */
  | { action: "disk-server"; url: string; hubId: string; hubKey: string }
  /** The machine's browser (machineBrowserScripts.ts): starts it on the pipe
   *  it is asked with, puts it on the machine, forgets its sign-ins. */
  | { action: "browser"; profile: MachineBrowserProfile; timeZone: string; languages: string }
  | { action: "browser-setup" }
  | { action: "browser-clear" };

/** The helper's own arguments for one action. */
export function machineRootArguments(request: MachineRootAction): string[] {
  const args = request.action === "apt" ? request.packages
    : request.action === "npm-global" ? [request.package]
    : request.action === "grow-filesystem" ? [String(Math.floor(request.sizeGb))]
    : request.action === "disk-pass-check" ? [String(request.generation), request.confirmKey, request.wrappedKey]
    : request.action === "disk-pass-next" || request.action === "disk-pass-done" ? [String(request.generation)]
    : request.action === "disk-server" ? [request.url, request.hubId, request.hubKey]
    : request.action === "browser" ? [request.profile, request.timeZone, request.languages]
    : [];
  return [request.action, ...args];
}

/** The command line that asks the helper for one action. */
export function machineRootCommand(request: MachineRootAction): string {
  return ["sudo", "-n", MACHINE_ROOT_HELPER_PATH, ...machineRootArguments(request)].join(" ");
}

/** The Playwright release whose Chromium an arm64 machine gets. */
export const MACHINE_PLAYWRIGHT_VERSION = "1.66.1";

/**
 * Installs the headless browser, as root: Google Chrome's package on amd64;
 * on arm64, where Google has no Linux package (every Linux VM on a Mac),
 * Chromium as Playwright builds it, with what it needs from the system's
 * archive, as `chromium` on the PATH.
 */
export function headlessBrowserInstallScript(): string {
  return `arch="$(dpkg --print-architecture)"
if [ "$arch" = amd64 ]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL -o "$tmp/chrome.deb" https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$tmp/chrome.deb"
elif [ "$arch" = arm64 ]; then
  dir=/opt/accordagents/chromium
  PLAYWRIGHT_BROWSERS_PATH="$dir" npx -y playwright@${MACHINE_PLAYWRIGHT_VERSION} install --with-deps chromium
  bin="$(find "$dir" -path '*/chrome-linux*/chrome' -type f | sort | tail -1)"
  [ -n "$bin" ] || { echo "Chromium did not install." >&2; exit 3; }
  ln -sfn "$bin" /usr/local/bin/chromium
else
  echo "No headless browser package for $arch." >&2
  exit 3
fi`;
}

/** Raised with every change of the helper. Actions are only ever added, so a
 *  newer helper serves an older program; the watchdog never installs an older
 *  one over it (machineWatchdog.ts). */
export const MACHINE_ROOT_HELPER_VERSION = 2;

/** The helper itself, written root-owned by the loader, and by the watchdog
 *  from each release that runs (machineWatchdog.ts). */
export function machineRootHelperScript(): string {
  const apt = MACHINE_HELPER_APT_PACKAGES.join("|");
  const npm = MACHINE_HELPER_NPM_PACKAGES.join("|");
  return `#!/bin/bash
# accordagents-helper-version: ${MACHINE_ROOT_HELPER_VERSION}
# AccordAgents machine: everything its maintenance does as root. Nothing else.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
# Another install may be on its way: its lock is waited for.
apt-get() { command apt-get -o DPkg::Lock::Timeout=600 "$@"; }
${machineDiskLibScript()}
${machineDiskPassFunctions()}
${machineBrowserFunctions(headlessBrowserInstallScript(), MACHINE_PLAYWRIGHT_VERSION)}
STATE_DIR=${MACHINE_DISK_STATE_DIR}
KEY_FILE=${MACHINE_DISK_KEY_FILE}
BOOT=/boot
KERNEL_TRIED=${MACHINE_KERNEL_TRIED_PATH}
# The kernels with their initramfs on /boot, oldest first.
kernels() {
  local f v
  for f in "$BOOT"/vmlinuz-*; do
    v="\${f#"$BOOT"/vmlinuz-}"
    [ -f "$BOOT/initrd.img-$v" ] && echo "$v"
  done | sort -V
}
newer() { [ "$1" != "$2" ] && [ "$(printf '%s\\n%s\\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]; }
# A kernel's own entry in the menu update-grub wrote (submenus are off, §11).
kernel_entry() {
  awk -v want="gnulinux-$1-advanced-" '/^[[:space:]]*menuentry / {
    n = split($0, part, "\\047"); for (i = 2; i <= n; i += 2) if (index(part[i], want) == 1) { print part[i]; exit }
  }' "$BOOT/grub/grub.cfg" | grep .
}
# The partition under an encrypted device: lsblk names no parent for one
# (its PKNAME is empty, with or without -d), the kernel does.
crypt_part() {
  local under
  under=(/sys/class/block/"$(basename "$(readlink -f "$1")")"/slaves/*)
  [ "\${#under[@]}" -eq 1 ] && [ -e "\${under[0]}" ] || { echo "The partition under $1 is not known." >&2; return 3; }
  echo "/dev/$(basename "\${under[0]}")"
}
# The root's partition, the encryption over it when there is one, and its
# file system, each grown to what is under it. Run again, it changes nothing.
grow_root() {
  local root dev crypt="" parent part fstype
  root="$(findmnt -n -o SOURCE /)"
  dev="$root"
  if [ "$(lsblk -n -d -o TYPE "$root" | tr -d '[:space:]')" = crypt ]; then
    crypt="$(basename "$root")"
    dev="$(crypt_part "$root")" || return 3
  fi
  parent="$(lsblk -n -d -o PKNAME "$dev" | head -1 | tr -d '[:space:]')"
  if [ -n "$parent" ]; then
    part="$(lsblk -n -d -o PARTN "$dev" | head -1 | tr -d '[:space:]')"
    TMPDIR=/run growpart "/dev/$parent" "$part" || true
  fi
  if [ -n "$crypt" ]; then cryptsetup resize "$crypt" --key-file "$KEY_FILE"; fi
  fstype="$(findmnt -n -o FSTYPE /)"
  if [ "$fstype" = ext4 ]; then resize2fs "$root"
  elif [ "$fstype" = xfs ]; then xfs_growfs -d /
  else echo "Unsupported root filesystem: $fstype" >&2; return 2
  fi
}
action="\${1:-}"
[ "$#" -gt 0 ] && shift
case "$action" in
  apt)
    [ "$#" -gt 0 ] || { echo "No package named." >&2; exit 2; }
    for package in "$@"; do
      case "$package" in ${apt}) ;; *) echo "Not a package this machine installs: $package" >&2; exit 2 ;; esac
    done
    apt-get update -qq
    apt-get install -y -qq "$@"
    ;;
  node22)
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y -qq nodejs
    ;;
  chrome)
${headlessBrowserInstallScript().split("\n").map((line) => `    ${line}`).join("\n")}
    ;;
  npm-global)
    case "\${1:-}" in ${npm}) npm install -g "$1" ;; *) echo "Not a CLI this machine installs: \${1:-}" >&2; exit 2 ;; esac
    ;;
  userns)
    sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
    printf 'kernel.apparmor_restrict_unprivileged_userns=0\\n' > /etc/sysctl.d/99-accordagents-userns.conf
    ;;
  cloud-init)
    if command -v cloud-init >/dev/null 2>&1; then cloud-init status --wait >/dev/null || true; fi
    ;;
  grow-filesystem)
    size_gb="\${1:-}"
    [[ "$size_gb" =~ ^[0-9]{1,5}$ ]] || { echo "No size named." >&2; exit 2; }
    grow_root
    size="$(df -B1 --output=size / | tail -1 | tr -d ' ')"
    [ "$size" -ge $(( size_gb * 1024 * 1024 * 1024 / 100 * 85 )) ] || { echo "The root file system did not reach the requested size." >&2; exit 3; }
    ;;
  disk-boot)
    # An encrypted VM after every unlock (§5.6, §10): the image's open root
    # is wiped once, then the disk takes the space its Mac gave it.
    [ -s "$KEY_FILE" ] || exit 0
    # Its admin sees a disk not finished; its "ready" waits for this (diskEncryption.ts).
    trap '[ "$?" -eq 0 ] || aa_say state "disk-failed Its encrypted disk could not be finished."' EXIT
    root="$(findmnt -n -o SOURCE /)"
    [ "$(lsblk -n -d -o TYPE "$root" | tr -d '[:space:]')" = crypt ] || exit 0
    part="$(crypt_part "$root")"
    disk="/dev/$(lsblk -n -d -o PKNAME "$part" | tr -d '[:space:]')"
    if [ ! -e "$STATE_DIR/created" ]; then
      [ "$(lsblk -n -d -o PARTN "$part" | tr -d '[:space:]')" = 2 ] || { echo "The encrypted root is not where this machine made it." >&2; exit 3; }
      old="$(lsblk -n -l -o PATH,PARTN "$disk" | awk '$2 == 1 { print $1 }')"
      if [ -n "$old" ]; then
        blkdiscard -f "$old" 2>/dev/null || blkdiscard -f -z "$old"
        sgdisk -d 1 "$disk" >/dev/null
        partx -d --nr 1 "$disk" 2>/dev/null || true
      fi
      rm -f "$STATE_DIR/claiming"
      touch "$STATE_DIR/created"; sync
    fi
    grow_root
    ;;
  disk-pass-next)
    aa_pass_next "$STATE_DIR" "$KEY_FILE" "\${1:-}"
    ;;
  disk-pass-check)
    aa_pass_check "$STATE_DIR" "$KEY_FILE" "\${1:-}" "\${2:-}" "\${3:-}"
    ;;
  disk-pass-done)
    aa_pass_done "$STATE_DIR" "\${1:-}"
    ;;
  kernel-trial)
    # A newer kernel boots once, at the machine's next start, while the one
    # it runs on stays the one that boots (agreement on disk encryption,
    # §11). Run after every dpkg run and by the machine's program; a kernel
    # is given one trial.
    [ -d "$STATE_DIR" ] || exit 0
    running="$(uname -r)"
    newest="$(kernels | tail -n 1)"
    [ -n "$newest" ] && newer "$newest" "$running" || exit 0
    if [ -f "$KERNEL_TRIED" ] && grep -qxF "$newest" "$KERNEL_TRIED"; then exit 0; fi
    # Not in the menu yet: update-grub has not run for it.
    entry="$(kernel_entry "$newest")" || exit 0
    problem=""
    if listed="$(lsinitramfs "$BOOT/initrd.img-$newest" 2>/dev/null)"; then
      for needed in ${MACHINE_DISK_INITRAMFS_NEEDS.join(" ")}; do
        printf '%s\\n' "$listed" | grep -qF "$needed" || problem="its initramfs has no $needed"
      done
    else
      problem="its initramfs cannot be read"
    fi
    if [ -z "$problem" ]; then grub-reboot "$entry"; fi
    mkdir -p "$(dirname "$KERNEL_TRIED")"
    echo "$newest" >> "$KERNEL_TRIED"
    if [ -n "$problem" ]; then echo "The kernel $newest does not boot: $problem." >&2; exit 0; fi
    echo "The kernel $newest boots once at the next start."
    ;;
  kernel-confirm)
    # The machine started on this kernel, unlocked its disk and its program
    # reached its server: this kernel is the one that boots (§11).
    [ -d "$STATE_DIR" ] || exit 0
    running="$(uname -r)"
    entry="$(kernel_entry "$running")" || { echo "GRUB's menu has no entry for the running kernel $running." >&2; exit 3; }
    if [ "$(grub-editenv "$BOOT/grub/grubenv" list | sed -n 's/^saved_entry=//p')" != "$entry" ]; then
      grub-set-default "$entry"
      echo "The kernel $running is the one that boots."
    fi
    ;;
  disk-server)
    [ -s "$KEY_FILE" ] || { echo "This machine's disk is not encrypted." >&2; exit 3; }
    [[ "\${1:-}" =~ ^https?://[A-Za-z0-9.:/_-]+$ ]] && [[ "\${2:-}" =~ ^[A-Za-z0-9_.:-]{1,200}$ ]] && [[ "\${3:-}" =~ ^[A-Za-z0-9+/=]+$ ]] && [ "\${#3}" -le 400 ] \
      || { echo "Not a server." >&2; exit 2; }
    aa_server_set "$STATE_DIR" "$1" "$2" "$3"
    ;;
  disk-retire)
    # Its owner removed this machine (agreement on disk encryption, §11):
    # no key opens its disk again. The system running now keeps its volume
    # key until it powers off.
    [ -s "$KEY_FILE" ] || { echo "This machine's disk is not encrypted." >&2; exit 3; }
    root="$(findmnt -n -o SOURCE /)"
    [ "$(lsblk -n -d -o TYPE "$root" | tr -d '[:space:]')" = crypt ] || { echo "This machine's disk is not encrypted." >&2; exit 3; }
    part="$(crypt_part "$root")"
    cryptsetup luksErase -q "$part"
    shred -u "$KEY_FILE" 2>/dev/null || rm -f "$KEY_FILE"
    sync
    ;;
  browser)
    browser_start "$@"
    ;;
  browser-setup)
    browser_setup
    ;;
  browser-clear)
    browser_clear
    ;;
  poweroff)
    systemctl poweroff
    ;;
  reboot)
    systemctl reboot
    ;;
  *)
    echo "Unknown action: $action" >&2
    exit 2
    ;;
esac
`;
}

/** Lets the machine's user run the helper, and only it, as root. */
export function machineRootHelperSudoers(user: string): string {
  return `${user} ALL=(root) NOPASSWD: ${MACHINE_ROOT_HELPER_PATH}\n`;
}
