import {
  MACHINE_PROGRAM_ARCHIVES_DIR, MACHINE_PROGRAM_CONFIRM_AFTER_MS, MACHINE_PROGRAM_DIR, MACHINE_PROGRAM_ROLLED_BACK_FILE,
  MACHINE_PROGRAM_SERVER_FILE, MACHINE_PROGRAM_STARTS_FILE, MACHINE_PROGRAM_SUMS_DIR, MACHINE_PROGRAM_SWITCH_FAILED_FILE,
  MACHINE_PROGRAM_TRIAL_FILE, MACHINE_PROGRAM_TRIAL_MS, MACHINE_PROGRAM_TRIAL_STARTS, MACHINE_PROGRAM_UPDATE_FILE
} from "../../shared/machineProgram";
import { MACHINE_ROOT_HELPER_PATH } from "./machineRootHelper";

/**
 * The machine's watchdog (agreement «единый механизм обслуживания машин через
 * сервер», 2.6–2.7): a root shell script outside the releases, run before
 * every start of each environment's service and every minute on a timer.
 *
 * - It switches to a release the program staged and asked for, after copying
 *   the program's state, and puts the new release on trial.
 * - It swaps a release on trial back, with that copy, when it failed to
 *   start three times or has not confirmed in ten minutes. A server it cannot
 *   reach proves nothing: then it waits.
 * - It repairs a program that does not start and has nothing to swap back:
 *   Node first, then the release confirmed last, from the archive the machine
 *   kept or from its server (never one that was swapped back).
 * - When that did not help either, it restarts the machine, at most once in
 *   six hours, only when no environment on it is busy, and an encrypted VM
 *   only while its server answers (it needs it, and its owner, to unlock).
 * - It installs the root helper of the release that runs, and itself from a
 *   confirmed release that has a newer one.
 *
 * Everything in the user's folders is done as that user; root only installs
 * the helper and itself, reads the service's log, repairs Node and restarts.
 * It never fails a start: whatever it could not do, it says in the log.
 */

/** Raised when the script changes; a watchdog installs a newer one only. */
export const MACHINE_WATCHDOG_VERSION = 1;
export const MACHINE_WATCHDOG_PATH = "/usr/local/libexec/accordagents-watchdog";
/** One file per environment: what the watchdog needs to look after it. */
export const MACHINE_WATCHDOG_CONFIG_DIR = "/etc/accordagents/watchdog.d";
/** Its own state, root's (beside the encrypted VM's kernel trial). */
export const MACHINE_WATCHDOG_STATE_DIR = "/var/lib/accordagents/watchdog";
/** Its timer and the service the timer starts. */
export const MACHINE_WATCHDOG_UNIT = "accordagents-watchdog";
/** In each release, written when it is built: what the watchdog installs. */
export const MACHINE_RELEASE_ROOT_HELPER_FILE = "root-helper.sh";
export const MACHINE_RELEASE_WATCHDOG_FILE = "watchdog.sh";

/** A failed program is restarted by the machine at most this often. */
const REBOOT_EVERY_SECONDS = 6 * 3600;
/** A repair is tried again no sooner than this. */
const REPAIR_EVERY_SECONDS = 3600;
/** The server has to answer this long before a missing confirmation counts. */
const SERVER_SETTLED_SECONDS = 300;
/** Free room the copy of the state leaves on the disk. */
const SNAPSHOT_RESERVE_KB = 256 * 1024;

export interface MachineWatchdogConfig {
  service: string;
  user: string;
  installRoot: string;
  userDataDir: string;
  enrollmentPath: string;
  nodePath: string;
  /** A VM whose disk its owner's server unlocks. */
  encrypted: boolean;
}

/** The environment's file in MACHINE_WATCHDOG_CONFIG_DIR. Every value is
 *  checked when it is read; none can hold a quote or a space. */
export function machineWatchdogConfig(config: MachineWatchdogConfig): string {
  for (const value of [config.service, config.user, config.installRoot, config.userDataDir, config.enrollmentPath, config.nodePath]) {
    if (!/^[A-Za-z0-9._/+@-]+$/.test(value)) throw new Error(`The watchdog cannot keep this value: ${value}`);
  }
  return [
    `SERVICE=${config.service}`,
    `MACHINE_USER=${config.user}`,
    `INSTALL_ROOT=${config.installRoot}`,
    `USER_DATA=${config.userDataDir}`,
    `ENROLLMENT=${config.enrollmentPath}`,
    `NODE=${config.nodePath}`,
    `ENCRYPTED=${config.encrypted ? 1 : 0}`,
    ""
  ].join("\n");
}

/** The timer and the service it starts. */
export function machineWatchdogUnits(): { timer: string; service: string } {
  return {
    timer: [
      "[Unit]",
      "Description=AccordAgents machine watchdog",
      "",
      "[Timer]",
      "OnBootSec=2min",
      "OnUnitActiveSec=1min",
      "AccuracySec=10s",
      "",
      "[Install]",
      "WantedBy=timers.target",
      ""
    ].join("\n"),
    service: [
      "[Unit]",
      "Description=AccordAgents machine watchdog",
      "",
      "[Service]",
      "Type=oneshot",
      `ExecStart=${MACHINE_WATCHDOG_PATH} tick`,
      // A repair installs Node and a release: minutes, not seconds.
      "TimeoutStartSec=30min",
      ""
    ].join("\n")
  };
}

/** The line that runs it before each start of an environment's service. */
export function machineWatchdogStartLine(service: string): string {
  // "-": a watchdog that failed never keeps the program from starting;
  // "+": it runs as root, the program as its user.
  return `ExecStartPre=-+${MACHINE_WATCHDOG_PATH} start ${service}`;
}

export function machineWatchdogScript(): string {
  const program = MACHINE_PROGRAM_DIR;
  return `#!/bin/bash
# accordagents-watchdog-version: ${MACHINE_WATCHDOG_VERSION}
# AccordAgents machine watchdog: switches, swaps back and repairs the machine
# program of each environment (agreement «единый механизм…», 2.6-2.7).
set -u
# Started before its service (ExecStartPre), it has the service's environment,
# and then its own processes would look like the program's (own_processes).
if [ -n "\${ACCORDAGENTS_USER_DATA_DIR+x}" ]; then exec env -u ACCORDAGENTS_USER_DATA_DIR /bin/bash "$0" "$@"; fi
umask 022
export DEBIAN_FRONTEND=noninteractive
CONFIG_DIR="\${ACCORDAGENTS_WATCHDOG_CONFIG_DIR:-${MACHINE_WATCHDOG_CONFIG_DIR}}"
STATE_ROOT="\${ACCORDAGENTS_WATCHDOG_STATE:-${MACHINE_WATCHDOG_STATE_DIR}}"
# What holds only until the machine restarts (since when its server answers).
RUN_ROOT="\${ACCORDAGENTS_WATCHDOG_RUN:-/run/accordagents-watchdog}"
HELPER="\${ACCORDAGENTS_HELPER_PATH:-${MACHINE_ROOT_HELPER_PATH}}"
SELF="\${ACCORDAGENTS_WATCHDOG_PATH:-${MACHINE_WATCHDOG_PATH}}"
PROC="\${ACCORDAGENTS_WATCHDOG_PROC:-/proc}"
TRIAL_SECONDS=${Math.round(MACHINE_PROGRAM_TRIAL_MS / 1000)}
TRIAL_STARTS=${MACHINE_PROGRAM_TRIAL_STARTS}
CONFIRM_SECONDS=${Math.round(MACHINE_PROGRAM_CONFIRM_AFTER_MS / 1000)}
SERVER_SETTLED_SECONDS=${SERVER_SETTLED_SECONDS}
REPAIR_EVERY_SECONDS=${REPAIR_EVERY_SECONDS}
REBOOT_EVERY_SECONDS=${REBOOT_EVERY_SECONDS}
SNAPSHOT_RESERVE_KB=${SNAPSHOT_RESERVE_KB}
STATE_FILES="settings.json script-secrets.json plugin-mirror.json"
STATE_DIRS="scripts"
STATE_DBS="accordagents.sqlite3 native-processes.sqlite3"
: "$CONFIRM_SECONDS"

now() { if [ -n "\${ACCORDAGENTS_WATCHDOG_NOW:-}" ]; then echo "$ACCORDAGENTS_WATCHDOG_NOW"; else date +%s; fi; }
say() { echo "accordagents-watchdog[\${SERVICE:-}]: $*" >&2; }
as_user() { runuser -u "$MACHINE_USER" -- "$@"; }
# A flat JSON value this script or the program wrote: a string or a number.
json_get() { [ -f "$1" ] && sed -n "s/.*\\"$2\\":\\"\\{0,1\\}\\([^\\",}]*\\)\\"\\{0,1\\}.*/\\1/p" "$1" | head -1; }
json_text() {
  printf '%s' "$1" | tr '\\011' ' ' | tr -d '\\000-\\010\\013-\\037' | tail -c 4000 \\
    | sed -e 's/\\\\/\\\\\\\\/g' -e 's/"/\\\\"/g' | awk '{ if (NR > 1) printf "\\\\n"; printf "%s", $0 }'
}
write_user() { # file content: written whole, as the program's user
  printf '%s\\n' "$2" | as_user tee "$1.new" >/dev/null && as_user mv -f "$1.new" "$1"
}
valid_release() { case "$1" in ""|*[!0-9A-Za-z.+-]*|.*) return 1 ;; esac; return 0; }
number_or_zero() { case "$1" in ""|*[!0-9]*) echo 0 ;; *) echo "$1" ;; esac; }

load() { # the environment's file
  SERVICE=""; MACHINE_USER=""; INSTALL_ROOT=""; USER_DATA=""; ENROLLMENT=""; NODE=""; ENCRYPTED=0
  local key value
  while IFS='=' read -r key value; do
    case "$value" in *[!A-Za-z0-9._/+@-]*) say "ignoring $key in $1"; continue ;; esac
    case "$key" in
      SERVICE) SERVICE="$value" ;; MACHINE_USER) MACHINE_USER="$value" ;; INSTALL_ROOT) INSTALL_ROOT="$value" ;;
      USER_DATA) USER_DATA="$value" ;; ENROLLMENT) ENROLLMENT="$value" ;; NODE) NODE="$value" ;; ENCRYPTED) ENCRYPTED="$value" ;;
    esac
  done < "$1"
  [ -n "$SERVICE" ] && [ -n "$MACHINE_USER" ] && [ -n "$INSTALL_ROOT" ] && [ -n "$USER_DATA" ] && [ -n "$NODE" ] || return 1
  P="$INSTALL_ROOT/${program}"; R="$INSTALL_ROOT/releases"; S="$STATE_ROOT/$SERVICE"; U="$RUN_ROOT/$SERVICE"
  mkdir -p "$S" "$U" && chmod 700 "$S" "$U"
  [ -d "$P" ] || as_user mkdir -p "$P"
}

current_release() { basename "$(readlink "$INSTALL_ROOT/current" 2>/dev/null)" 2>/dev/null; }
switch_to() {
  valid_release "$1" && [ -f "$R/$1/accordagents-machine.cjs" ] || return 1
  as_user ln -sfn "$R/$1" "$INSTALL_ROOT/current.pending" && as_user mv -Tf "$INSTALL_ROOT/current.pending" "$INSTALL_ROOT/current"
}
release_whole() { # its files as they were checked when it was staged, and its packages
  valid_release "$1" && [ -f "$R/$1/accordagents-machine.cjs" ] && [ -d "$R/$1/node_modules" ] || return 1
  [ -f "$P/${MACHINE_PROGRAM_SUMS_DIR}/$1.sha256" ] || return 0
  (cd "$R/$1" && sha256sum --quiet --status -c "$P/${MACHINE_PROGRAM_SUMS_DIR}/$1.sha256")
}
confirmed_release() { json_get "$INSTALL_ROOT/install-state.json" release; }
service_log() { journalctl -u "$SERVICE.service" -n 40 --no-pager -o cat 2>/dev/null | tail -c 4000; }

server_probe() { # whether the server answers now, and since when (in $S)
  local url; url=$(head -1 "$P/${MACHINE_PROGRAM_SERVER_FILE}" 2>/dev/null)
  case "$url" in http://*|https://*) ;; *) rm -f "$U/server-up-since"; return 1 ;; esac
  case "$url" in *[!A-Za-z0-9.:/_-]*) rm -f "$U/server-up-since"; return 1 ;; esac
  if curl -ksf -m 10 -o /dev/null "$url/v1/health"; then
    [ -f "$U/server-up-since" ] || now > "$U/server-up-since"
    return 0
  fi
  rm -f "$U/server-up-since"
  return 1
}
server_settled() {
  server_probe || return 1
  local since; since=$(number_or_zero "$(cat "$U/server-up-since" 2>/dev/null)")
  [ $(( $(now) - since )) -ge "$SERVER_SETTLED_SECONDS" ]
}

own_processes() { # pids of this environment's program and what it started
  local d pid line
  for d in "$PROC"/[0-9]*; do
    [ -d "$d" ] || continue
    pid=\${d##*/}
    [ "$pid" = "$$" ] || [ "$pid" = "\${BASHPID:-}" ] && continue
    line=$(tr '\\0' ' ' < "$d/cmdline" 2>/dev/null) || continue
    case "$line" in *"$INSTALL_ROOT/"*accordagents-machine.cjs*|*"$INSTALL_ROOT/"*nativeProcessSupervisor.cjs*) echo "$pid"; continue ;; esac
    if tr '\\0' '\\n' < "$d/environ" 2>/dev/null | grep -qxF "ACCORDAGENTS_USER_DATA_DIR=$USER_DATA"; then echo "$pid"; fi
  done
}

snapshot() { # the program's state, copied while nothing writes it
  local snap="$P/snapshot" need avail name
  need=$( (cd "$USER_DATA" && du -skc $STATE_DBS $STATE_FILES $STATE_DIRS 2>/dev/null) | tail -1 | awk '{ print $1 }')
  avail=$(df -Pk "$P" | awk 'NR == 2 { print $4 }')
  if [ $(( $(number_or_zero "$avail") - $(number_or_zero "$need") )) -lt "$SNAPSHOT_RESERVE_KB" ]; then
    SWITCH_FAILED="There is not enough free disk space to copy the machine's state first."
    return 1
  fi
  as_user rm -rf "$snap.partial" && as_user mkdir -p "$snap.partial" || return 1
  for name in $STATE_DBS; do
    [ -f "$USER_DATA/$name" ] || continue
    # The backup reads the database through its WAL: every committed write is in.
    as_user sqlite3 "$USER_DATA/$name" ".backup '$snap.partial/$name'" || { SWITCH_FAILED="The machine's database could not be copied."; return 1; }
  done
  for name in $STATE_FILES $STATE_DIRS; do
    [ -e "$USER_DATA/$name" ] || continue
    as_user cp -a "$USER_DATA/$name" "$snap.partial/$name" || { SWITCH_FAILED="The machine's state could not be copied."; return 1; }
  done
  sync
  as_user rm -rf "$snap" && as_user mv "$snap.partial" "$snap"
}

restore() { # the copy back; what was not there then is not there now
  local snap="$P/snapshot" name
  [ -d "$snap" ] || return 1
  for name in $STATE_DBS; do
    # The failed release's WAL never reaches the copy.
    as_user rm -f "$USER_DATA/$name-wal" "$USER_DATA/$name-shm" "$USER_DATA/$name-journal"
    if [ -f "$snap/$name" ]; then
      as_user cp "$snap/$name" "$USER_DATA/$name.restoring" && as_user mv -f "$USER_DATA/$name.restoring" "$USER_DATA/$name" || return 1
    else
      as_user rm -f "$USER_DATA/$name"
    fi
  done
  for name in $STATE_FILES $STATE_DIRS; do
    as_user rm -rf "$USER_DATA/$name.restoring"
    if [ -e "$snap/$name" ]; then
      as_user cp -a "$snap/$name" "$USER_DATA/$name.restoring" && as_user rm -rf "$USER_DATA/$name" \\
        && as_user mv "$USER_DATA/$name.restoring" "$USER_DATA/$name" || return 1
    else
      as_user rm -rf "$USER_DATA/$name"
    fi
  done
  sync
}

helper_version() { sed -n 's/^# accordagents-helper-version: \\([0-9]*\\)$/\\1/p' "$1" 2>/dev/null | head -1; }
# Whether the program's user may already run anything as root without a
# password. Its release folder is the user's to change, so what it holds runs
# as root only where that gives the user (its members) nothing new: their
# rights stay as they are (agreement «единый механизм…», 2.1).
user_has_root() {
  sudo -n -l -U "$MACHINE_USER" 2>/dev/null | grep -Eq '^[[:space:]]*\\(ALL( ?: ?ALL)?\\)[[:space:]]+NOPASSWD:[[:space:]]*ALL[[:space:]]*$'
}
install_helper_from() { # the root helper the release runs with, never an older one
  local source="$R/$1/${MACHINE_RELEASE_ROOT_HELPER_FILE}"
  [ -f "$source" ] && head -1 "$source" | grep -qx '#!/bin/bash' || return 0
  cmp -s "$source" "$HELPER" && return 0
  [ "$(number_or_zero "$(helper_version "$source")")" -ge "$(number_or_zero "$(helper_version "$HELPER")")" ] || return 0
  user_has_root || { say "keeping the root helper installed at setup: $MACHINE_USER cannot run commands as root, and $1 is its to change"; return 0; }
  [ -f "$HELPER" ] && cp -p "$HELPER" "$S/helper.before"
  install -m 0755 "$source" "$HELPER.new" && mv -f "$HELPER.new" "$HELPER" && say "installed the root helper of $1"
}
restore_helper() { # the helper from before a trial, if the trial's is still the one installed
  local trial_release="$1"
  [ -f "$S/helper.before" ] || return 0
  if cmp -s "$R/$trial_release/${MACHINE_RELEASE_ROOT_HELPER_FILE}" "$HELPER"; then
    install -m 0755 "$S/helper.before" "$HELPER.new" && mv -f "$HELPER.new" "$HELPER" && say "put back the root helper from before $trial_release"
  fi
  rm -f "$S/helper.before"
}

trial_file() { echo "$P/${MACHINE_PROGRAM_TRIAL_FILE}"; }
rolled_back_file() { echo "$P/${MACHINE_PROGRAM_ROLLED_BACK_FILE}"; }
trial_confirmed() { # the program confirmed the release on trial: the trial is over
  [ -n "$(json_get "$INSTALL_ROOT/install-state.json" confirmedAt)" ] && [ "$(confirmed_release)" = "$(json_get "$(trial_file)" release)" ]
}

rollback() { # reason: the trial's release swapped back, with the state copied before it
  local trial release digest version previous started
  trial=$(trial_file)
  release=$(json_get "$trial" release); digest=$(json_get "$trial" digest); version=$(json_get "$trial" version)
  previous=$(json_get "$trial" previousRelease); started=$(json_get "$trial" startedAt)
  if trial_confirmed; then as_user rm -f "$trial"; return 0; fi
  if [ -n "$(own_processes)" ]; then say "not swapping $release back yet: a process of it is still running"; return 1; fi
  # Said first: a rollback cut short is finished at the next start.
  if [ "$(json_get "$(rolled_back_file)" digest)" != "$digest" ] || [ "$(json_get "$(rolled_back_file)" startedAt)" != "$started" ]; then
    write_user "$(rolled_back_file)" "{\\"release\\":\\"$release\\",\\"version\\":\\"$version\\",\\"digest\\":\\"$digest\\",\\"startedAt\\":$(number_or_zero "$started"),\\"at\\":$(now),\\"reason\\":\\"$(json_text "$1")\\",\\"log\\":\\"$(json_text "$(service_log)")\\"}"
  fi
  finish_rollback
}
finish_rollback() {
  local trial release previous
  trial=$(trial_file)
  release=$(json_get "$trial" release); previous=$(json_get "$trial" previousRelease)
  restore || { say "the state of $release could not be put back; trying again at the next start"; return 1; }
  switch_to "$previous" || { say "cannot go back to $previous"; return 1; }
  restore_helper "$release"
  as_user rm -f "$trial" "$P/${MACHINE_PROGRAM_STARTS_FILE}"
  as_user rm -rf "$P/snapshot"
  say "swapped $release back to $previous"
}
rollback_pending() { # a rollback said and not finished
  local trial; trial=$(trial_file)
  [ -f "$trial" ] && [ -f "$(rolled_back_file)" ] \\
    && [ "$(json_get "$(rolled_back_file)" digest)" = "$(json_get "$trial" digest)" ] \\
    && [ "$(json_get "$(rolled_back_file)" startedAt)" = "$(json_get "$trial" startedAt)" ]
}

apply_update_request() { # the program staged a release and asked to run it
  local request="$P/${MACHINE_PROGRAM_UPDATE_FILE}" release version digest blob from fromVersion fromDigest failed
  [ -f "$request" ] || return 0
  release=$(json_get "$request" release); version=$(json_get "$request" version); digest=$(json_get "$request" digest)
  blob=$(json_get "$request" blobHash)
  from=$(current_release); fromVersion=$(json_get "$INSTALL_ROOT/install-state.json" version); fromDigest=$(json_get "$INSTALL_ROOT/install-state.json" digest)
  SWITCH_FAILED=""
  if [ "$release" = "$from" ]; then as_user rm -f "$request"; return 0; fi
  if ! release_whole "$release"; then
    SWITCH_FAILED="The release it downloaded is not whole."
  elif [ -n "$(own_processes)" ]; then
    say "not switching to $release yet: a process of $from is still running"; return 0
  elif snapshot; then
    write_user "$(trial_file)" "{\\"release\\":\\"$release\\",\\"version\\":\\"$version\\",\\"digest\\":\\"$digest\\",\\"blobHash\\":\\"$blob\\",\\"previousRelease\\":\\"$from\\",\\"previousVersion\\":\\"$fromVersion\\",\\"previousDigest\\":\\"$fromDigest\\",\\"startedAt\\":$(now),\\"starts\\":0}" || return 0
    switch_to "$release" || { as_user rm -f "$(trial_file)"; SWITCH_FAILED="The release it downloaded could not be made the one that runs."; }
  fi
  if [ -n "$SWITCH_FAILED" ]; then
    write_user "$P/${MACHINE_PROGRAM_SWITCH_FAILED_FILE}" "{\\"release\\":\\"$release\\",\\"version\\":\\"$version\\",\\"digest\\":\\"$digest\\",\\"at\\":$(now),\\"reason\\":\\"$(json_text "$SWITCH_FAILED")\\"}"
    as_user rm -rf "$P/snapshot.partial"
    say "not switching to $release: $SWITCH_FAILED"
  else
    say "switched from $from to $release, on trial"
  fi
  as_user rm -f "$request"
}

cmd_start() {
  load "$CONFIG_DIR/$1.env" || { echo "accordagents-watchdog: no watchdog file for $1" >&2; return 0; }
  exec 9>"$S/lock"; flock -w 900 9 || say "waiting for another watchdog step took too long; going on"
  local trial; trial=$(trial_file)
  if rollback_pending; then finish_rollback; fi
  if [ -f "$trial" ]; then
    local release; release=$(json_get "$trial" release)
    if trial_confirmed; then
      as_user rm -f "$trial"
    elif [ "$(current_release)" != "$release" ]; then
      switch_to "$release" || say "cannot switch to $release"
    fi
  fi
  [ -f "$trial" ] || apply_update_request
  if [ -f "$trial" ]; then
    local starts started
    starts=$(( $(number_or_zero "$(json_get "$trial" starts)") + 1 ))
    started=$(number_or_zero "$(json_get "$trial" startedAt)")
    write_user "$trial" "$(sed "s/\\"starts\\":[0-9]*/\\"starts\\":$starts/" "$trial")"
    if { [ "$starts" -gt "$TRIAL_STARTS" ] || [ $(( $(now) - started )) -ge "$TRIAL_SECONDS" ]; } && server_settled; then
      rollback "It did not start: it failed $(( starts - 1 )) times." || true
    fi
  else
    local count; count=$(( $(number_or_zero "$(cat "$P/${MACHINE_PROGRAM_STARTS_FILE}" 2>/dev/null)") + 1 ))
    write_user "$P/${MACHINE_PROGRAM_STARTS_FILE}" "$count"
  fi
  install_helper_from "$(current_release)"
  return 0
}

node_works() { "$NODE" -e 'process.exit(0)' >/dev/null 2>&1; }
repair_node() {
  node_works && return 0
  say "Node does not run; installing it again"
  timeout 900 apt-get install -y -qq --reinstall nodejs >/dev/null 2>&1 || timeout 900 apt-get install -y -qq nodejs >/dev/null 2>&1
  node_works
}
archive_of_confirmed() {
  local hash; hash=$(json_get "$INSTALL_ROOT/install-state.json" blobHash)
  case "$hash" in sha256:*) echo "$P/${MACHINE_PROGRAM_ARCHIVES_DIR}/\${hash#sha256:}.tar.gz" ;; esac
}
archive_intact() {
  local file="$1" hash; [ -f "$file" ] || return 1
  hash=$(sha256sum "$file" | awk '{ print $1 }')
  [ "$P/${MACHINE_PROGRAM_ARCHIVES_DIR}/$hash.tar.gz" = "$file" ]
}
fetch_confirmed() { # from the server, by the machine's own key, with any release that still runs
  local release
  for release in $(current_release) $(ls "$R" 2>/dev/null); do
    valid_release "$release" && [ -f "$R/$release/accordagents-machine.cjs" ] || continue
    if (cd "$INSTALL_ROOT" && as_user env HOME="$(getent passwd "$MACHINE_USER" | cut -d: -f6)" "$NODE" "$R/$release/accordagents-machine.cjs" \\
        --fetch-release --user-data "$USER_DATA" --enrollment "$ENROLLMENT") >/dev/null 2>&1; then
      return 0
    fi
  done
  return 1
}
reinstall_confirmed() { # step 3: the release confirmed last, whole again
  local release archive partial
  release=$(confirmed_release); archive=$(archive_of_confirmed)
  valid_release "$release" || { say "no confirmed release is known"; return 1; }
  if ! release_whole "$release"; then
    [ -n "$archive" ] || { say "the archive of $release is not known"; return 1; }
    archive_intact "$archive" || { as_user rm -f "$archive"; fetch_confirmed; } || { say "the archive of $release could not be had"; return 1; }
    archive_intact "$archive" || { say "the archive of $release is not what it should be"; return 1; }
    partial="$R/.$release.partial"
    as_user rm -rf "$partial" && as_user mkdir -p "$partial" && as_user tar -xzf "$archive" -C "$partial" --no-same-owner || return 1
    if [ -f "$P/${MACHINE_PROGRAM_SUMS_DIR}/$release.sha256" ]; then
      (cd "$partial" && sha256sum --quiet --status -c "$P/${MACHINE_PROGRAM_SUMS_DIR}/$release.sha256") || { say "$release did not unpack whole"; return 1; }
    fi
    as_user rm -rf "$R/$release" && as_user mv "$partial" "$R/$release" || return 1
  fi
  (cd "$R/$release" && as_user timeout 900 npm ci --omit=dev --no-audit --no-fund --loglevel=error >/dev/null 2>&1) || { say "the packages of $release did not install"; return 1; }
  [ "$(current_release)" = "$release" ] || switch_to "$release"
}

host_idle_for_reboot() { # committed under the host's lock, or not at all
  local release code
  for release in $(current_release) $(ls "$R" 2>/dev/null); do
    valid_release "$release" && [ -f "$R/$release/accordagents-machine.cjs" ] || continue
    (cd "$INSTALL_ROOT" && as_user "$NODE" "$R/$release/accordagents-machine.cjs" --host-reboot --user-data "$USER_DATA") >/dev/null 2>&1
    code=$?
    case "$code" in 0) return 0 ;; 3) say "not restarting the machine: another environment on it is busy"; return 1 ;; esac
  done
  say "not restarting the machine: whether it is busy cannot be told"
  return 1
}

step_four() { # the program did not come up after a repair: the machine restarts
  local last; last=$(number_or_zero "$(cat "$STATE_ROOT/rebooted-at" 2>/dev/null)")
  [ $(( $(now) - last )) -ge "$REBOOT_EVERY_SECONDS" ] || { say "not restarting the machine again so soon"; return 0; }
  if [ "$ENCRYPTED" = 1 ] && ! server_settled; then
    say "not restarting the machine: its server does not answer, and it unlocks its disk through it"; return 0
  fi
  host_idle_for_reboot || return 0
  now > "$STATE_ROOT/rebooted-at"
  say "the program did not start after a repair; restarting the machine"
  if [ -x "$HELPER" ]; then "$HELPER" reboot && return 0; fi
  systemctl reboot || rm -f /tmp/accordagents-host-power/stop-intent.json
}

tick_one() {
  load "$1" || return 0
  exec 9>"$S/lock"; flock -w 60 9 || return 0
  server_probe >/dev/null 2>&1 || true
  local trial; trial=$(trial_file)
  if rollback_pending; then
    systemctl stop "$SERVICE.service"; finish_rollback; flock -u 9; systemctl --no-block start "$SERVICE.service"; return 0
  fi
  if [ -f "$trial" ] && trial_confirmed; then as_user rm -f "$trial"; fi
  if [ -f "$trial" ]; then
    local started; started=$(number_or_zero "$(json_get "$trial" startedAt)")
    if [ $(( $(now) - started )) -ge "$TRIAL_SECONDS" ] && server_settled; then
      systemctl stop "$SERVICE.service"
      rollback "It did not confirm within $(( TRIAL_SECONDS / 60 )) minutes while its server answered." || true
      flock -u 9; systemctl --no-block start "$SERVICE.service"
    fi
    return 0
  fi
  local starts; starts=$(number_or_zero "$(cat "$P/${MACHINE_PROGRAM_STARTS_FILE}" 2>/dev/null)")
  [ "$starts" -ge "$TRIAL_STARTS" ] || return 0
  local repaired; repaired=$(number_or_zero "$(cat "$S/repaired-at" 2>/dev/null)")
  if [ $(( $(now) - repaired )) -ge "$REPAIR_EVERY_SECONDS" ]; then
    say "the program failed to start $starts times; repairing it"
    now > "$S/repaired-at"
    systemctl stop "$SERVICE.service"
    repair_node && reinstall_confirmed && say "repaired"
    as_user rm -f "$P/${MACHINE_PROGRAM_STARTS_FILE}"
    systemctl reset-failed "$SERVICE.service" 2>/dev/null
    flock -u 9; systemctl --no-block restart "$SERVICE.service"
    return 0
  fi
  step_four
}

update_self() { # from a confirmed release with a newer watchdog, when nothing is on trial
  local file release source
  for file in "$CONFIG_DIR"/*.env; do
    ( load "$file" || exit 1; [ -f "$(trial_file)" ] && exit 1; exit 0 ) || return 0
  done
  for file in "$CONFIG_DIR"/*.env; do
    load "$file" || continue
    release=$(confirmed_release); source="$R/$release/${MACHINE_RELEASE_WATCHDOG_FILE}"
    [ "$release" = "$(current_release)" ] && [ -f "$source" ] && user_has_root || continue
    if [ "$(number_or_zero "$(sed -n 's/^# accordagents-watchdog-version: \\([0-9]*\\)$/\\1/p' "$source" | head -1)")" -gt ${MACHINE_WATCHDOG_VERSION} ]; then
      install -m 0755 "$source" "$SELF.new" && mv -f "$SELF.new" "$SELF" && say "installed the watchdog of $release"
      return 0
    fi
  done
}

case "\${1:-}" in
  start) [ -n "\${2:-}" ] && cmd_start "$2"; exit 0 ;;
  tick)
    mkdir -p "$STATE_ROOT"
    for file in "$CONFIG_DIR"/*.env; do [ -f "$file" ] && ( tick_one "$file" ); done
    update_self
    exit 0 ;;
  *) echo "usage: $0 start <service> | tick" >&2; exit 2 ;;
esac
`;
}
