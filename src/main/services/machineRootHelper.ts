/**
 * The machine's root helper (agreement «единый механизм…», 2.1 and
 * disposition 5): what maintenance does as root, a fixed set of actions in one
 * root-owned file. The machine's program never runs anything else as root; it
 * calls `sudo -n <helper> <action> …`. Its user may run the helper without a
 * password even where it has no other sudo. The rights of the members on the
 * machine are not changed by it.
 */

export const MACHINE_ROOT_HELPER_PATH = "/usr/local/libexec/accordagents-helper";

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
  | { action: "reboot" };

/** The command line that asks the helper for one action. */
export function machineRootCommand(request: MachineRootAction): string {
  const args = request.action === "apt" ? request.packages
    : request.action === "npm-global" ? [request.package]
    : request.action === "grow-filesystem" ? [String(Math.floor(request.sizeGb))]
    : [];
  return ["sudo", "-n", MACHINE_ROOT_HELPER_PATH, request.action, ...args].join(" ");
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

/** The helper itself, written root-owned by the loader. */
export function machineRootHelperScript(): string {
  const apt = MACHINE_HELPER_APT_PACKAGES.join("|");
  const npm = MACHINE_HELPER_NPM_PACKAGES.join("|");
  return `#!/bin/bash
# AccordAgents machine: everything its maintenance does as root. Nothing else.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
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
    root="$(findmnt -n -o SOURCE /)"
    parent="$(lsblk -n -o PKNAME "$root" | head -1 | tr -d '[:space:]')"
    if [ -n "$parent" ]; then
      part="$(lsblk -n -o PARTN "$root" | head -1 | tr -d '[:space:]')"
      TMPDIR=/run growpart "/dev/$parent" "$part" || true
    fi
    fstype="$(findmnt -n -o FSTYPE /)"
    if [ "$fstype" = ext4 ]; then resize2fs "$root"
    elif [ "$fstype" = xfs ]; then xfs_growfs -d /
    else echo "Unsupported root filesystem: $fstype" >&2; exit 2
    fi
    size="$(df -B1 --output=size / | tail -1 | tr -d ' ')"
    [ "$size" -ge $(( size_gb * 1024 * 1024 * 1024 / 100 * 85 )) ] || { echo "The root file system did not reach the requested size." >&2; exit 3; }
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
