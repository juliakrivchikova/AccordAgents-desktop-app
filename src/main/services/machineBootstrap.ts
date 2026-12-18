import { nodeSourceInstallLines } from "./nodeSourceInstall";

/** Where the bootstrap leaves the loader on the machine. */
export const MACHINE_LOADER_PATH = "/usr/local/lib/accordagents/loader.cjs";

const LOADER_END = "ACCORDAGENTS_LOADER_END";

/**
 * The first thing a new Linux machine runs as root (agreement «единый
 * механизм обслуживания машин через сервер», 2.2): the system packages and
 * Node a machine needs, the same as the AWS machines' start-up installed so
 * far, then the loader (`src/machine/loader.ts`) written where it is run
 * from. Nothing in it is secret: a Server link reaches the loader on stdin.
 * Run again, it does only what is missing.
 */
export function machineBootstrapScript(loader: string): string {
  if (loader.split("\n").some((line) => line.trim() === LOADER_END)) throw new Error("The loader cannot be embedded.");
  return [
    "#!/bin/bash",
    "set -euo pipefail",
    "export DEBIAN_FRONTEND=noninteractive",
    "APT='apt-get -o DPkg::Lock::Timeout=600 -y -q'",
    "say() { printf 'accordagents: %s\\n' \"$*\"; }",
    "exec </dev/null",
    "say 'Installing system packages.'",
    // storage.ts shells out to the sqlite3 CLI; Xvfb gives Electron QA a display.
    "need=''; for p in git rsync build-essential curl ca-certificates gnupg sqlite3 cloud-guest-utils xvfb; do dpkg -s $p >/dev/null 2>&1 || need=\"$need $p\"; done",
    "if [ -n \"$need\" ]; then $APT update >/dev/null && $APT install $need >/dev/null; fi",
    ...nodeSourceInstallLines(),
    "command -v codex >/dev/null 2>&1 || npm install -g --no-audit --no-fund @openai/codex >/dev/null",
    "ARCH=$(dpkg --print-architecture)",
    "if ! command -v gh >/dev/null 2>&1; then",
    "  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg && chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg",
    "  echo \"deb [arch=$ARCH signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main\" > /etc/apt/sources.list.d/github-cli.list",
    "  $APT update >/dev/null && $APT install gh >/dev/null",
    "fi",
    // Google ships Chrome for amd64 only; on arm64 the machine's own checks
    // say what is missing.
    "if [ \"$ARCH\" = amd64 ] && ! command -v google-chrome >/dev/null 2>&1; then",
    "  tmp=$(mktemp -d) && curl -fsSL -o \"$tmp/chrome.deb\" https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb && $APT install \"$tmp/chrome.deb\" >/dev/null && rm -rf \"$tmp\"",
    "fi",
    // Codex's sandbox needs unprivileged user namespaces (Ubuntu 24.04 limits them).
    "sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 >/dev/null 2>&1 && echo kernel.apparmor_restrict_unprivileged_userns=0 > /etc/sysctl.d/99-accordagents-userns.conf || true",
    `install -d -m 755 ${dirname(MACHINE_LOADER_PATH)}`,
    `cat > ${MACHINE_LOADER_PATH}.new <<'${LOADER_END}'`,
    loader.replace(/\n?$/, ""),
    LOADER_END,
    `chmod 644 ${MACHINE_LOADER_PATH}.new && mv -f ${MACHINE_LOADER_PATH}.new ${MACHINE_LOADER_PATH}`,
    "say 'Ready for the loader.'",
    ""
  ].join("\n");
}

function dirname(file: string): string {
  return file.slice(0, file.lastIndexOf("/"));
}
