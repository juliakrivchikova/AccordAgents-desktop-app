/**
 * A virtual machine's encrypted disk, as shell (agreement «шифрование диска
 * виртуальных машин на Mac», v6). One library of functions, POSIX sh and
 * OpenSSL 3, used in two places: the unlock program in the initramfs (busybox
 * ash, no Node: §6, «Клиент») and the machine's root helper (the pass's
 * change, §6). The derivations match src/shared/machineDiskKey.ts.
 *
 * What the open boot partition keeps, in /boot/accordagents, twice (state.1,
 * state.2), each copy closed by the SHA-256 of its lines:
 *
 *   accordagents-disk 1
 *   hub <the owner's server>
 *   hubid <its id>
 *   hubkey <its Ed25519 key, DER, base64>
 *   device <the machine's device id>
 *   pass <generation> <P, hex> <when it stopped being current, unix seconds; 0 while it is>
 *   sum <sha256 of the lines above>
 *
 * K, the disk's key file (64 hex characters), lives only in memory:
 * /run/accordagents/disk.key, root's alone.
 */

export const MACHINE_DISK_STATE_DIR = "/boot/accordagents";
export const MACHINE_DISK_KEY_FILE = "/run/accordagents/disk.key";
export const MACHINE_DISK_MAPPER = "aa-root";
export const MACHINE_DISK_UNLOCK_PATH = "/usr/local/lib/accordagents/disk-unlock";
export const MACHINE_DISK_KEYSCRIPT_PATH = "/usr/local/lib/accordagents/disk-keyscript";
export const MACHINE_DISK_HOOK_PATH = "/etc/initramfs-tools/hooks/accordagents-disk";
/** The hosted setup's mark that the machine joined (limaTemplate.ts): on
 *  the encrypted root, the setup does not run again. */
export const HOSTED_JOINED_PATH = "/var/lib/accordagents/joined";
/** The hosted unit that says "state ready" on the console once the machine joined. */
export const HOSTED_STATE_UNIT = "accordagents-hosted-state";
/** The loader's exit when the machine restarts into its encrypted disk. */
export const LOADER_RESTARTING_EXIT_CODE = 3;
/** What the loader says when it starts on the disk (the hosted setup shows it as a step). */
export const LOADER_ENCRYPTING_LINE = "Encrypting the disk.";
/** What it says when the program and the tools go onto the encrypted disk. */
export const LOADER_TOOLS_LINE = "Installing the cloud program and tools.";
/** What the keyscript leaves in the initramfs's memory as it begins: the
 *  initramfs watchdog's sign that this start reached its unlock (§11). */
export const MACHINE_DISK_UNLOCK_STARTED = "/run/accordagents-unlock-started";
export const MACHINE_DISK_WATCHDOG_PATH = "/etc/initramfs-tools/scripts/init-top/accordagents-watchdog";
export const MACHINE_DISK_WATCHDOG_STOP_PATH = "/etc/initramfs-tools/scripts/init-bottom/accordagents-watchdog";
/** How long a start may take to reach its unlock before the initramfs restarts it. */
export const MACHINE_DISK_WATCHDOG_SECONDS = 180;
/** What an initramfs holds before a kernel boots with it: its unlock, what
 *  the unlock runs, cryptroot with this disk's line, and the watchdog. */
export const MACHINE_DISK_INITRAMFS_NEEDS = [
  MACHINE_DISK_UNLOCK_PATH, MACHINE_DISK_KEYSCRIPT_PATH, "bin/curl", "bin/openssl", "cryptsetup", "cryptroot/crypttab",
  "scripts/init-top/accordagents-watchdog", "scripts/init-bottom/accordagents-watchdog"
].map((needed) => needed.replace(/^\//, ""));
/** A pass that stopped being current is kept this long (§6: the support
 *  window of a server restored from a snapshot). */
export const MACHINE_DISK_PASS_KEPT_SECONDS = 7 * 24 * 60 * 60;

/** The functions. Nothing in them prints K or P except where asked to. */
export function machineDiskLibScript(): string {
  return String.raw`# AccordAgents machine disk: its pass, the key derivations and the state on /boot.
aa_hex64() { case "$1" in *[!0-9a-f]*) return 1 ;; esac; [ ${"$"}{#1} -eq 64 ]; }
aa_int() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; [ ${"$"}{#1} -le 15 ]; }
aa_lower() { tr -d ': \n' | tr 'A-F' 'a-f'; }
aa_sha() { openssl dgst -sha256 -r | cut -d' ' -f1; }
# HKDF-SHA256 with an empty salt: <key hex> <info>
aa_hkdf() { openssl kdf -keylen 32 -kdfopt digest:SHA256 -kdfopt "hexkey:$1" -kdfopt "info:$2" HKDF | aa_lower; }
# HMAC-SHA256 of stdin: <key hex>
aa_mac() { openssl dgst -sha256 -mac HMAC -macopt "hexkey:$1" -r | cut -d' ' -f1; }
aa_xor() {
  local a="$1" b="$2" out="" i=0 x y
  aa_hex64 "$a" && aa_hex64 "$b" || return 1
  while [ $i -lt 8 ]; do
    x=$(printf '%s' "$a" | cut -c$((i * 8 + 1))-$((i * 8 + 8)))
    y=$(printf '%s' "$b" | cut -c$((i * 8 + 1))-$((i * 8 + 8)))
    out="$out$(printf '%08x' $((0x$x ^ 0x$y)))"
    i=$((i + 1))
  done
  printf '%s' "$out"
}

# A line on the console, the only thing the Mac reads from the machine.
aa_say() { printf '\naccordagents-%s %s\n' "$1" "$2" > /dev/hvc0 2>/dev/null || true; }

# The state both good copies hold, merged: its lines without the sum.
aa_state_read() {
  local dir="$1" f want have found=""
  for f in "$dir/state.1" "$dir/state.2"; do
    [ -f "$f" ] || continue
    [ "$(sed -n '1p' "$f")" = "accordagents-disk 1" ] || continue
    want=$(sed -n '$s/^sum //p' "$f")
    have=$(sed '$d' "$f" | aa_sha)
    [ -n "$want" ] && [ "$want" = "$have" ] || continue
    found="$found$(sed '$d' "$f")
"
  done
  [ -n "$found" ] || return 1
  # The first good copy's own lines; every pass either copy holds.
  printf '%s' "$found" | awk '
    $1 == "pass" { if (!seen[$2]++) pass[++n] = $0; next }
    { if (!($1 in line)) { line[$1] = $0; order[++m] = $1 } }
    END { for (i = 1; i <= m; i++) print line[order[i]]; for (i = 1; i <= n; i++) print pass[i] }'
}

# Writes the state on stdin to both copies, each whole or not at all.
aa_state_write() {
  local dir="$1" body sum n
  body=$(cat)
  sum=$(printf '%s\n' "$body" | aa_sha)
  for n in 1 2; do
    printf '%s\nsum %s\n' "$body" "$sum" > "$dir/state.$n.new" || return 1
    sync
    mv -f "$dir/state.$n.new" "$dir/state.$n" || return 1
    sync
  done
}

aa_state_get() { printf '%s\n' "$1" | awk -v k="$2" '$1 == k { print $2; exit }'; }
aa_pass_of() { printf '%s\n' "$1" | awk -v g="$2" '$1 == "pass" && $2 == g { print $3; exit }'; }

# The record a generation's pass makes of K: "<C> <K xor W>".
aa_record() {
  local c w
  c=$(aa_hkdf "$1" "accordagents-disk-confirm-v1:$2") && w=$(aa_hkdf "$1" "accordagents-disk-wrap-v1:$2") || return 1
  aa_hex64 "$c" && aa_hex64 "$w" || return 1
  printf '%s %s\n' "$c" "$(aa_xor "$3" "$w")"
}
aa_record_hash() { printf 'accordagents-disk-key-v1\n%s\n%s\n%s\n%s\n' "$1" "$2" "$3" "$4" | aa_sha; }
`;
}

/** The pass's change, as the root helper runs it (§6): every step checks
 *  what it reads and stops on anything else. */
export function machineDiskPassFunctions(): string {
  return String.raw`aa_key() {
  local k
  k=$(cat "$1" 2>/dev/null) && aa_hex64 "$k" || { echo "The disk's key is not in memory; the machine starts again to have it." >&2; return 3; }
  printf '%s' "$k"
}

# The record of the pass after <g>: the one on /boot, or a new one saved there first.
aa_pass_next() {
  local dir="$1" keyfile="$2" g="$3" state next p k rec
  aa_int "$g" || { echo "No generation named." >&2; return 2; }
  k=$(aa_key "$keyfile") || return 3
  state=$(aa_state_read "$dir") || { echo "The disk's pass cannot be read." >&2; return 3; }
  next=$((g + 1))
  p=$(aa_pass_of "$state" "$next")
  if [ -z "$p" ]; then
    p=$(openssl rand -hex 32) && aa_hex64 "$p" || return 3
    printf '%s\npass %s %s 0\n' "$state" "$next" "$p" | aa_state_write "$dir" || { echo "The new pass could not be saved." >&2; return 3; }
    # Read back: what goes to the server is what /boot holds.
    state=$(aa_state_read "$dir") && [ "$(aa_pass_of "$state" "$next")" = "$p" ] || { echo "The new pass did not save." >&2; return 3; }
  fi
  rec=$(aa_record "$p" "$next" "$k") || return 3
  printf '%s %s\n' "$next" "$rec"
}

# The server's record of <g> read back: it must open K with the pass /boot
# holds. Prints the machine's yes to it (HMAC with C over the rotate text).
aa_pass_check() {
  local dir="$1" keyfile="$2" g="$3" c="$4" wrapped="$5" state p k rec device
  aa_int "$g" && aa_hex64 "$c" && aa_hex64 "$wrapped" || { echo "Not a disk key record." >&2; return 2; }
  k=$(aa_key "$keyfile") || return 3
  state=$(aa_state_read "$dir") || { echo "The disk's pass cannot be read." >&2; return 3; }
  p=$(aa_pass_of "$state" "$g")
  [ -n "$p" ] || { echo "This machine keeps no pass for that record." >&2; return 4; }
  rec=$(aa_record "$p" "$g" "$k") || return 3
  [ "$rec" = "$c $wrapped" ] || { echo "The server's record does not open this disk's key." >&2; return 4; }
  device=$(aa_state_get "$state" device)
  [ -n "$device" ] || { echo "The disk's state names no machine." >&2; return 3; }
  printf 'accordagents-disk-rotate-v1\n%s\n%s\n%s\n' "$device" "$g" "$(aa_record_hash "$device" "$g" "$c" "$wrapped")" | aa_mac "$c"
}

# A new machine's first pass, saved on /boot with its server and identity:
# the one already there for this very machine, or a new one. Prints its record.
aa_first_record() {
  local dir="$1" keyfile="$2" hub="$3" hubid="$4" hubkey="$5" device="$6" state p k
  k=$(aa_key "$keyfile") || return 3
  mkdir -p "$dir" && chmod 700 "$dir" || return 3
  state=$(aa_state_read "$dir" 2>/dev/null) || state=""
  p=""
  if [ "$(aa_state_get "$state" device)" = "$device" ] && [ "$(aa_state_get "$state" hub)" = "$hub" ]; then p=$(aa_pass_of "$state" 1); fi
  if [ -z "$p" ]; then
    p=$(openssl rand -hex 32) && aa_hex64 "$p" || return 3
    printf 'accordagents-disk 1\nhub %s\nhubid %s\nhubkey %s\ndevice %s\npass 1 %s 0\n' "$hub" "$hubid" "$hubkey" "$device" "$p" | aa_state_write "$dir" || return 3
    state=$(aa_state_read "$dir") && [ "$(aa_pass_of "$state" 1)" = "$p" ] || { echo "The first pass did not save." >&2; return 3; }
  fi
  printf '1 %s\n' "$(aa_record "$p" 1 "$k")"
}

# Its owner's server moved (§11): /boot names the new one, its passes kept.
# Exit 2: refused, nothing written. Exit 5: its copies may be written in part,
# so /boot may name either server (closing review, 2026-12-20).
aa_server_set() {
  local dir="$1" hub="$2" hubid="$3" hubkey="$4" state updated
  [ -n "$hub" ] && [ -n "$hubid" ] && [ -n "$hubkey" ] || { echo "No server named." >&2; return 2; }
  state=$(aa_state_read "$dir") || { echo "The disk's state cannot be read." >&2; return 2; }
  updated=$(printf '%s\n' "$state" | awk -v hub="$hub" -v hubid="$hubid" -v hubkey="$hubkey" '
    $1 == "hub" { print "hub " hub; next }
    $1 == "hubid" { print "hubid " hubid; next }
    $1 == "hubkey" { print "hubkey " hubkey; next }
    { print }')
  # Both copies written each time: after one stopped part-way, the merged
  # view may name the new server while the second copy names the old one.
  printf '%s\n' "$updated" | aa_state_write "$dir" || { echo "The new server could not be saved." >&2; return 5; }
  state=$(aa_state_read "$dir") && [ "$(aa_state_get "$state" hub)" = "$hub" ] && [ "$(aa_state_get "$state" hubid)" = "$hubid" ] \
    && [ "$(aa_state_get "$state" hubkey)" = "$hubkey" ] || { echo "The new server did not save." >&2; return 5; }
}

# <g> is current on the server: every pass before it stopped now, and one
# that stopped more than seven days ago is forgotten.
aa_pass_done() {
  local dir="$1" g="$2" now="${"$"}{3:-$(date +%s)}" state updated
  aa_int "$g" && aa_int "$now" || { echo "No generation named." >&2; return 2; }
  state=$(aa_state_read "$dir") || { echo "The disk's pass cannot be read." >&2; return 3; }
  [ -n "$(aa_pass_of "$state" "$g")" ] || { echo "This machine keeps no pass for that generation." >&2; return 4; }
  updated=$(printf '%s\n' "$state" | awk -v g="$g" -v now="$now" -v kept=${MACHINE_DISK_PASS_KEPT_SECONDS} '
    $1 == "pass" && $2 + 0 < g + 0 {
      if ($4 + 0 == 0) $4 = now
      if (now - $4 > kept) next
    }
    { print }')
  [ "$updated" = "$state" ] || printf '%s\n' "$updated" | aa_state_write "$dir"
}
`;
}

/**
 * The unlock program: asks the owner's server for this disk's key, bound to a
 * secret L this start made in memory, and waits as long as it takes for the
 * owner's yes (§7). Prints K on stdout and nothing else; says how it waits on
 * the console. Arguments: the state's directory and, to check K against
 * before giving it, the encrypted partition.
 *
 * What it says on the console (`accordagents-state <id>`): waiting-server,
 * waiting-start (its owner has not confirmed this start), removed, old-copy,
 * running (a copy of it runs elsewhere), disk-failed <why>, unlocked
 * (hostedStatus.ts reads them).
 */
export function machineDiskUnlockScript(): string {
  return `#!/bin/sh
# AccordAgents machine: its disk's key from its owner's server, once its owner
# confirmed this start. Written by AccordAgents.
set -u
${machineDiskLibScript()}
${String.raw`
aa_said=""
aa_state() { local s="$1${"$"}{2:+ $2}"; [ "$aa_said" = "$s" ] && return 0; aa_said="$s"; aa_say state "$s"; }

# HTTP status of a POST of stdin (JSON); the answer's body in <file>.
aa_post() { curl -sS --max-time 30 -o "$2" -w '%{http_code}' -H 'content-type: application/json' --data-binary @- "$1" 2>/dev/null || true; }
aa_json() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$2" | head -n 1; }
aa_json_int() { sed -n "s/.*\"$1\":\([0-9]*\).*/\1/p" "$2" | head -n 1; }

# The server signs a challenge with the key the machine knows it by.
aa_server_proves() {
  local hub="$1" hubid="$2" hubkey="$3" challenge="$4" tmp="$5" code
  code=$(curl -sS --max-time 30 -o "$tmp/health" -w '%{http_code}' "$hub/v1/health?proof=$challenge" 2>/dev/null || true)
  [ "$code" = 200 ] || return 1
  [ "$(aa_json hubId "$tmp/health")" = "$hubid" ] && [ "$(aa_json hubKey "$tmp/health")" = "$hubkey" ] || return 1
  printf '%s' "$hubkey" | openssl base64 -d -A > "$tmp/key.der" 2>/dev/null || return 1
  aa_json signature "$tmp/health" | openssl base64 -d -A > "$tmp/sig" 2>/dev/null || return 1
  printf 'accord-hub-proof-v1\n%s\n%s' "$hubid" "$challenge" > "$tmp/text"
  openssl pkeyutl -verify -pubin -inkey "$tmp/key.der" -keyform DER -rawin -in "$tmp/text" -sigfile "$tmp/sig" >/dev/null 2>&1
}

aa_unlock() {
  local dir="$1" dev="${"$"}{2:-}" creating="${"$"}{3:-}" state hub hubid hubkey device tmp start hash code nonce gens g x p c mac wrapped w k bad=0
  state=$(aa_state_read "$dir") || { aa_state disk-failed "The disk's pass on its boot partition cannot be read."; return 1; }
  hub=$(aa_state_get "$state" hub); hubid=$(aa_state_get "$state" hubid)
  hubkey=$(aa_state_get "$state" hubkey); device=$(aa_state_get "$state" device)
  [ -n "$hub" ] && [ -n "$hubid" ] && [ -n "$hubkey" ] && [ -n "$device" ] || { aa_state disk-failed "The disk's state names no server."; return 1; }
  tmp=$(mktemp -d) || return 1
  start=$(openssl rand -hex 32) && aa_hex64 "$start" || return 1
  hash=$(printf '%s' "$start" | aa_sha)
  while :; do
    if ! aa_server_proves "$hub" "$hubid" "$hubkey" "$hash" "$tmp"; then aa_state waiting-server; sleep 5; continue; fi
    code=$(printf '{"deviceId":"%s","startHash":"%s"}' "$device" "$hash" | aa_post "$hub/v1/machine/unlock/nonce" "$tmp/body")
    case "$code" in
      200) ;;
      410) [ "$creating" = creating ] && return 3; aa_state removed; sleep 30; continue ;;
      429) sleep 15; continue ;;
      *) aa_state waiting-server; sleep 5; continue ;;
    esac
    nonce=$(aa_json nonce "$tmp/body")
    gens=$(sed -n 's/.*"generations":\[\([0-9,]*\)\].*/\1/p' "$tmp/body" | tr ',' ' ')
    # The newest generation the server takes that this disk holds a pass for.
    g=""; p=""
    for x in $gens; do
      aa_int "$x" || continue
      if [ -n "$(aa_pass_of "$state" "$x")" ]; then g=$x; p=$(aa_pass_of "$state" "$x"); fi
    done
    if [ -z "$g" ]; then aa_state old-copy; sleep 60; continue; fi
    c=$(aa_hkdf "$p" "accordagents-disk-confirm-v1:$g") && aa_hex64 "$c" || { sleep 5; continue; }
    mac=$(printf 'accordagents-disk-unlock-v1\n%s\n%s\n%s\n%s\n' "$device" "$g" "$nonce" "$hash" | aa_mac "$c")
    code=$(printf '{"deviceId":"%s","generation":%s,"nonce":"%s","start":"%s","mac":"%s"}' "$device" "$g" "$nonce" "$start" "$mac" \
      | aa_post "$hub/v1/machine/unlock" "$tmp/body")
    case "$code" in
      200) bad=0 ;;
      409) aa_state running; sleep 30; continue ;;
      410) [ "$creating" = creating ] && return 3; aa_state removed; sleep 30; continue ;;
      401) bad=$((bad + 1)); [ $bad -lt 3 ] || aa_state old-copy; sleep 5; continue ;;
      429) sleep 15; continue ;;
      *) aa_state waiting-server; sleep 5; continue ;;
    esac
    if [ "$(aa_json state "$tmp/body")" != released ]; then aa_state waiting-start; sleep 5; continue; fi
    x=$(aa_json_int generation "$tmp/body"); wrapped=$(aa_json wrappedKey "$tmp/body")
    p=$(aa_pass_of "$state" "$x")
    w=""; [ -n "$p" ] && w=$(aa_hkdf "$p" "accordagents-disk-wrap-v1:$x")
    k=$(aa_xor "$wrapped" "$w") || k=""
    if [ -z "$k" ] || { [ -n "$dev" ] && ! printf '%s' "$k" | cryptsetup open --test-passphrase --key-file=- "$dev" >/dev/null 2>&1; }; then
      # Not this disk's key: a new start, and its owner is asked again.
      aa_state disk-failed "The key its owner's server sent does not open this disk."
      start=$(openssl rand -hex 32); hash=$(printf '%s' "$start" | aa_sha)
      sleep 5; continue
    fi
    rm -rf "$tmp"
    aa_state unlocked
    printf '%s' "$k"
    return 0
  done
}

# A third argument "creating": the machine is still being made, and a server
# that keeps no record for it ends the wait (exit 3) so the disk is made anew.
[ $# -ge 1 ] || { echo "Usage: disk-unlock <state dir> [<encrypted partition> [creating]]" >&2; exit 64; }
aa_unlock "$@"
`}`;
}

/** cryptroot's keyscript in the initramfs (crypttab `keyscript=`): network,
 *  the state copied off /boot, then the unlock program. Nothing is written to
 *  a disk before the key is there (§4). */
export function machineDiskKeyscript(): string {
  return String.raw`#!/bin/sh
# AccordAgents machine: cryptroot's keyscript. Written by AccordAgents.
. /scripts/functions
say() { printf '\naccordagents-%s %s\n' "$1" "$2" > /dev/hvc0 2>/dev/null || true; }
say step unlock
: > ${MACHINE_DISK_UNLOCK_STARTED}
configure_networking >/dev/null 2>&1 || true
: > /etc/resolv.conf
for f in /run/net-*.conf; do
  [ -e "$f" ] || continue
  . "$f"
  for d in "${"$"}{IPV4DNS0:-}" "${"$"}{IPV4DNS1:-}"; do
    [ -n "$d" ] && [ "$d" != 0.0.0.0 ] && echo "nameserver $d" >> /etc/resolv.conf
  done
done
state=/run/accordagents-unlock
mkdir -p "$state" /run/accordagents-boot
until mount -t ext4 -o ro /dev/disk/by-label/BOOT /run/accordagents-boot 2>/dev/null; do say state disk-failed "Its boot partition cannot be read."; sleep 5; done
cp /run/accordagents-boot/accordagents/state.1 /run/accordagents-boot/accordagents/state.2 "$state/" 2>/dev/null
umount /run/accordagents-boot
key=$(${MACHINE_DISK_UNLOCK_PATH} "$state" "${"$"}{CRYPTTAB_SOURCE:-}") || exit 1
mkdir -p /run/accordagents && chmod 700 /run/accordagents
(umask 077 && printf '%s' "$key" > ${MACHINE_DISK_KEY_FILE})
rm -rf "$state"
# The initramfs's own network file makes every boot wait for it (probe, §3).
rm -f /run/netplan/*.yaml
printf '%s' "$key"
`;
}

/** The initramfs hook: what the unlock program needs there. */
export function machineDiskInitramfsHook(): string {
  return String.raw`#!/bin/sh
# AccordAgents machine: the unlock program in the initramfs. Written by AccordAgents.
PREREQ=""
prereqs() { echo "$PREREQ"; }
case "$1" in prereqs) prereqs; exit 0 ;; esac
. /usr/share/initramfs-tools/hook-functions
copy_exec /usr/bin/curl /bin
copy_exec /usr/bin/openssl /bin
copy_file script ${MACHINE_DISK_UNLOCK_PATH} ${MACHINE_DISK_UNLOCK_PATH}
for l in libnss_dns.so.2 libnss_files.so.2 libresolv.so.2; do
  p=$(find /lib/ /usr/lib/ -name "$l" 2>/dev/null | head -n 1)
  [ -n "$p" ] && copy_exec "$p"
done
mkdir -p "$DESTDIR/etc/ssl/certs" "$DESTDIR/usr/lib/ssl"
cp /etc/ssl/certs/ca-certificates.crt "$DESTDIR/etc/ssl/certs/ca-certificates.crt"
[ -f /usr/lib/ssl/openssl.cnf ] && cp /usr/lib/ssl/openssl.cnf "$DESTDIR/usr/lib/ssl/openssl.cnf"
echo "hosts: files dns" > "$DESTDIR/etc/nsswitch.conf"
exit 0
`;
}

/**
 * The initramfs's watchdog (§11): a start whose unlock has not begun within
 * MACHINE_DISK_WATCHDOG_SECONDS restarts, so a new kernel on trial that
 * cannot reach it goes back to the one before (GRUB boots the trial once).
 * The one in init-bottom ends it before the system takes over.
 */
export function machineDiskWatchdogScript(): string {
  return String.raw`#!/bin/sh
# AccordAgents machine: a start that does not reach its unlock restarts. Written by AccordAgents.
PREREQ=""
prereqs() { echo "$PREREQ"; }
case "$1" in prereqs) prereqs; exit 0 ;; esac
(
  n=0
  while [ $n -lt ${MACHINE_DISK_WATCHDOG_SECONDS} ]; do
    [ -e ${MACHINE_DISK_UNLOCK_STARTED} ] && exit 0
    sleep 2
    n=$((n + 2))
  done
  reboot -f
) </dev/null >/dev/null 2>&1 &
echo $! > /run/accordagents-watchdog.pid
exit 0
`;
}

export function machineDiskWatchdogStopScript(): string {
  return String.raw`#!/bin/sh
# AccordAgents machine: the start reached its system; its watchdog ends. Written by AccordAgents.
PREREQ=""
prereqs() { echo "$PREREQ"; }
case "$1" in prereqs) prereqs; exit 0 ;; esac
[ -f /run/accordagents-watchdog.pid ] && kill "$(cat /run/accordagents-watchdog.pid)" 2>/dev/null
rm -f /run/accordagents-watchdog.pid
exit 0
`;
}
