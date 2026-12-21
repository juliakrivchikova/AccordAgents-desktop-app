import {
  HOSTED_ACCOUNT, HOSTED_ACCOUNT_REAL_NAME, HOSTED_NETWORK_LABEL, HOSTED_PF_ANCHOR, HOSTED_ROOT, HOSTED_SERVICE_LABEL, LIMA_ARCHIVE_SHA256, LIMA_VERSION
} from "./hostLayout";

/**
 * What preparing this Mac puts in place (plan «Виртуалки на Mac», «Подготовка
 * Mac»; mockup A2), as shell the app writes:
 * - the one command the admin's app runs as the service account, which only
 *   drives Lima for the machines (create, start, resize, delete, hand a
 *   new machine its Server link) and, as the background service, starts
 *   every machine with the Mac and again when its process ended, each under
 *   a sandbox profile that closes this Mac to it;
 * - the root script that installs Lima, the hidden service account, that
 *   command, the sudo rule for it, the background service and the network
 *   rule that lets the machines reach only the internet.
 */

const END = "ACCORDAGENTS_COMMAND_END";
/** The background service looks at its machines every 30 seconds. */
export const HOSTED_SERVICE_ROUND_SECONDS = 30;
/** Rounds a running machine may say nothing on its console, outside a wait
 *  for its owner or its server, before it is taken as hung (20 minutes: it
 *  says what it uses every 5, limaTemplate.ts). */
export const HOSTED_HUNG_ROUNDS = 40;
/** What a machine's unlock says while it waits, silent for as long as it
 *  takes (machineDiskScripts.ts, disk-unlock). */
const WAITING_LINES = ["waiting-start", "waiting-server", "removed", "old-copy", "running", "disk-failed"]
  .map((state) => `"accordagents-state ${state}"*`).join("|");

/** What Lima's agent, and with it a machine's whole network, may not reach:
 *  any address of this Mac (loopback, its LAN and IPv6 addresses), but the
 *  one port Lima's own ssh to the machine listens on. macOS's firewall may
 *  skip traffic to the Mac's own addresses (lo0): on the Mac this was built
 *  on it did, and the network rule alone left that Mac open to its machines
 *  (live run, 2026-12-20); a Mac mini filtered it (2026-12-21). The User
 *  chose a sandbox profile with a check before each start as the first step,
 *  and an own Lima build that filters addresses as the later one
 *  (2026-12-20). Every child of Lima's start keeps it. */
export const HOSTED_SANDBOX_PROFILE = [
  "(version 1)",
  "(allow default)",
  "(deny network-outbound (remote ip4 \"localhost:*\"))",
  // No IPv6 at all: its "localhost" leaves out IPv4 addresses mapped into
  // IPv6 (::ffff:127.0.0.1), and a plain "ip" rule stops closing IPv4 once an
  // ip6 one is there (macOS 26.6). The machines' network is IPv4 only.
  "(deny network-outbound (remote ip6 \"*:*\"))",
  "(allow network-outbound (remote tcp4 (string-append \"localhost:\" (param \"SSH_PORT\"))))"
].join("\n");

/** The machines' own command. Its folder is found from where it lies, so a
 *  test copy under another folder runs it unchanged. Lima is never given a
 *  machine's Server link in its settings or its arguments: `link` passes it
 *  on stdin to the machine's memory. */
export function hostedCommandScript(): string {
  return `#!/bin/bash
# AccordAgents virtual machines: the only command the admin's AccordAgents runs
# as the machines' service account. Written by AccordAgents; do not edit.
set -euo pipefail
umask 077
# Bytes, not characters: a machine's console line that is not valid UTF-8
# fails a text tool under a UTF-8 locale, and with it the whole list.
export LC_ALL=C
ROOT=$(cd "$(dirname "$0")/.." && pwd -P)
export HOME="$ROOT/VMs"
export LIMA_HOME="$ROOT/VMs/lima"
LIMACTL="$ROOT/lima/current/bin/limactl"
cmd=\${1:-}
[ $# -gt 0 ] && shift
fail() { echo "$*" >&2; exit 64; }
vm() { [[ "\${1:-}" =~ ^aa-[a-z0-9]{10}$ ]] || fail "Not a machine: \${1:-}"; }
num() { [[ "\${1:-}" =~ ^[1-9][0-9]{0,4}$ ]] || fail "Not a number: \${1:-}"; }
dir() { printf '%s/%s' "$LIMA_HOME" "$1"; }
boot_time() { sysctl -n kern.boottime | sed -E 's/^[{] sec = ([0-9]+),.*/\\1/'; }
boot_id() { sysctl -n kern.bootsessionuuid 2>/dev/null || true; }
# One change of a machine at a time, the service's start included. Its
# holder touches the lock each minute while it lives (a first start holds it
# up to 30 minutes). One its holder left behind is taken: untouched for 15
# minutes, or taken in another boot of the Mac (its power went off
# mid-change). The boot is told by its id, not by the time it began, which
# moves when the clock is set (closing review, 2026-12-20).
make_lock() { mkdir "$1" 2>/dev/null || return 1; boot_id > "$1/boot" 2>/dev/null || true; }
free_lock() { rm -f "$1/boot"; rmdir "$1" 2>/dev/null; }
stale() {
  local m held now
  m=$(stat -f %m "$1" 2>/dev/null) || return 1
  held=$(cat "$1/boot" 2>/dev/null || true); now=$(boot_id)
  { [ -n "$held" ] && [ -n "$now" ] && [ "$held" != "$now" ]; } || [ $(( $(date +%s) - m )) -gt "\${2:-900}" ]
}
# Removes a lock its holder left behind. One taker at a time, who looks at it
# again under the taker's own lock: two that saw it left behind at once never
# both take it, the second finding the first one's new lock (closing review,
# 2026-12-20). A taker holds its lock for an instant; one it left is taken
# after a minute.
take_stale() {
  local t="$1.taking" taken=1
  if ! mkdir "$t" 2>/dev/null; then
    stale "$t" 60 && rmdir "$t" 2>/dev/null
    return 1
  fi
  stale "$1" && free_lock "$1" && taken=0
  rmdir "$t" 2>/dev/null || true
  return $taken
}
lock() {
  local d n=0
  d="$(dir "$1")/accordagents.lock"
  [ -d "$(dir "$1")" ] || fail "There is no machine $1."
  until make_lock "$d"; do
    take_stale "$d" && continue
    n=$((n + 1)); [ $n -lt 900 ] || { echo "The machine is busy with another change." >&2; exit 75; }
    sleep 1
  done
  LOCKED=$d
  ( while sleep 60; do kill -0 $$ 2>/dev/null || exit 0; touch -c "$d" 2>/dev/null || exit 0; done ) </dev/null >/dev/null 2>&1 &
  KEEPER=$!
  disown "$KEEPER" 2>/dev/null || true
  trap 'kill "$KEEPER" 2>/dev/null || true; free_lock "$LOCKED" || true' EXIT
}
alive() { local pid; pid=$(cat "$(dir "$1")/ha.pid" 2>/dev/null || true); [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; }
# No machine starts before the network rule holds (§9): root's network
# service marks it each minute it holds, since this boot of the Mac. Only a
# test copy, marked so and outside the real folder, has no network rule.
network_holds() {
  if [ -f "$ROOT/qa-copy" ] && [ "$ROOT" != ${q(HOSTED_ROOT)} ]; then return 0; fi
  local mark boot
  mark=$(stat -f %m "$ROOT/network.ok" 2>/dev/null) || return 1
  boot=$(boot_time)
  [[ "$boot" =~ ^[0-9]+$ ]] || return 1
  [ "$mark" -gt "$boot" ] && [ $(( $(date +%s) - mark )) -lt 180 ]
}
# Lima's agent, which carries a machine's network, runs under this macOS
# sandbox profile: no address of this Mac but its ssh port. The firewall may
# not see traffic to this Mac's own addresses: some Macs skip it.
SANDBOX=${q(HOSTED_SANDBOX_PROFILE)}
# The addresses no process under the profile may reach: each of this Mac's
# own, and its IPv4 ones mapped into IPv6.
addresses() {
  { printf '%s\\n' 127.0.0.1 ::1; /sbin/ifconfig 2>/dev/null | awk '$1 == "inet" || $1 == "inet6" { print $2 }'; } | sort -u |
    awk '{ print } /^[0-9.]+$/ { print "::ffff:" $0 }'
}
# A port is taken when anything listens on it at any address of this Mac (the
# profile opens the ssh port on all of them), or another machine has it.
taken() {
  local d
  # awk reads it all: an early grep -q would fail the pipe under pipefail.
  /usr/sbin/netstat -an -p tcp 2>/dev/null |
    awk -v p="$1" '$6 == "LISTEN" { n = split($4, a, "."); if (a[n] == p) f = 1 } END { exit !f }' && return 0
  for d in "$LIMA_HOME"/aa-*; do
    [ "$d" != "$(dir "$2")" ] && grep -Eqs "^[[:space:]]+localPort:[[:space:]]*$1[[:space:]]*$" "$d/lima.yaml" && return 0
  done
  return 1
}
# That port, fixed in the machine's settings before its start, so its profile
# opens exactly the one Lima listens on: kept while free, another one outside
# macOS's range for outgoing ports when it is new or another program took it.
ssh_port() {
  local p
  p=$("$LIMACTL" list --format '{{.SSHLocalPort}}' "$1" 2>/dev/null | tail -n 1 || true)
  if ! { [[ "$p" =~ ^[1-9][0-9]{3,4}$ ]] && [ "$p" -lt 49152 ] && ! taken "$p" "$1"; }; then
    p=""
    for _ in $(seq 1 100); do
      p=$((20000 + RANDOM % 20000)); taken "$p" "$1" || break; p=""
    done
    [ -n "$p" ] || fail "This Mac has no free port for the machine's ssh."
  fi
  if ! grep -Eq "^[[:space:]]+localPort:[[:space:]]*$p[[:space:]]*$" "$(dir "$1")/lima.yaml"; then
    "$LIMACTL" edit --tty=false --set ".ssh.localPort = $p" "$1" >/dev/null || fail "Lima did not take the machine's ssh port."
  fi
  echo "$p"
}
# The check before each start: under the profile no address of this Mac
# answers, nc itself refused. Anything else, and the machine does not start.
closed() {
  local a out
  [ -x /usr/bin/sandbox-exec ] || return 1
  for a in $(addresses); do
    out=$(/usr/bin/sandbox-exec -p "$SANDBOX" -D SSH_PORT="$1" /usr/bin/nc -v -z -G 2 "$a" 9 2>&1 || true)
    case "$out" in *"port 9 (tcp) failed: Operation not permitted"*) ;; *) return 1 ;; esac
  done
}
case "$cmd" in
  version)
    "$LIMACTL" --version ;;
  status)
    # Lima's list, then for each machine the space its disk takes, what the
    # admin called it and the last lines it wrote on its console.
    mkdir -p "$LIMA_HOME"
    # Only the fields read: Lima's json format prints a machine's whole
    # template on one line, and a line over 64 KB fails the whole list.
    "$LIMACTL" list --format '{"name":{{json .Name}},"status":{{json .Status}},"cpus":{{json .CPUs}},"memory":{{json .Memory}},"disk":{{json .Disk}}}' 2>/dev/null || true
    for d in "$LIMA_HOME"/aa-*; do
      [ -f "$d/lima.yaml" ] || continue
      name=$(basename "$d")
      echo "used $name $(du -sk "$d/disk" 2>/dev/null | cut -f1 || echo 0)"
      if alive "$name"; then echo "alive $name"; fi
      if [ -f "$d/accordagents.json" ]; then echo "meta $name $(head -c 4096 "$d/accordagents.json" | base64 | tr -d '\\n')"; fi
      if [ -f "$d/serialv.log" ]; then
        # A machine just started has said nothing yet: no line is no failure.
        # What it uses comes every 5 minutes: only the newest such line, so
        # the one line that said it is ready is never pushed out.
        { { grep -a '^accordagents-' "$d/serialv.log" 2>/dev/null || true; } | { grep -av '^accordagents-usage' || true; } | tail -n 40
          { grep -a '^accordagents-usage' "$d/serialv.log" 2>/dev/null || true; } | tail -n 1; } | cut -c1-400 | while IFS= read -r line; do echo "line $name $line"; done
      fi
    done ;;
  create)
    vm "\${1:-}"
    [ ! -e "$(dir "$1")" ] || fail "The machine $1 is there already."
    mkdir -p "$LIMA_HOME"
    f="$HOME/.new-$1.yaml"
    head -c 4000000 > "$f"
    "$LIMACTL" create --tty=false --name="$1" "$f" || { rm -f "$f"; exit 1; }
    rm -f "$f" ;;
  meta)
    vm "\${1:-}"; lock "$1"
    head -c 4096 > "$(dir "$1")/accordagents.json.new"
    mv -f "$(dir "$1")/accordagents.json.new" "$(dir "$1")/accordagents.json" ;;
  start)
    # start <machine> [<seconds>] [running]: with "running", its process
    # running is enough. A machine closed to this Mac never passes Lima's
    # readiness checks (agreement on disk encryption, §9), so Lima's start is
    # left to run out on its own while the machine goes on.
    vm "\${1:-}"; lock "$1"
    touch "$(dir "$1")/accordagents.autostart"
    if alive "$1"; then exit 0; fi
    network_holds || fail "The network rule for the machines does not hold yet; the machine starts once it does."
    port=$(ssh_port "$1") || exit $?
    closed "$port" || fail "The macOS sandbox does not close this Mac to the machine, so the machine does not start."
    run=(/usr/bin/sandbox-exec -p "$SANDBOX" -D SSH_PORT="$port" "$LIMACTL" start --tty=false --timeout="\${2:-600}s" "$1")
    if [ "\${3:-}" = running ]; then
      # Not nohup: macOS's nohup first detaches from the console and fails
      # where there is none, the background service (live run, 2026-12-20).
      ( trap '' HUP; exec "\${run[@]}" ) </dev/null >"$(dir "$1")/accordagents.start.log" 2>&1 &
      starting=$!
      n=0
      until alive "$1"; do
        if ! kill -0 "$starting" 2>/dev/null || [ $n -ge 300 ]; then
          tail -n 5 "$(dir "$1")/accordagents.start.log" >&2 || true
          echo "Lima did not start the machine." >&2; exit 1
        fi
        n=$((n + 1)); sleep 1
      done
      exit 0
    fi
    "\${run[@]}" ;;
  resize)
    # resize <machine> <memory> <cpus> <disk>: stopped and changed under one
    # lock, and it stays one the service starts: whoever asked may be gone
    # before its start (start, next).
    vm "\${1:-}"; num "\${2:-}"; num "\${3:-}"; num "\${4:-}"; lock "$1"
    touch "$(dir "$1")/accordagents.autostart"
    if alive "$1"; then "$LIMACTL" stop "$1" || "$LIMACTL" stop --force "$1"; fi
    "$LIMACTL" edit --tty=false --memory="$2" --cpus="$3" --disk="$4" "$1" ;;
  link)
    # The machine's Server link, from stdin to the machine's memory (/run):
    # never in Lima's settings, an argument or a file on this Mac.
    vm "\${1:-}"
    head -c 4096 | "$LIMACTL" shell --workdir / "$1" sudo -n sh -c 'install -d -m 700 /run/accordagents && umask 077 && cat > /run/accordagents/join.line.new && mv -f /run/accordagents/join.line.new /run/accordagents/join.line' ;;
  watch)
    # watch <machine>: the service's look, each round, at a running machine.
    # One that said nothing on its console for ${HOSTED_HUNG_ROUNDS} rounds of this Mac's
    # awake time, outside a wait for its owner or its server, is hung: its
    # process is ended and the service starts it again (agreements on one
    # maintenance mechanism, 2.7, and on disk encryption, §11: a kernel that
    # hangs on trial gives way to the one before). Rounds, not the clock: a
    # Mac that slept stopped its machines too.
    vm "\${1:-}"
    d=$(dir "$1"); f="$d/accordagents.quiet"
    alive "$1" || { rm -f "$f"; exit 0; }
    # A virtual machine that ended in an error while Lima's agent stayed
    # (macOS ended its process, 2026-12-19) is not waited on as a quiet one:
    # it is ended and started again in the next round.
    vz=$({ grep -a 'vm state change' "$d/ha.stderr.log" 2>/dev/null || true; } | tail -n 1)
    case "$vz" in
      *VirtualMachineStateError*) why="its virtual machine ended with an error" ;;
      *)
        size=$({ wc -c < "$d/serialv.log"; } 2>/dev/null | tr -d ' ' || true)
        last=$({ grep -a '^accordagents-' "$d/serialv.log" 2>/dev/null || true; } | tail -n 1)
        case "$last" in ${WAITING_LINES}) rm -f "$f"; exit 0 ;; esac
        was=""; n=0
        [ -f "$f" ] && read -r was n < "$f" || true
        [[ "$n" =~ ^[0-9]{1,6}$ ]] || n=0
        if [ "\${size:-0}" = "$was" ]; then n=$((n + 1)); else n=0; fi
        if [ "$n" -lt ${HOSTED_HUNG_ROUNDS} ]; then echo "\${size:-0} $n" > "$f"; exit 0; fi
        why="it said nothing for $((n * ${HOSTED_SERVICE_ROUND_SECONDS} / 60)) minutes: it is hung" ;;
    esac
    # Busy with a change: its count is kept, and the next round looks again.
    LOCKED="$d/accordagents.lock"
    make_lock "$LOCKED" || { take_stale "$LOCKED" && make_lock "$LOCKED"; } || exit 0
    trap 'free_lock "$LOCKED" || true' EXIT
    rm -f "$f"
    echo "$(date -u +%FT%TZ) $1: $why, and starts again"
    "$LIMACTL" stop --force "$1" ;;
  delete)
    vm "\${1:-}"; lock "$1"
    rm -f "$(dir "$1")/accordagents.autostart"
    "$LIMACTL" delete --force "$1"
    LOCKED=/nonexistent ;;
  serve)
    # The background service: every machine that should run is started with
    # the Mac and again when its process ended, and a hung one is ended
    # (watch). It does not wait for Lima to call a machine ready: a machine
    # closed to this Mac never is.
    exec >>"$HOME/service.log" 2>&1
    while true; do
      for d in "$LIMA_HOME"/aa-*; do
        [ -f "$d/accordagents.autostart" ] || continue
        # Being changed or started already; a lock its holder left behind
        # is no change, and the start takes it (closing review, 2026-12-20).
        [ -d "$d/accordagents.lock" ] && ! stale "$d/accordagents.lock" && continue
        name=$(basename "$d")
        if alive "$name"; then "$0" watch "$name" </dev/null || true; continue; fi
        network_holds || continue
        echo "$(date -u +%FT%TZ) starting $name"
        "$0" start "$name" 600 running </dev/null &
      done
      sleep ${HOSTED_SERVICE_ROUND_SECONDS}
    done ;;
  *)
    fail "Unknown command: $cmd" ;;
esac
`;
}

/** The network rule: the machines' traffic leaves this Mac through the
 *  service account's sockets (Lima's user-mode network), so a rule on that
 *  account closes the other machines and the local network to them, and
 *  leaves the internet (the User, 2026-12-17: «только интернет»). This Mac's
 *  own addresses are closed by the sandbox profile (HOSTED_SANDBOX_PROFILE):
 *  some Macs filter their own loopback (lo0) and some do not.
 *
 *  Lima's ssh to a machine is the account talking to itself on 127.0.0.1,
 *  and every packet of it passes, both ways. On a Mac that filters lo0 the
 *  answer leaves "out" on lo0 too, under the same account: it is not the
 *  state the first packet made, and a pass rule matches only first packets
 *  by default (flags S/SA), so it fell to the block below and a new
 *  machine's setup hung at the login (a Mac mini, 2026-12-21). */
export function hostedNetworkRules(): string {
  return [
    "# AccordAgents virtual machines reach only the internet. Written by AccordAgents.",
    "table <accordagents-local> const { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, " +
      "192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/4, 240.0.0.0/4, " +
      "::/127, fc00::/7, fe80::/10, ff00::/8 }",
    `pass out quick proto tcp from 127.0.0.1 to 127.0.0.1 user ${HOSTED_ACCOUNT} flags any no state`,
    `block return out quick proto { tcp udp } from any to { self, <accordagents-local> } user ${HOSTED_ACCOUNT}`,
    ""
  ].join("\n");
}

function plist(label: string, body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
${body}
</dict>
</plist>
`;
}

/** Root's script for preparing this Mac, run once with the admin's password.
 *  Arguments: the admin's account, Lima's archive (checked here again, as
 *  root, against its pinned SHA-256). Run again, it puts back only what is
 *  missing or changed and leaves the machines as they are. Each step it
 *  reaches prints `accordagents-step: <id>`. */
export function hostedPrepareScript(root: string): string {
  const command = hostedCommandScript();
  if (command.split("\n").some((line) => line.trim() === END)) throw new Error("The command cannot be embedded.");
  const serviceArgs = `<key>ProgramArguments</key><array><string>${root}/bin/accordagents-vms</string><string>serve</string></array>`;
  const servicePlist = plist(HOSTED_SERVICE_LABEL, [
    `  <key>UserName</key><string>${HOSTED_ACCOUNT}</string>`,
    `  <key>GroupName</key><string>${HOSTED_ACCOUNT}</string>`,
    `  ${serviceArgs}`,
    "  <key>RunAtLoad</key><true/>",
    "  <key>KeepAlive</key><true/>"
  ].join("\n"));
  const networkPlist = plist(HOSTED_NETWORK_LABEL, [
    `  <key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>` +
      `/sbin/pfctl -s info 2&gt;/dev/null | grep -q 'Status: Enabled' || /sbin/pfctl -E; ` +
      `/sbin/pfctl -a '${HOSTED_PF_ANCHOR}' -f '${root}/network.pf'; ` +
      // The mark the machines' starts wait for: the rule is loaded and pf on.
      `if /sbin/pfctl -a '${HOSTED_PF_ANCHOR}' -sr 2&gt;/dev/null | grep -q block &amp;&amp; /sbin/pfctl -s info 2&gt;/dev/null | grep -q 'Status: Enabled'; ` +
      `then touch '${root}/network.ok'; else rm -f '${root}/network.ok'; fi</string></array>`,
    "  <key>RunAtLoad</key><true/>",
    // Again every minute: another program may turn the firewall off, and
    // `self` is this Mac's addresses when the rule is read.
    "  <key>StartInterval</key><integer>60</integer>"
  ].join("\n"));
  return `#!/bin/bash
set -euo pipefail
ADMIN=$1
ARCHIVE=$2
ROOT=${q(root)}
ACCOUNT=${HOSTED_ACCOUNT}
VERSION=${LIMA_VERSION}
step() { printf 'accordagents-step: %s\\n' "$1"; }
[ "$(id -u)" = 0 ] || { echo "Run as root." >&2; exit 77; }
id "$ADMIN" >/dev/null 2>&1 || { echo "No account $ADMIN on this Mac." >&2; exit 64; }
install -d -o root -g wheel -m 755 "$ROOT" "$ROOT/bin" "$ROOT/lima"

step virtualization
if [ ! -x "$ROOT/lima/$VERSION/bin/limactl" ]; then
  [ "$(shasum -a 256 "$ARCHIVE" | cut -d' ' -f1)" = ${LIMA_ARCHIVE_SHA256} ] || { echo "The Lima download does not match its checksum. Try again." >&2; exit 1; }
  tmp="$ROOT/lima/.$VERSION.new"
  rm -rf "$tmp"; mkdir -m 755 "$tmp"
  tar -xzf "$ARCHIVE" -C "$tmp" --no-same-owner
  chown -R root:wheel "$tmp"; chmod -R go-w "$tmp"
  rm -rf "$ROOT/lima/$VERSION"; mv "$tmp" "$ROOT/lima/$VERSION"
fi
ln -sfh "$VERSION" "$ROOT/lima/current"

step service
free_id() {
  for n in $(seq 450 499); do
    if [ -z "$(dscl . -search /Users UniqueID "$n" 2>/dev/null)" ] && [ -z "$(dscl . -search /Groups PrimaryGroupID "$n" 2>/dev/null)" ]; then echo "$n"; return 0; fi
  done
  echo "This Mac has no free id for the machines' account." >&2; exit 1
}
field() { { dscl . -read "$1" "$2" 2>/dev/null || true; } | awk '{print $2}'; }
# Either may be missing alone: a removal cut short can leave the account
# without its group. The group then takes the account's group id back.
gid=$(field "/Groups/$ACCOUNT" PrimaryGroupID)
if [ -z "$gid" ]; then
  gid=$(field "/Users/$ACCOUNT" PrimaryGroupID)
  if ! [[ "$gid" =~ ^[0-9]+$ ]] || [ -n "$(dscl . -search /Groups PrimaryGroupID "$gid" 2>/dev/null)" ]; then gid=$(free_id); fi
  dscl . -create "/Groups/$ACCOUNT"
  dscl . -create "/Groups/$ACCOUNT" PrimaryGroupID "$gid"
  dscl . -create "/Groups/$ACCOUNT" Password '*'
fi
if [ -z "$(field "/Users/$ACCOUNT" UniqueID)" ]; then
  uid=$gid
  [ -z "$(dscl . -search /Users UniqueID "$uid" 2>/dev/null)" ] || uid=$(free_id)
  dscl . -create "/Users/$ACCOUNT"
  dscl . -create "/Users/$ACCOUNT" UniqueID "$uid"
  dscl . -create "/Users/$ACCOUNT" PrimaryGroupID "$gid"
  dscl . -create "/Users/$ACCOUNT" UserShell /usr/bin/false
  dscl . -create "/Users/$ACCOUNT" NFSHomeDirectory "$ROOT/VMs"
  dscl . -create "/Users/$ACCOUNT" RealName ${q(HOSTED_ACCOUNT_REAL_NAME)}
  dscl . -create "/Users/$ACCOUNT" Password '*'
  dscl . -create "/Users/$ACCOUNT" IsHidden 1
fi
dscl . -create "/Users/$ACCOUNT" PrimaryGroupID "$gid"
install -d -o "$ACCOUNT" -g "$ACCOUNT" -m 700 "$ROOT/VMs" "$ROOT/VMs/lima"
cat > "$ROOT/bin/accordagents-vms.new" <<'${END}'
${command.replace(/\n$/, "")}
${END}
chown root:wheel "$ROOT/bin/accordagents-vms.new"; chmod 755 "$ROOT/bin/accordagents-vms.new"
mv -f "$ROOT/bin/accordagents-vms.new" "$ROOT/bin/accordagents-vms"
printf '%s ALL=(%s) NOPASSWD: %s\\n' "$ADMIN" "$ACCOUNT" "$ROOT/bin/accordagents-vms" > /etc/sudoers.d/accordagents-vms.new
chmod 440 /etc/sudoers.d/accordagents-vms.new
visudo -cqf /etc/sudoers.d/accordagents-vms.new || { rm -f /etc/sudoers.d/accordagents-vms.new; echo "The sudo rule for the machines is not valid." >&2; exit 1; }
mv -f /etc/sudoers.d/accordagents-vms.new /etc/sudoers.d/accordagents-vms
# Their disks are encrypted with a key on each owner's server and cannot be
# restored from a backup of this Mac (Accord 2, §4): kept out of Time Machine.
tmutil addexclusion -p "$ROOT/VMs" >/dev/null 2>&1 || true
cat > /Library/LaunchDaemons/${HOSTED_SERVICE_LABEL}.plist <<'${END}'
${servicePlist.replace(/\n$/, "")}
${END}
chmod 644 /Library/LaunchDaemons/${HOSTED_SERVICE_LABEL}.plist
launchctl bootout system/${HOSTED_SERVICE_LABEL} >/dev/null 2>&1 || true
launchctl bootstrap system /Library/LaunchDaemons/${HOSTED_SERVICE_LABEL}.plist

step network
cat > "$ROOT/network.pf" <<'${END}'
${hostedNetworkRules().replace(/\n$/, "")}
${END}
chmod 644 "$ROOT/network.pf"
/sbin/pfctl -n -f "$ROOT/network.pf" >/dev/null 2>&1 || { echo "The network rule for the machines is not valid." >&2; exit 1; }
cat > /Library/LaunchDaemons/${HOSTED_NETWORK_LABEL}.plist <<'${END}'
${networkPlist.replace(/\n$/, "")}
${END}
chmod 644 /Library/LaunchDaemons/${HOSTED_NETWORK_LABEL}.plist
launchctl bootout system/${HOSTED_NETWORK_LABEL} >/dev/null 2>&1 || true
launchctl bootstrap system /Library/LaunchDaemons/${HOSTED_NETWORK_LABEL}.plist
# This version's rule, loaded: a Mac prepared again still holds the earlier
# one until the service reads the file (closing review, 2026-12-21).
loaded() { local r; r=$(/sbin/pfctl -a '${HOSTED_PF_ANCHOR}' -sr 2>/dev/null || true); grep -q block <<<"$r" && grep -q 'no state' <<<"$r"; }
for _ in 1 2 3 4 5 6 7 8 9 10; do
  loaded && [ -f "$ROOT/network.ok" ] && break
  sleep 1
done
loaded || { echo "The network rule for the machines did not take." >&2; exit 1; }
[ -f "$ROOT/network.ok" ] || { echo "The network rule for the machines did not take." >&2; exit 1; }
/sbin/pfctl -s info 2>/dev/null | grep -q 'Status: Enabled' || { echo "The macOS firewall (pf) did not turn on." >&2; exit 1; }
step done
`;
}

/** A test copy's preparation: Lima and the command under the tester's
 *  folder, nothing system-wide. */
export function hostedQaPrepareScript(root: string): string {
  const command = hostedCommandScript();
  return `#!/bin/bash
set -euo pipefail
ARCHIVE=$2
ROOT=${q(root)}
VERSION=${LIMA_VERSION}
step() { printf 'accordagents-step: %s\\n' "$1"; }
mkdir -p "$ROOT/bin" "$ROOT/lima" "$ROOT/VMs/lima"
step virtualization
if [ ! -x "$ROOT/lima/$VERSION/bin/limactl" ]; then
  [ "$(shasum -a 256 "$ARCHIVE" | cut -d' ' -f1)" = ${LIMA_ARCHIVE_SHA256} ] || { echo "The Lima download does not match its checksum." >&2; exit 1; }
  rm -rf "$ROOT/lima/.$VERSION.new"; mkdir "$ROOT/lima/.$VERSION.new"
  tar -xzf "$ARCHIVE" -C "$ROOT/lima/.$VERSION.new"
  mv "$ROOT/lima/.$VERSION.new" "$ROOT/lima/$VERSION"
fi
ln -sfh "$VERSION" "$ROOT/lima/current"
step service
cat > "$ROOT/bin/accordagents-vms" <<'${END}'
${command.replace(/\n$/, "")}
${END}
chmod 755 "$ROOT/bin/accordagents-vms"
step network
touch "$ROOT/qa-copy"
step done
`;
}

function q(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
