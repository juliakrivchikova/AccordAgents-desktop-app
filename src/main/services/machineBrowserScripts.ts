import { MACHINE_WATCHDOG_CONFIG_DIR } from "./machineWatchdog";

/**
 * How a machine's browser starts (the root helper's `browser` actions,
 * machineRootHelper.ts). Its members' commands run as the same user as the
 * machine's program, so Chrome runs as a user of its own, and the only way
 * to drive it is a private pipe whose other end the program holds:
 * - the helper gives a browser only to the program of one of this machine's
 *   services, known by who made the two ends the helper was started with;
 * - no port and no display are open; the sign-ins' folder is that user's own;
 * - Chrome ends when the program closes its end, or ends itself.
 *
 * Chrome is in a scope of its own: when it takes too much memory it is
 * what the system ends, not the program or a member's work. It sees the
 * files of the machine's user as that user does, for reading only, through a
 * mount nobody else sees; what a page downloads is that user's, in Downloads.
 */

export const MACHINE_BROWSER_USER = "accordagents-browser";
export const MACHINE_BROWSER_DIR = "/var/lib/accordagents-browser";

/** The user's Downloads folder, as Chrome finds it. */
export const MACHINE_BROWSER_DOWNLOADS = `${MACHINE_BROWSER_DIR}/downloads`;
/** Its temporary folder, as Chrome finds it. Chrome opens a socket there and
 *  does not start when its path is longer than 107 characters, which the path
 *  in the service's own folder is on AWS. */
const MACHINE_BROWSER_TMP = `${MACHINE_BROWSER_DIR}/tmp`;

/** `kept`: the sign-ins stay. `temporary`: they go when the program ends;
 *  `fresh` is its first start of those. */
export type MachineBrowserProfile = "kept" | "temporary" | "fresh";

/** The helper's exit codes that say why no browser came. */
export const MACHINE_BROWSER_EXIT = { notAsked: 2, notInstalled: 5, busy: 6 } as const;

/** The size of the display Chrome believes it has; each tab is given its own. */
const SCREEN = "3840,2400";

const CHROME_FLAGS = [
  "--remote-debugging-pipe",
  "--no-first-run",
  "--no-default-browser-check",
  "--no-startup-window",
  "--password-store=basic",
  // Windows as on a display, with none there: no X server a command could reach.
  "--ozone-platform=headless",
  `--ozone-override-screen-size=${SCREEN}`,
  "--window-size=1280,900",
  "--force-device-scale-factor=2",
  // The pipe alone would tell every page that a program drives the browser.
  // A page that cannot open files this way asks for them the older one, which
  // is answered on the User's own computer (machineBrowser/pageGuard.ts).
  "--disable-blink-features=AutomationControlled,FileSystemAccessLocal",
  "--enable-unsafe-swiftshader",
  "--mute-audio",
  // As on a Mac: they take no room, so that a picture, which has none, is laid out as the page is.
  "--enable-features=OverlayScrollbar:mode/overlay",
  "--disable-breakpad",
  // Windows of the browser itself, which nobody sees here and which keep the
  // User's clicks from the page while they are open.
  "--deny-permission-prompts",
  "--disable-prompt-on-repost",
  "--noerrdialogs",
  "--allow-browser-signin=false",
  "--disable-features=Translate,MediaRouter,BackForwardCache,FedCm,PrivacySandboxSettings4",
  // It would tell nobody that it held one back.
  "--disable-popup-blocking"
];

const REFUSED = 2;
const ALLOWED = 1;

/** Sign-ins that last until the browser is closed are kept over its restarts,
 *  as on a computer whose browser stays open. The rest opens windows of the
 *  browser itself: about passwords, addresses, cards, devices, printers. */
const FIRST_PREFERENCES = JSON.stringify({
  session: { restore_on_startup: 1 },
  credentials_enable_service: false,
  autofill: { profile_enabled: false, credit_card_enabled: false },
  hardware: { screen_capture_enabled: false },
  printing: { enabled: false },
  profile: {
    password_manager_enabled: false,
    password_manager_leak_detection: false,
    default_content_setting_values: { automatic_downloads: ALLOWED, usb_guard: REFUSED, serial_guard: REFUSED, hid_guard: REFUSED, bluetooth_guard: REFUSED }
  }
});

/** As Chrome's own user, with nothing of the program's environment. */
const AS_BROWSER = `set -eu
umask 077
program="$1" profile="$2" languages="$3"
cd "$HOME"
if [ "$profile" = fresh ]; then rm -rf temporary; profile=temporary; fi
find "$TMPDIR" -mindepth 1 -delete
rm -rf bin
mkdir -p bin "$profile/Default"
# A page that opens another application: Chrome asks about it, where nobody
# sees that, unless it is itself what the system opens such an address with.
printf '#!/bin/sh\necho yes\n' > bin/xdg-settings
printf '#!/bin/sh\n' > bin/xdg-open
chmod +x bin/*
# The program opens its tabs by itself; a lock of a browser that was killed is nobody's.
rm -rf "$profile/Default/Sessions" "$profile"/Singleton*
[ -e "$profile/Default/Preferences" ] || printf '%s' '${FIRST_PREFERENCES}' > "$profile/Default/Preferences"
exec "$program" ${CHROME_FLAGS.join(" ")} --user-data-dir="$HOME/$profile" --accept-lang="$languages"`;

/** As root, in a view of the disk only this browser has. */
const IN_OWN_MOUNTS = `set -eu
dir="$1" home="$2" user_home="$3" from="$4" to="$5" program="$6" profile="$7" zone="$8" languages="$9" as_browser="\${10}"
map="X-mount.idmap=u:\${from%:*}:\${to%:*}:1 g:\${from#*:}:\${to#*:}:1"
# An older system has no such mounts: pages are shown there, files of the user are not.
mount --bind -o "$map" "$home/Downloads" ${MACHINE_BROWSER_DOWNLOADS} 2>/dev/null ||
  { mount --bind "$dir.downloads" ${MACHINE_BROWSER_DOWNLOADS}; echo "Downloads stay with the browser." >&2; }
mount --bind "$dir.tmp" ${MACHINE_BROWSER_TMP}
for folder in "$user_home" /tmp; do
  mount --bind -o "ro,$map" "$folder" "$folder" 2>/dev/null || echo "Files in $folder are not shown." >&2
done
echo 900 > /proc/self/oom_score_adj
exec 3<&0 4>&1 </dev/null >/dev/null
exec setpriv --reuid "\${to%:*}" --regid "\${to#*:}" --init-groups --inh-caps=-all env -i HOME="$dir" TMPDIR=${MACHINE_BROWSER_TMP} XDG_RUNTIME_DIR=${MACHINE_BROWSER_TMP} \\
  PATH="$dir/bin:/usr/bin:/bin" LANG=C.UTF-8 LANGUAGE="\${languages%%,*}" TZ="$zone" /bin/bash -c "$as_browser" browser "$program" "$profile" "$languages"`;

const quoted = (script: string): string => `'${script.replace(/'/g, "'\\''")}'`;

/** The helper's functions; `install` puts the browser itself on the machine. */
export function machineBrowserFunctions(install: string, installed: string): string {
  return `BROWSER_USER=${MACHINE_BROWSER_USER}
BROWSER_DIR=${MACHINE_BROWSER_DIR}
# Held by every browser that runs, and alone by what installs one.
BROWSER_LOCK=/run/accordagents-browser.lock
browser_program() {
  if [ -x /opt/google/chrome/chrome ]; then echo /opt/google/chrome/chrome
  elif [ -x /usr/local/bin/chromium ]; then readlink -f /usr/local/bin/chromium
  else return 1
  fi
}
# The service whose program asks: it made both ends this was started with
# (a member's command can start the helper, but not with a pipe of the
# program's), and it is the main process of a service the watchdog looks after.
browser_service() {
  local made='my $c = getsockopt(STDIN, 1, 17) or exit 1; print unpack("i", $c)' pid other service
  pid="$(perl -e "$made" <&0)" && other="$(perl -e "$made" <&3)" && [ "$pid" = "$other" ] && [ "$pid" -gt 1 ] || return 1
  service="$(sed -n 's#^0::/\\(.*/\\)\\{0,1\\}\\([^/]*\\)\\.service$#\\2#p' "/proc/$pid/cgroup")"
  [ -n "$service" ] && [ -f "${MACHINE_WATCHDOG_CONFIG_DIR}/$service.env" ] || return 1
  [ "$(systemctl show -p MainPID --value "$service.service")" = "$pid" ] && [ "$(stat -c %u "/proc/$pid")" = "\${SUDO_UID:-}" ] || return 1
  echo "$service $pid"
}
browser_asked() { # sets service and pid
  local asked
  exec 3>&1
  asked="$(browser_service)" || { echo "Only the machine's own program opens its browser." >&2; exit ${MACHINE_BROWSER_EXIT.notAsked}; }
  exec 3>&-
  service="\${asked% *}" pid="\${asked#* }"
}
browser_folder() { # sets dir: this service's own, with the browser's user
  id "$BROWSER_USER" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir "$BROWSER_DIR" --shell /usr/sbin/nologin "$BROWSER_USER"
  mkdir -p "$BROWSER_DIR" ${MACHINE_BROWSER_DOWNLOADS} ${MACHINE_BROWSER_TMP}
  dir="$BROWSER_DIR/$service"
  install -d -m 700 -o "$BROWSER_USER" -g "$BROWSER_USER" "$dir"
}
browser_start() {
  local profile="\${1:-}" zone="\${2:-}" languages="\${3:-}" service pid dir program home user_home
  case "$profile" in kept|temporary|fresh) ;; *) echo "Not a profile." >&2; exit 2 ;; esac
  [[ "$zone" =~ ^[A-Za-z0-9_+/-]{1,64}$ ]] && [[ "$languages" =~ ^[A-Za-z0-9-]{2,24}(,[A-Za-z0-9-]{2,24}){0,9}$ ]] || { echo "Not a time zone and languages." >&2; exit 2; }
  browser_asked
  exec 9<>"$BROWSER_LOCK"
  flock -s 9
  program="$(browser_program)" || { echo "No browser is installed." >&2; exit ${MACHINE_BROWSER_EXIT.notInstalled}; }
  browser_folder
  exec 8<>"$BROWSER_DIR/$service.lock"
  flock -w 10 -x 8 || { echo "The browser is open already." >&2; exit ${MACHINE_BROWSER_EXIT.busy}; }
  # One process of a user reads another's memory where this is off; Chrome's
  # own sandbox needs the other (Ubuntu keeps it from programs it does not know).
  if [ "$(sysctl -n kernel.yama.ptrace_scope 2>/dev/null)" = 0 ]; then sysctl -q -w kernel.yama.ptrace_scope=1; fi
  if [ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ]; then sysctl -q -w kernel.apparmor_restrict_unprivileged_userns=0; fi
  user_home="$(getent passwd "$SUDO_UID" | cut -d: -f6)"
  home="$(tr '\\0' '\\n' < "/proc/$pid/environ" | sed -n 's/^HOME=//p' | head -1)"
  [ -d "$home" ] || home="$user_home"
  setpriv --reuid "$SUDO_UID" --regid "$SUDO_GID" --init-groups mkdir -p "$home/Downloads" || true
  # Beside its folder, not in it: there the browser's user could have put a link to anywhere.
  install -d -m 700 -o "$BROWSER_USER" -g "$BROWSER_USER" "$dir.downloads" "$dir.tmp"
  exec systemd-run --scope --quiet --collect --unit="accordagents-browser-$service-$$" -- unshare -m --propagation private /bin/bash -c ${quoted(IN_OWN_MOUNTS)} browser \\
    "$dir" "$home" "$user_home" "$SUDO_UID:$SUDO_GID" "$(id -u "$BROWSER_USER"):$(id -g "$BROWSER_USER")" "$program" "$profile" "$zone" "$languages" ${quoted(AS_BROWSER)}
}
# Installs the browser, or its newer release once a week, while none runs.
browser_setup() {
  local marker="$BROWSER_DIR/installed" has=yes
  browser_program >/dev/null || has=""
  if [ -n "$has" ] && [ "$(cat "$marker" 2>/dev/null)" = "${installed}" ] && [ -n "$(find "$marker" -mtime -7)" ]; then return 0; fi
  exec 9<>"$BROWSER_LOCK"
  if [ -n "$has" ]; then flock -n -x 9 || return 0; else flock -x 9; fi
  (
${install.split("\n").map((line) => `    ${line}`).join("\n")}
  )
  # A page in any script and with emoji reads as on a computer.
  apt-get install -y -qq fonts-liberation fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji || true
  mkdir -p "$BROWSER_DIR"
  echo "${installed}" > "$marker"
}
# Every sign-in and all site data of this service's browser, which its
# program has closed.
browser_clear() {
  local service pid dir
  browser_asked
  browser_folder
  exec 8<>"$BROWSER_DIR/$service.lock"
  flock -w 10 -x 8 || { echo "The browser is still open." >&2; exit ${MACHINE_BROWSER_EXIT.busy}; }
  rm -rf "$dir" "$dir.tmp"
}`;
}
