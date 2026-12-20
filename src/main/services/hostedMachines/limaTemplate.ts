import { shellQuotePosix } from "../../../shared/shellQuote";
import { MACHINE_BOOTSTRAP_PATH, MACHINE_LOADER_PATH, machineBootstrapScript } from "../machineBootstrap";
import { HOSTED_JOINED_PATH, HOSTED_STATE_UNIT, LOADER_ENCRYPTING_LINE, LOADER_RESTARTING_EXIT_CODE, LOADER_TOOLS_LINE } from "../machineDiskScripts";
import { HOSTED_IMAGE } from "./hostLayout";

/**
 * One machine's Lima settings (plan «Виртуалки на Mac»; agreement «Аккорд:
 * изолированные окружения на общем Mac Studio»): Apple's virtualization,
 * Lima's plain mode, no folder of this Mac shared, no port forwarded, the
 * Mac's loopback closed, the pinned image. Nothing in them is secret: the
 * Server link reaches the machine's memory later, on stdin (hostScripts.ts,
 * `link`).
 *
 * At its first boot the machine writes its setup and starts it: a unit that
 * waits for the link, installs what a machine needs, runs the loader with
 * the link on stdin and says each step on its console (/dev/hvc0), the only
 * thing this Mac reads from it. The loader encrypts its disk, sets the
 * machine up inside it and restarts it from there, closed to this Mac
 * (src/machine/diskEncryption.ts).
 */
export interface HostedVmSpec {
  name: string;
  memoryGiB: number;
  cpus: number;
  diskGiB: number;
}

const END = "ACCORDAGENTS_FILE_END";
const DIR = "/usr/local/lib/accordagents";
const SAY = `${DIR}/say`;
const USAGE = `${DIR}/usage`;
const JOIN = `${DIR}/hosted-join.sh`;
const BOOTSTRAP = MACHINE_BOOTSTRAP_PATH;
const LINK = "/run/accordagents/join.line";
const JOINED = HOSTED_JOINED_PATH;
const SETUP_LOG = "/var/log/accordagents-setup.log";
const JOIN_UNIT = "accordagents-hosted-join";
const USAGE_UNIT = "accordagents-usage";
const STATE_UNIT = HOSTED_STATE_UNIT;

/** The line the loader says when it starts joining (src/machine/loader.ts). */
export const LOADER_JOINING_LINE = "Joining its owner's server.";

export function hostedLimaYaml(spec: HostedVmSpec, loader: string): string {
  const name = cleanName(spec.name);
  const provision = hostedProvisionScript(name, loader);
  return [
    "# An AccordAgents machine. Written by AccordAgents; change its size from AccordAgents.",
    "vmType: vz",
    "os: Linux",
    "arch: aarch64",
    "plain: true",
    "images:",
    `- location: ${JSON.stringify(HOSTED_IMAGE.location)}`,
    "  arch: aarch64",
    `  digest: ${JSON.stringify(HOSTED_IMAGE.digest)}`,
    `cpus: ${int(spec.cpus)}`,
    `memory: ${int(spec.memoryGiB)}GiB`,
    `disk: ${int(spec.diskGiB)}GiB`,
    "mounts: []",
    "portForwards: []",
    "propagateProxyEnv: false",
    "timezone: UTC",
    "networkOpts:",
    "  hostLoopback: false",
    "ssh:",
    "  loadDotSSHPubKeys: false",
    "  forwardAgent: false",
    "  forwardX11: false",
    "user:",
    "  name: lima",
    "  comment: Lima",
    "  uid: 1500",
    "video:",
    "  display: none",
    "provision:",
    // Its root stays the image's size: the rest of the disk becomes the
    // encrypted root (agreement on disk encryption, §5.1).
    "- mode: boot",
    "  script: |",
    "    [ -e /etc/growroot-disabled ] || touch /etc/growroot-disabled",
    "- mode: system",
    "  script: |",
    ...provision.replace(/\n$/, "").split("\n").map((line) => line ? `    ${line}` : ""),
    ""
  ].join("\n");
}

function int(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 100_000) throw new Error(`Not a size: ${value}`);
  return value;
}

/** What the admin typed, as one short line. */
export function cleanName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Machine";
}

/** Run by Lima as root at every boot: the first one writes the setup and
 *  starts it; later ones find it written. */
export function hostedProvisionScript(name: string, loader: string): string {
  const bootstrap = machineBootstrapScript(loader).replace(/\n$/, "");
  if (bootstrap.split("\n").some((line) => line.trim() === END)) throw new Error("The bootstrap cannot be embedded.");
  return [
    "#!/bin/bash",
    "set -euo pipefail",
    // While it is made, its open system installs nothing by itself: a kernel
    // installed there would land on the /boot its encrypted system boots
    // from (agreement on disk encryption, §11). Only for this boot: the
    // encrypted system, a copy without /run, updates as usual.
    "systemctl stop apt-daily.timer apt-daily-upgrade.timer >/dev/null 2>&1 || true",
    "systemctl mask --runtime apt-daily.timer apt-daily-upgrade.timer >/dev/null 2>&1 || true",
    `if [ -e ${DIR}/hosted-join.sh ]; then exit 0; fi`,
    `install -d -m 755 ${DIR}`,
    "install -d -m 700 /var/lib/accordagents",
    `cat > ${BOOTSTRAP} <<'${END}'`,
    bootstrap,
    END,
    // Its console is the only thing this Mac reads from it: what it says
    // there is short, one line each, and never secret.
    `cat > ${SAY} <<'${END}'`,
    "#!/bin/sh",
    "kind=$1; shift",
    // From a fresh line: the console also has the login prompt, which ends without one.
    "printf '\\naccordagents-%s %s\\n' \"$kind\" \"$(printf '%s' \"$*\" | tr -d '\\000-\\037' | cut -c1-300)\" > /dev/hvc0 2>/dev/null || true",
    END,
    `chmod 755 ${SAY}`,
    `cat > ${USAGE} <<'${END}'`,
    "#!/bin/sh",
    "memory=$(awk '/^MemTotal/{t=$2} /^MemAvailable/{a=$2} END{printf \"%d\", (t-a)*1024}' /proc/meminfo)",
    "disk=$(df -B1 --output=used / | tail -n 1 | tr -d ' ')",
    `${SAY} usage "memory=$memory disk=$disk"`,
    END,
    `chmod 755 ${USAGE}`,
    `cat > ${JOIN} <<'${END}'`,
    hostedJoinScript(name),
    END,
    `chmod 755 ${JOIN}`,
    `cat > /etc/systemd/system/${JOIN_UNIT}.service <<'${END}'`,
    "[Unit]",
    "Description=AccordAgents machine setup",
    "Wants=network-online.target",
    "After=network-online.target",
    `ConditionPathExists=!${JOINED}`,
    "[Service]",
    "Type=simple",
    `ExecStart=${JOIN}`,
    // 2: refused for good (the loader says why); anything else is tried again.
    "Restart=on-failure",
    "RestartSec=30",
    "RestartPreventExitStatus=2",
    "[Install]",
    "WantedBy=multi-user.target",
    END,
    // What it uses, so the admin's size is never set below it (mockup A7).
    `cat > /etc/systemd/system/${USAGE_UNIT}.service <<'${END}'`,
    "[Unit]",
    "Description=AccordAgents machine usage on the console",
    "[Service]",
    "Type=oneshot",
    `ExecStart=${USAGE}`,
    END,
    `cat > /etc/systemd/system/${USAGE_UNIT}.timer <<'${END}'`,
    "[Unit]",
    "Description=AccordAgents machine usage on the console",
    "[Timer]",
    "OnBootSec=1min",
    "OnUnitActiveSec=5min",
    "[Install]",
    "WantedBy=timers.target",
    END,
    // After a restart its console starts empty: a machine that joined says so again.
    `cat > /etc/systemd/system/${STATE_UNIT}.service <<'${END}'`,
    "[Unit]",
    "Description=AccordAgents machine state on the console",
    "After=multi-user.target",
    `ConditionPathExists=${JOINED}`,
    "[Service]",
    "Type=oneshot",
    `ExecStart=${SAY} state ready`,
    "[Install]",
    "WantedBy=multi-user.target",
    END,
    "systemctl daemon-reload",
    `systemctl enable ${STATE_UNIT}.service >/dev/null 2>&1`,
    `systemctl enable --now ${USAGE_UNIT}.timer >/dev/null 2>&1`,
    `systemctl enable ${JOIN_UNIT}.service >/dev/null 2>&1`,
    // Not waited for: Lima's boot is still running.
    `systemctl start --no-block ${JOIN_UNIT}.service`,
    ""
  ].join("\n");
}

/** The setup unit: waits for the Server link in memory, installs what a
 *  machine needs, then the loader joins the link's server. */
function hostedJoinScript(name: string): string {
  return [
    "#!/bin/bash",
    "set -uo pipefail",
    `say() { ${SAY} "$@"; }`,
    `if [ ! -s ${LINK} ]; then`,
    "  say state waiting-link",
    `  until [ -s ${LINK} ]; do sleep 2; done`,
    "fi",
    // Node first, on the open root: what encrypts the disk runs on it.
    "say step prepare",
    // Only its own progress lines go to the console; the installers' output
    // stays in the machine's log, and its last line says why one stopped.
    `LOG=${SETUP_LOG}`,
    "touch \"$LOG\" && chmod 600 \"$LOG\"",
    // Node alone on the image's small open root: the rest goes onto the
    // encrypted disk (src/machine/diskEncryption.ts).
    `/bin/bash ${BOOTSTRAP} node 2>&1 | while IFS= read -r line; do echo "$line" >> "$LOG"; case "$line" in "accordagents: "*) say say "\${line#accordagents: }";; esac; done`,
    "code=${PIPESTATUS[0]}",
    "if [ \"$code\" -ne 0 ]; then say state failed \"The system packages did not install: $(tail -n 1 \"$LOG\")\"; exit 1; fi",
    `node ${MACHINE_LOADER_PATH} --encrypt --user ubuntu --name ${shellQuotePosix(name)} < ${LINK} 2>&1 | while IFS= read -r line; do`,
    "  echo \"$line\" >> \"$LOG\"",
    "  case \"$line\" in \"accordagents: \"*) ;; *) continue;; esac",
    "  text=\"${line#accordagents: }\"",
    `  if [ "$text" = ${shellQuotePosix(LOADER_ENCRYPTING_LINE)} ]; then say step encrypt; fi`,
    `  if [ "$text" = ${shellQuotePosix(LOADER_TOOLS_LINE)} ]; then say step program; fi`,
    `  if [ "$text" = ${shellQuotePosix(LOADER_JOINING_LINE)} ]; then say step connect; fi`,
    "  say say \"$text\"",
    "done",
    "code=${PIPESTATUS[0]}",
    // Set up in its encrypted disk: it restarts from there.
    `if [ "$code" -eq ${LOADER_RESTARTING_EXIT_CODE} ]; then exit 0; fi`,
    // Set up, or refused for good (2): the link is of no more use.
    `if [ "$code" -eq 0 ]; then rm -f ${LINK}; touch ${JOINED}; say state ready; exit 0; fi`,
    `if [ "$code" -eq 2 ]; then rm -f ${LINK}; say state refused; exit 2; fi`,
    "say state failed \"The setup stopped ($(tail -n 1 \"$LOG\")); it starts again in 30 seconds.\"",
    "exit 1"
  ].join("\n");
}
