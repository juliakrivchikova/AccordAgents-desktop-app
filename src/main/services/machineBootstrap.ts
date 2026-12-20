import { gzipSync } from "node:zlib";
import type { MachineAwsJoinParams } from "../../shared/machineJoin";
import { shellQuotePosix } from "../../shared/shellQuote";
import { nodeSourceInstallLines } from "./nodeSourceInstall";

/** Where the bootstrap leaves the loader on the machine. */
export const MACHINE_LOADER_PATH = "/usr/local/lib/accordagents/loader.cjs";

/** Where a machine keeps its bootstrap, to run it again. */
export const MACHINE_BOOTSTRAP_PATH = "/usr/local/lib/accordagents/bootstrap.sh";

const LOADER_END = "ACCORDAGENTS_LOADER_END";

/**
 * The first thing a new Linux machine runs as root (agreement «единый
 * механизм обслуживания машин через сервер», 2.2): the system packages and
 * Node a machine needs, the same as the AWS machines' start-up installed so
 * far, then the loader (`src/machine/loader.ts`) written where it is run
 * from. Nothing in it is secret: a Server link reaches the loader on stdin.
 * Run again, it does only what is missing.
 *
 * Run as `bootstrap.sh node`, it installs Node alone: a virtual machine runs
 * its loader on the image's small open root, and everything else goes onto
 * its encrypted disk (agreement on disk encryption, §5.3; the loader runs
 * the whole bootstrap there).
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
    "ONLY=${1:-}",
    "say 'Installing system packages.'",
    // A setup cut short in the middle of dpkg (a reboot) is finished first:
    // apt refuses to run until it is (AWS QA 2026-12-18). The lock may be
    // another apt's for a while.
    "for _ in $(seq 1 60); do dpkg --configure -a >/dev/null 2>&1 && break; sleep 10; done",
    "if [ \"$ONLY\" = node ]; then",
    ...nodeSourceInstallLines().map((line) => `  ${line}`),
    "  $APT clean",
    "else",
    // storage.ts shells out to the sqlite3 CLI; Xvfb gives Electron QA a display.
    "need=''; for p in git rsync build-essential curl ca-certificates gnupg sqlite3 cloud-guest-utils xvfb; do dpkg-query -W -f='${Status}' $p 2>/dev/null | grep -q 'ok installed' || need=\"$need $p\"; done",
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
    "fi",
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

/** AWS takes at most this much start-up data, before base64. */
export const AWS_USER_DATA_MAX_BYTES = 16 * 1024;
const JOIN_LINE = "/var/lib/accordagents/join.line";
const JOIN_BOOTSTRAP = MACHINE_BOOTSTRAP_PATH;
const JOIN_SCRIPT = "/usr/local/lib/accordagents/join.sh";
const JOIN_UNIT = "accordagents-join.service";
const JOIN_END = "ACCORDAGENTS_JOIN_END";
const BOOTSTRAP_END = "ACCORDAGENTS_BOOTSTRAP_END";

/** The unit that sets up another computer's environment from the instance's
 *  tags (machineEnvTags.ts, the User 2026-12-18). */
export const MACHINE_ENVS_UNIT = "accordagents-envs";

/** Its service and timer: the loader, every minute, once it is in place. A
 *  new AWS machine gets them at its first boot; an instance set up over SSH
 *  by an earlier version gets them with its one-time move (`--take-watchdog
 *  --aws-environments`, agreement «единый механизм…», 2.9). */
export function machineEnvsUnits(user: string): { service: string; timer: string } {
  return {
    service: [
      "[Unit]",
      "Description=AccordAgents environments from the instance's tags",
      "Wants=network-online.target",
      "After=network-online.target",
      `ConditionPathExists=${MACHINE_LOADER_PATH}`,
      "[Service]",
      "Type=oneshot",
      `ExecStart=/usr/bin/env node ${MACHINE_LOADER_PATH} --user ${shellQuotePosix(user)} --from-tags`,
      ""
    ].join("\n"),
    timer: [
      "[Unit]",
      "Description=AccordAgents environments from the instance's tags",
      "[Timer]",
      "OnBootSec=1min",
      "OnUnitInactiveSec=1min",
      "[Install]",
      "WantedBy=timers.target",
      ""
    ].join("\n")
  };
}

/**
 * What a new AWS instance runs as root at its first boot (agreement «единый
 * механизм обслуживания машин через сервер», 2.2, «AWS — без секрета в
 * UserData»): it only writes the bootstrap, the owner's start-up line (in a
 * file only root reads) and a setup unit, and starts the unit. The unit runs
 * the bootstrap, then the loader with the line on stdin, until the machine is
 * set up; once it succeeds the line is removed. cloud-init runs start-up data
 * once per instance, even when a reboot cut it short, so nothing slow runs in
 * it: a machine rebooted in the middle of its packages goes on from the unit
 * (AWS QA 2026-12-18). Gzipped: cloud-init unpacks it, and AWS takes at most
 * 16 KB.
 */
export function machineAwsUserData(input: { loader: string; params: MachineAwsJoinParams; name: string; user?: string }): Buffer {
  const line = JSON.stringify(input.params);
  if (line.includes("\n") || line === JOIN_END) throw new Error("The start-up line cannot be embedded.");
  const bootstrap = machineBootstrapScript(input.loader).replace(/\n$/, "");
  if (bootstrap.split("\n").some((row) => row.trim() === BOOTSTRAP_END)) throw new Error("The bootstrap cannot be embedded.");
  const user = input.user ?? "ubuntu";
  const envs = machineEnvsUnits(user);
  const script = [
    "#!/bin/bash",
    "set -euo pipefail",
    "install -d -m 755 /usr/local/lib/accordagents",
    "install -d -m 700 /var/lib/accordagents",
    `cat > ${JOIN_BOOTSTRAP} <<'${BOOTSTRAP_END}'`,
    bootstrap,
    BOOTSTRAP_END,
    `umask 077; cat > ${JOIN_LINE} <<'${JOIN_END}'`,
    line,
    JOIN_END,
    "umask 022",
    `cat > ${JOIN_SCRIPT} <<'${JOIN_END}'`,
    "#!/bin/sh",
    "set -e",
    `/bin/bash ${JOIN_BOOTSTRAP}`,
    `code=0; node ${MACHINE_LOADER_PATH} --user ${shellQuotePosix(user)} --name ${shellQuotePosix(input.name)} < ${JOIN_LINE} || code=$?`,
    // Set up, or refused for good (2): the line is of no more use, and the
    // unit does not run again at the next boot.
    `if [ $code -eq 0 ] || [ $code -eq 2 ]; then rm -f ${JOIN_LINE}; fi`,
    "exit $code",
    JOIN_END,
    `chmod 755 ${JOIN_SCRIPT}`,
    `cat > /etc/systemd/system/${JOIN_UNIT} <<'${JOIN_END}'`,
    "[Unit]",
    "Description=AccordAgents machine setup",
    "Wants=network-online.target",
    "After=network-online.target",
    `ConditionPathExists=${JOIN_LINE}`,
    "[Service]",
    "Type=oneshot",
    `ExecStart=${JOIN_SCRIPT}`,
    // 2: refused for good (the loader says why); anything else is tried again.
    "Restart=on-failure",
    "RestartSec=60",
    "RestartPreventExitStatus=2",
    "[Install]",
    "WantedBy=multi-user.target",
    JOIN_END,
    // Another computer's environment comes in the instance's tags
    // (machineEnvTags.ts): read every minute once the loader is in place.
    `cat > /etc/systemd/system/${MACHINE_ENVS_UNIT}.service <<'${JOIN_END}'`,
    envs.service.replace(/\n$/, ""),
    JOIN_END,
    `cat > /etc/systemd/system/${MACHINE_ENVS_UNIT}.timer <<'${JOIN_END}'`,
    envs.timer.replace(/\n$/, ""),
    JOIN_END,
    "systemctl daemon-reload",
    `systemctl enable --now ${MACHINE_ENVS_UNIT}.timer >/dev/null 2>&1`,
    `systemctl enable ${JOIN_UNIT} >/dev/null 2>&1`,
    // Not waited for: cloud-init's own start-up is still running.
    `systemctl start --no-block ${JOIN_UNIT}`,
    "echo 'accordagents: Setting up the machine (journalctl -u accordagents-join).'",
    ""
  ].join("\n");
  const data = gzipSync(Buffer.from(script, "utf8"), { level: 9 });
  if (data.length > AWS_USER_DATA_MAX_BYTES) throw new Error(`The machine's start-up data is ${data.length} bytes; AWS takes at most ${AWS_USER_DATA_MAX_BYTES}.`);
  return data;
}
