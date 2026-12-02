---
name: electron-desktop-qa
description: >
  Inspect, screenshot, click, type, or QA the live AccordAgents Electron desktop
  app through Chrome DevTools Protocol. Use this before declaring desktop UI QA
  blocked, especially after localhost, Vite, or CDP commands fail in a sandbox.
---

# Electron Desktop QA

Use this skill for AccordAgents renderer QA, UI bug reproduction, visual checks,
and any task that asks you to see, screenshot, click, type into, scroll, or read
DOM/CSS state in the desktop app.

## Rules

- The Electron renderer via CDP is the source of truth.
- Do not use plain `http://127.0.0.1:5173/` as desktop validation. It lacks the
  Electron preload and can crash or differ from the real app.
- Do not use macOS screenshots, AppleScript, window-focus tricks, or a generic
  browser as a substitute.
- Do not report desktop UI QA as blocked until the escalated CDP path below has
  been attempted and failed.

## Workflow

1. Read `docs/inspecting-the-desktop-app.md` if you need details beyond this
   checklist.
2. Check whether a debuggable app is already available:

   ```bash
   curl -s --max-time 2 http://127.0.0.1:9222/json/version
   ```

3. If localhost access fails with `Operation not permitted`, or Vite fails with
   `listen EPERM`, rerun the same important command with the provider's
   escalation or approval mechanism. For Codex, use
   `sandbox_permissions: "require_escalated"` with a concrete justification.
   On a cloud worker this escalation is unavailable: remote runs use
   `approval_policy=never` and nothing can answer the prompt. Do not ask for it
   there — if a command needs escalation on a worker, report that instead.
4. Prefer a separate production Electron launch before using Vite:

   ```bash
   npm run build
   node_modules/.bin/electron . --remote-debugging-port=9222
   ```

   **On Linux (cloud worker)** there is no display, so wrap the launch in Xvfb
   and skip the macOS repair section below:

   ```bash
   xvfb-run -a node_modules/.bin/electron --remote-debugging-port=9222 . \
     --no-sandbox
   ```

   If `xvfb-run` or Chrome is missing, run Settings → Cloud Runs → Set up (or
   the doctor's `headless-display` / `browser` fixes) before retrying. A cloud
   run validates the **Linux** build: that is real evidence for renderer,
   layout, and flow work, and it is not evidence about macOS main-process
   behavior, native modules, signing, or packaging. Say which you validated.

   Keep the Electron command running while you test. If port 9222 is occupied,
   use another port such as 9223 and pass that port to `attach({ port: 9223 })`.
   When the user asks for an instance that must survive the turn, use the
   detached `launchctl` recipe below instead of `nohup`.

5. Verify attachment and capture proof:

   ```bash
   curl -s --max-time 2 http://127.0.0.1:9222/json/version
   node scripts/screenshot.cjs qa-initial.png
   ```

6. Inspect the live renderer with `scripts/cdp.cjs`, not source guesses:

   ```js
   const { attach } = require("./scripts/cdp.cjs");

   (async () => {
     const app = await attach();
     const state = await app.evaluate(`(() => ({
       title: document.title,
       text: document.body.innerText.slice(0, 4000),
       buttons: [...document.querySelectorAll("button")].map((b, i) => ({
         i,
         text: b.innerText,
         aria: b.getAttribute("aria-label"),
         title: b.getAttribute("title"),
         disabled: b.disabled,
         cls: b.className
       })).slice(0, 100)
     }))()`);
     console.log(JSON.stringify(state.result.value, null, 2));
     app.close();
   })();
   ```

7. Drive the behavior under test through visible UI flows. It is fine to use CDP
   JavaScript to click and fill elements, but do not bypass the workflow you are
   trying to prove.
8. Save screenshots under `screenshots/qa-*.png` and inspect them before
   reporting.
9. Stop only temporary Electron processes or tool sessions you started. Leave
   a user-requested detached instance running and report its label, port,
   profile directory, and log path.

## Worktree Electron Check

Before launching a fresh worktree on macOS, require both files:

```bash
test -f node_modules/electron/path.txt
test -x node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
codesign --verify --deep --strict --verbose=2 \
  node_modules/electron/dist/Electron.app
```

An npm 11 `allowScripts` warning is advisory; it does not prove that Electron's
postinstall was skipped. When the binary is missing or incomplete, rebuild once
with visible script output, then repeat all three checks:

```bash
npm rebuild electron --foreground-scripts
```

Do not trust the success line without the file and signature checks. If the
worktree binary is still incomplete, follow the same-version fallback in
`docs/inspecting-the-desktop-app.md` instead of looping on rebuild.

## Isolated Worktree Launch And Restart

When the current AccordAgents app is hosting the chat you are using, do not quit
or restart it. Launch a separate worktree instance with its own user-data
directory and debug port.

Use the app-supported user-data override rather than the default profile:

```bash
ACCORDAGENTS_USER_DATA_DIR=/private/tmp/accordagents-qa-<name> \
  node_modules/.bin/electron --remote-debugging-port=9223 . \
  --disable-backgrounding-occluded-windows \
  --disable-renderer-backgrounding \
  --disable-background-timer-throttling
```

For a known staging profile, reuse that exact directory only when the test needs
its settings. Otherwise create a fresh `/private/tmp/accordagents-qa-*`
directory. Keep the command session running while the user or QA flow uses the
instance.

Before restarting an isolated instance, identify it by both the debug port and
the worktree/user-data path. Never use broad commands such as `pkill -f electron`
or kill `/Applications/AccordAgents.app` when it is the chat host.

```bash
ps -axo pid,ppid,command | rg "remote-debugging-port=9223|accordagents-qa-|/path/to/worktree"
```

Kill only the PIDs that match the isolated instance you started. If in doubt,
leave the process running and ask the user. Never stop or restart a
launchd-detached instance by PID; use `launchctl bootout` or
`launchctl kickstart -k` from the section below.

## macOS Electron Launch Repair

On macOS, a worktree `node_modules/electron/dist/Electron.app` can be missing,
incomplete, or blocked by Gatekeeper. Symptoms include:

- `spawn ... Electron.app/Contents/MacOS/Electron ENOENT`
- Electron starts, then exits with `SIGKILL`
- `node_modules/electron/dist/Electron.app` disappears after launch
- `/usr/bin/log show` reports `ASP: Security policy would not allow process`,
  `has no CMS blob`, `Unrecoverable CT signature issue`, or `notarization ...
  revoked`

Repair only the worktree-local Electron dependency:

```bash
npm rebuild electron
codesign --verify --deep --strict --verbose=2 node_modules/electron/dist/Electron.app
spctl -a -vv node_modules/electron/dist/Electron.app
```

If Gatekeeper reports a revoked or invalid Electron build, ad-hoc sign only that
local development Electron app and clear extended attributes:

```bash
codesign --force --deep --sign - node_modules/electron/dist/Electron.app
xattr -cr node_modules/electron/dist/Electron.app
codesign --verify --deep --strict --verbose=2 node_modules/electron/dist/Electron.app
```

Then relaunch with the isolated worktree command above and verify CDP with
escalation if the sandbox cannot read localhost:

```bash
curl -s --max-time 2 http://127.0.0.1:9223/json/version
```

## Detached macOS Instance

When the user needs to keep using a separate instance after the agent shell
exits, use a named `launchd` job:

```bash
REPO_ROOT="$(git rev-parse --show-toplevel)"
QA_DIR="$(mktemp -d /private/tmp/accordagents-qa.XXXXXX)"
QA_PORT=9340 # Choose a port not used by any existing AccordAgents instance.
QA_LABEL="com.accordagents.qa-$QA_PORT"
QA_LOG="$QA_DIR/electron.log"
QA_PLIST="$QA_DIR/$QA_LABEL.plist"
NODE_BIN="$(command -v node)"
ELECTRON_CLI="${ELECTRON_CLI:-$REPO_ROOT/node_modules/electron/cli.js}"
test -f "$ELECTRON_CLI"
```

Before loading the job, require both the CDP port and launchd label to be
unused. Both checks below must fail with connection-refused/not-found. If either
succeeds, choose another pair; never remove a job you did not start. If the
label is your own job showing `not running` because the user quit it, reopen it
with `launchctl kickstart "gui/$(id -u)/$QA_LABEL"`; `launchctl bootstrap`
fails on a label that is already loaded.

```bash
curl -fsS --max-time 2 "http://127.0.0.1:$QA_PORT/json/version"
launchctl print "gui/$(id -u)/$QA_LABEL"
```

Then write the job definition and load it:

```bash
"$NODE_BIN" -e '
  const [label, log, dir, ...args] = process.argv.slice(1);
  process.stdout.write(JSON.stringify({
    Label: label,
    ProgramArguments: args,
    EnvironmentVariables: { ACCORDAGENTS_USER_DATA_DIR: dir },
    RunAtLoad: true,
    KeepAlive: false,
    ProcessType: "Interactive",
    ExitTimeOut: 5,
    StandardOutPath: log,
    StandardErrorPath: log
  }));
' -- "$QA_LABEL" "$QA_LOG" "$QA_DIR" \
  "$NODE_BIN" "$ELECTRON_CLI" \
  --remote-debugging-port="$QA_PORT" "$REPO_ROOT" \
  --user-data-dir="$QA_DIR" \
  --disable-backgrounding-occluded-windows \
  --disable-renderer-backgrounding \
  --disable-background-timer-throttling \
  | plutil -convert xml1 -o "$QA_PLIST" -
launchctl bootstrap "gui/$(id -u)" "$QA_PLIST"
```

Never start the instance with `launchctl submit`: it always creates a job that
launchd restarts whenever its process exits, so the instance reopens every time
the user quits it. With `KeepAlive` off, the app stays closed once it exits for
any reason, and the job stays loaded as `not running` with its last exit code
until you boot it out. `ExitTimeOut` force-quits the app 5 seconds after a stop
request, because it does not reliably exit on SIGTERM alone. Restart it after a
rebuild with `launchctl kickstart -k "gui/$(id -u)/$QA_LABEL"`. Never pass
`node_modules/.bin/electron` to `launchctl`: its `#!/usr/bin/env node` wrapper
fails under launchd's restricted `PATH`. `nohup` is also not sufficient under
provider session cleanup.

Verify `launchctl print "gui/$(id -u)/$QA_LABEL"`, the CDP version endpoint,
and an `AccordAgents` page target before reporting success. If the job shows
`not running`, the app already exited; read `$QA_LOG` and the last exit code.
The profile can contain provider state and the launch log is not rotated, so do
not leave a temporary job running longer than the QA session. Stop it only with
`launchctl bootout "gui/$(id -u)/$QA_LABEL"`; never use broad Electron kills.
Confirm that the exact CDP port is closed, then move the recipe-created profile
to Trash; the block finds the profile from the job itself:

```bash
QA_PLIST="$(launchctl print "gui/$(id -u)/$QA_LABEL" | sed -n 's/^[[:space:]]*path = //p' | head -1)"
QA_DIR="$(dirname "$QA_PLIST")"
case "$QA_DIR" in
  /private/tmp/accordagents-qa.*) ;;
  *) echo "Refusing: $QA_LABEL is not a recipe-created QA job ($QA_PLIST)" >&2; exit 1 ;;
esac
launchctl bootout "gui/$(id -u)/$QA_LABEL"
for attempt in 1 2 3 4 5; do
  curl -fsS --max-time 1 "http://127.0.0.1:$QA_PORT/json/version" >/dev/null 2>&1 || break
  sleep 1
done
if curl -fsS --max-time 1 "http://127.0.0.1:$QA_PORT/json/version" >/dev/null 2>&1; then
  echo "QA port $QA_PORT is still open; refusing profile cleanup" >&2
  exit 1
fi
mv -- "$QA_DIR" "$HOME/.Trash/"
```

Leave both the job and profile in place when the user asked to keep using the
instance, and tell them that quitting the app closes it for good; run this
cleanup only after they say it is no longer needed.

When a QA run is over, remove the Claude Code session folders its members left
in the User's `~/.claude/projects` (one per working folder a member ran in):
pass the QA root, never a folder the User works in; it lists first, `--yes`
removes:

```bash
node scripts/qa-cleanup-claude-projects.mjs --root "$QA_ROOT"        # QA profile and project folders
node scripts/qa-cleanup-claude-projects.mjs --root "$QA_ROOT" --yes
```

`--orphans` removes the folders of temporary working folders that no longer
exist. A test or development instance (its own `ACCORDAGENTS_USER_DATA_DIR`,
or the app run from source) leaves a working `accord_agents` entry in
`~/.gemini/config/mcp_config.json` as it is: every proxy is the same bridge, so
the User's installed app keeps its entry.

## Blocked Standard

Only report `BLOCKED` for live desktop QA after all are true:

- Existing CDP check failed.
- Separate production Electron launch failed, or launched but CDP could not be
  reached.
- The failed localhost or launch command was retried with escalation/approval.
- Worktree Electron installation was verified or repaired using the file checks
  above.
- Worktree Electron ENOENT/SIGKILL/Gatekeeper failures were repaired or ruled
  out using the macOS Electron launch repair checklist above.
- The final report names the exact commands tried and the exact errors.

If this standard is not met, keep working the CDP launch path instead of
substituting another browser or saying visual QA is impossible.
