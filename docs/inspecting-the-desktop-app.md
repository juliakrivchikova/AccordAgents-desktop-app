# Inspecting and driving the desktop app

When you (an AI agent or a human) need to **see**, **screenshot**, **scroll**, **click**, or **read DOM/CSS state** in the running accordagents desktop app — for reproducing UI bugs, verifying fixes, or automated UI checks — use the **Chrome DevTools Protocol** against the Electron renderer. Do not use macOS screencapture, AppleScript, CGWindowList, or any window-focus tricks. Those require accessibility/screen-recording permissions the terminal usually lacks, and they are unreliable.

Electron's renderer process is Chromium. CDP works directly against it.

## When to use this

Reach for this whenever the user asks for any of:

- "Open the desktop app", "see the app", "screenshot the app", "show me the UI"
- "Reproduce this bug", "is the input visible", "is the layout correct"
- "Click X in the app", "type Y into the field", "scroll to Z"
- "What does `<some selector>` look like right now"
- Verifying a renderer-side change without restarting Electron (Vite hot-reloads CSS/JSX)

Skip this for main-process or build issues — those don't need the live UI.

## Fast path for future agents

1. Check whether Electron is already debuggable:

```bash
curl -s --max-time 2 http://127.0.0.1:9222/json
```

If this prints a page target titled `AccordAgents`, attach to that process and do not relaunch anything.

2. If port 9222 is closed but Vite is already running on 5173, reuse Vite and launch only Electron:

```bash
npm run build:main
npx cross-env VITE_DEV_SERVER_URL=http://127.0.0.1:5173 \
  electron . --remote-debugging-port=9222
```

3. If both ports are closed, use the full debug launch in the setup section below.

4. In sandboxed Codex sessions, local port binding or local CDP requests may need escalation. If `vite` fails with `listen EPERM` or CDP `curl` cannot read `127.0.0.1:9222`, rerun the same command with the required sandbox approval instead of switching to macOS window capture.

5. If this workflow still cannot reach or drive the live Electron renderer, stop and ask the user how to proceed. Offer concrete choices: relaunch/quit the desktop app and retry with the debug port, use a renderer mock or browser fixture as a limited fallback, or skip visual verification. Do not silently treat a Vite/browser fixture as desktop-app validation.

6. Prefer the checked-in helpers:

```bash
node scripts/screenshot.cjs app.png
```

For interaction scripts:

```js
const { attach } = require("./scripts/cdp.cjs");

(async () => {
  const app = await attach();
  await app.click("[data-testid='new-chat']");
  await app.fill("[data-testid='new-chat-prompt']", "Message text");
  const state = await app.evaluate(`document.body.innerText`);
  console.log(state.result.value);
  app.close();
})();
```

Use stable selectors such as `data-testid` when they exist. If they do not exist yet, add them as part of UI work rather than relying on fragile text or DOM-depth selectors.

## Setup: launch with remote debugging

The `npm run dev` (and `make dev`) flow does **not** enable CDP by default. Two ways to get it on:

### Option A — one-shot relaunch with the debug flag

If the app isn't already running with port 9222 open and you are not using the current Electron instance as your AccordAgents Chat host, identify the existing instance by its repo path and stop only that exact PID. Never use a broad `pkill -f electron`: it can kill the app hosting the current chat.

```bash
# Relaunch with the debug port
cd /path/to/AccordAgents
npx concurrently -k \
  "vite --host 127.0.0.1" \
  "wait-on tcp:5173 && npm run build:main && \
   cross-env VITE_DEV_SERVER_URL=http://127.0.0.1:5173 \
   electron . --remote-debugging-port=9222"
```

Wait ~6 seconds for Electron to boot, then verify:

```bash
curl -s http://127.0.0.1:9222/json/version
```

If that returns JSON, you're attached.

### Option B — only AccordAgents' SQLite is locked

Don't spawn a second Electron instance against the same `~/Library/Application Support/accordagents/accordagents.sqlite3` — there's a lock. Always quit the existing instance before relaunching with the flag.

## Find the renderer page

CDP exposes one or more "targets" on `http://127.0.0.1:9222/json`. The renderer you want is the one whose `type` is `page` and `title` is `AccordAgents`:

```bash
curl -s http://127.0.0.1:9222/json | jq -r '.[] | select(.type=="page" and .title=="AccordAgents") | .webSocketDebuggerUrl'
```

That WebSocket URL (e.g. `ws://127.0.0.1:9222/devtools/page/<id>`) is what you connect to.

## Drive the app

CDP is JSON-RPC over WebSocket. From Node, use the `ws` module. This repo has `scripts/cdp.cjs`; use it for timed CDP calls, selector waits, clicks, fills, runtime evaluation, and screencast screenshots. If `ws` is not installed, run `npm install ws --no-save` in the repo directory.

The helper exposes:

- `attach()` to connect to the `AccordAgents` page target on port 9222.
- `send(method, params)` for raw CDP calls.
- `evaluate(expression)` for renderer-side JavaScript.
- `waitForSelector(selector)`, `click(selector)`, and `fill(selector, value)` for UI flows.
- `screenshot()` for a live renderer PNG using CDP screencast frames.

Minimal manual helper, if the script is missing:

```js
const http = require("node:http");
const WebSocket = require("ws");

async function attach() {
  const targets = await new Promise((resolve, reject) =>
    http.get("http://127.0.0.1:9222/json", (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve(JSON.parse(body)));
    }).on("error", reject)
  );
  const page = targets.find((t) => t.type === "page" && t.title === "AccordAgents");
  if (!page) throw new Error("AccordAgents page not found among CDP targets");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
  let nextId = 1;
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const onMessage = (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.id !== id) return;
        ws.off("message", onMessage);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      };
      ws.on("message", onMessage);
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { send, close: () => ws.close() };
}

module.exports = { attach };
```

### Common operations

```js
const { attach } = require("./scripts/cdp.cjs");
const fs = require("node:fs");

(async () => {
  const app = await attach();
  const { send } = app;

  // Read DOM / computed styles
  const layout = await send("Runtime.evaluate", {
    expression: `(() => {
      const c = document.querySelector(".chat-composer");
      return c ? JSON.stringify(c.getBoundingClientRect()) : null;
    })()`,
    returnByValue: true,
    awaitPromise: true
  });
  console.log(layout.result.value);

  // Click an element / type / scroll — all expressed as live JS in the page.
  await send("Runtime.evaluate", {
    expression: `document.querySelector("[data-testid='project-session']")?.click()`
  });

  // Screenshot the live window. In Electron, Page.captureScreenshot can hang;
  // prefer scripts/screenshot.cjs or app.screenshot() for reliable screencast captures.
  const shot = await app.screenshot();
  fs.mkdirSync("screenshots", { recursive: true });
  fs.writeFileSync("screenshots/desktop.png", shot.data);

  // Reload (e.g., after a CSS change Vite didn't HMR)
  await send("Page.reload");

  app.close();
})();
```

## Where to save artifacts

Screenshots → `screenshots/<descriptive-name>.png` in the repo root. `screenshots/` is ignored by git.

## Interaction tips

- Treat the Electron renderer as the source of truth. Use CDP runtime evaluation to inspect DOM, computed styles, local UI state, and rendered text.
- For clicks, prefer `app.click(selector)` when testing a user-visible action. For more realistic pointer testing, use CDP `Input.dispatchMouseEvent` with coordinates from `getBoundingClientRect()`.
- For typing into text fields, prefer `app.fill(selector, value)` for deterministic setup. When testing keyboard-specific behavior, focus the field and use `Input.dispatchKeyEvent` or `Input.insertText`.
- For scrolling, run `element.scrollIntoView()` or set `scrollTop` via `evaluate()`, then inspect bounds or take a screenshot.
- For assertions, read the DOM or computed styles with `evaluate()` and print concise JSON. Do not infer UI state only from a screenshot.
- If a screenshot is needed, use `node scripts/screenshot.cjs <name>.png`. The helper uses CDP screencast frames because `Page.captureScreenshot` has timed out in this Electron app. Exception: for a **backgrounded isolated instance**, screencast returns stale/blank frames and you must use the flags + `Page.captureScreenshot` path in "Isolated-instance screenshots" below.
- Close helper WebSocket connections with `app.close()` when a script is done. Do not kill an existing Electron process unless relaunching with `--remote-debugging-port=9222` is necessary.

## Chat and skill QA gotchas

- When validating chat creation or composer behavior, use the visible New chat flow and Start chat button. Do not create a conversation with `window.consensus.createChatConversation()` and then click it from the sidebar as proof of the UI path; that bypasses the renderer's normal `startChat()` state transition and has left the app stuck on `Loading chat` in QA harnesses.
- It is fine to seed saved participants or fixture data through app APIs when setup would otherwise be noisy, but the behavior under test should still be driven through visible UI controls.
- Slash skill discovery is async. After typing `/name`, wait until the picker has a matching option or an explicit empty/error state before asserting that no skill appeared. Early DOM reads can see an empty picker before `skills:search` returns.

## Validate Electron in a worktree

Before launching from a fresh worktree, verify that npm actually installed the
Electron binary:

```bash
test -f node_modules/electron/path.txt
test -x node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
codesign --verify --deep --strict --verbose=2 \
  node_modules/electron/dist/Electron.app
```

An npm 11 `allowScripts` warning is advisory; it does not prove that Electron's
postinstall was skipped. When the binary is missing or incomplete, rebuild once
with foreground output and repeat all three checks:

```bash
npm rebuild electron --foreground-scripts
```

Do not accept the success line as proof: the file and signature checks are the
completion gate.

macOS rejects the Electron 31.7.7 build npm downloads (`spctl -a -vv` says
"notarization indicates this code has been revoked") and removes a fresh
`Electron.app` within seconds of its first launch (seen 2026-12-01/02; the
app's own code and tests are not involved). `npm install`/`npm ci` therefore
signs the development copy again, ad hoc, in the `postinstall` step
(`scripts/sign-dev-electron.mjs`; skipped on CI, never touching release
builds). After `npm rebuild electron` or `node node_modules/electron/install.js`
run `node scripts/sign-dev-electron.mjs` again before launching.

If the worktree copy is still incomplete, do not keep repeating the install.
Use `node_modules/electron/cli.js` from another AccordAgents checkout only after
confirming both checkouts resolve the exact same Electron version:

```bash
FALLBACK_REPO=/path/to/known-good/AccordAgents
test "$(node -p "require('./node_modules/electron/package.json').version")" = \
  "$(cd "$FALLBACK_REPO" && node -p "require('./node_modules/electron/package.json').version")"
ELECTRON_CLI="$FALLBACK_REPO/node_modules/electron/cli.js"
```

The fallback supplies only the Electron runtime; the final app path passed to
Electron must still be the worktree under test.

## Isolated-instance screenshots (backgrounded window throttling)

When the live app is the AccordAgents Chat host you must not disturb, QA a **separate** isolated
instance instead of the running one:

```bash
DIR=$(mktemp -d /tmp/accord-qa.XXXX)
VITE_DEV_SERVER_URL=http://127.0.0.1:5173 \
  node_modules/.bin/electron . --user-data-dir="$DIR" --remote-debugging-port=9223 \
  --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling
```

- Use a **distinct port and `--user-data-dir`** so you avoid the SQLite lock and never touch the host's data.
- For live source-change QA, keep Vite running on port 5173 and pass `VITE_DEV_SERVER_URL` as shown. For packaged/dist QA, run `make build` first and omit `VITE_DEV_SERVER_URL`.
- The backgrounding flags are not optional. An **unfocused/occluded** Electron window gets its compositor
  throttled, so it produces no new frames. Symptoms: `scripts/screenshot.cjs` (screencast) returns a **stale or
  blank frame** — often byte-for-byte identical across retries — and a raw `Page.captureScreenshot` **times out**,
  even though `evaluate()` shows the DOM fully updated and `elementFromPoint` returns the expected element. The
  page is fine; only paint is throttled. Launching with the three flags above keeps it compositing while
  unfocused, after which `Page.captureScreenshot` returns a correct raster.
- Always confirm the result from the DOM (`innerHTML`, computed `color`/`backgroundColor`) — do not trust the
  image alone, especially if you suspect a stale frame.
- Stop **only your own** instance when done: match by your unique `--user-data-dir`/port
  (`pgrep -f "user-data-dir=/tmp/accord-qa"`) and `kill` those pids. Never `pkill -f electron` — that kills the
  chat host you are talking through.

## Detached macOS instance for the user

Use this when the user asks for a test instance that must remain open after the
agent shell exits. `nohup` is not sufficient under provider session cleanup.
Launch a named `launchd` job with an absolute Node executable, a dedicated
profile, a unique CDP port, and explicit logs:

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

Before loading the job, confirm that both the port and label are unused. If
either command succeeds, choose another port and label; never remove a job you
did not start:

```bash
curl -fsS --max-time 2 "http://127.0.0.1:$QA_PORT/json/version"
launchctl print "gui/$(id -u)/$QA_LABEL"
```

Both checks should fail with connection-refused/not-found. If the label check
finds your own job as `not running` because the user quit it, reopen that
instance with `launchctl kickstart "gui/$(id -u)/$QA_LABEL"` instead of loading
a new one; `launchctl bootstrap` fails on a label that is already loaded.
Otherwise write the job definition and load it:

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

Never start the instance with `launchctl submit`. That command always creates a
job that launchd restarts whenever its process exits, so the instance reopens
every time the user quits it and the user cannot get rid of it. This job has
`KeepAlive` off: once the app exits, whether the user quit it, it crashed or a
process was killed, it stays closed. The job stays loaded as `not running`, with
its last exit code, until you boot it out, so the label stays reserved and a
failed start leaves evidence. `ExitTimeOut` makes launchd force-quit the app 5
seconds after a stop request, because the app does not reliably exit on SIGTERM
alone. To restart it after a rebuild, use
`launchctl kickstart -k "gui/$(id -u)/$QA_LABEL"`.

Do not pass `node_modules/.bin/electron` to `launchctl`: that wrapper uses
`#!/usr/bin/env node`, while a launchd job normally has only
`/usr/bin:/bin:/usr/sbin:/sbin` in `PATH`, so it exits `127` with
`env: node: No such file or directory`.

Verify both the job and the real renderer before reporting success:

```bash
launchctl print "gui/$(id -u)/$QA_LABEL" | rg "state =|pid =|last exit code"
curl -sS --retry 10 --retry-connrefused --retry-delay 1 --max-time 2 \
  "http://127.0.0.1:$QA_PORT/json/version"
curl -sS --max-time 2 "http://127.0.0.1:$QA_PORT/json" | \
  jq -r '.[] | select(.type=="page") | .title'
```

If the job shows `not running`, the app already exited; read `$QA_LOG` and the
last exit code before reporting.

Report the label, port, profile directory, and log path. Leave the job
running when the user asked to use it, and tell them that quitting the app
closes it for good. Stop every temporary QA job before you finish. For a
temporary QA job, remember that the profile can contain provider state and the
launch log is not rotated. Stop only the exact label, confirm its CDP port is
closed, then move the recipe-created profile to Trash. The block finds the
profile from the job itself, so it works after the shell variables are gone:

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
instance; clean them up only after they say it is no longer needed.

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
the User's installed app keeps its entry. Its Antigravity members then reach
the app through the installed app's `geminiMcpProxy.js`, not the worktree's:
to QA a change to that proxy itself, point the entry at the worktree's build
by hand for the QA and put the installed form back after it.

## Sanity check

When the user asks "can you see the app?", run:

```bash
curl -s http://127.0.0.1:9222/json | jq -r '.[] | select(.type=="page") | .title'
```

If it prints `AccordAgents`, you're attached. Otherwise relaunch per Option A.

## Testing the updater

A real install needs a signed release build, but everything up to the install
runs in an unpackaged build against a local feed:

- `node scripts/update-feed-qa.cjs 18765` answers like `update.electronjs.org`;
  publish a release with `curl "http://127.0.0.1:18765/__control?repo=juliakrivchikova/AccordAgents-Beta-Releases&latest=1.11.15-beta.9"`,
  and use `down`, `downloadMs` and `failDownload` for the failure paths.
- Launch the isolated instance with `ACCORDAGENTS_TEST_UPDATE_FEED=http://127.0.0.1:18765`
  (honored only when unpackaged) and `ACCORDAGENTS_UPDATE_CHECK_INTERVAL_MS=10000`
  (the hourly check every 10 s). The app then uses a stand-in native updater
  (`src/main/services/appUpdateTestFeed.ts`) that keeps Squirrel.Mac's rules: a
  check that finds nothing clears the ready update, and a check while Squirrel
  is idle deletes the staged download. A restart logs `app-update-test-install`
  with the release it would install (or `app-update-test-install-failed`) and
  quits the instance.
- Native sheets (the update prompt, "Members are working") cannot be clicked
  through CDP. Add `NODE_OPTIONS="--require <repo>/scripts/qa-dialog-stub.cjs"`
  and `--inspect=<port>` to the launch; then, in the main process inspector,
  `globalThis.__qaList()` shows each sheet (text, buttons, parent window) and
  `globalThis.__qaAnswer(i, buttonIndex)` answers it.
- Read the outcome in `<profile>/debug-logs/<date>.jsonl`: every step is an
  `app-update-*` event. Reach main-process state the IPC handlers close over
  (`desktopApp`, the restart gate) by reading the `[[Scopes]]` of
  `require("electron").ipcMain._invokeHandlers.get("app-update:restart")` with
  `Runtime.getProperties`.
- A real Haiku turn makes members "working" for the members question; check
  that no CLI process outlives "Restart now".

## What NOT to do

- **Don't** `screencapture`, `osascript`, AppleScript, CGWindowList, or any other macOS UI capture API. They require permissions the terminal usually lacks and they target the wrong window.
- **Don't** curl `http://127.0.0.1:5173/` expecting to see the app. That's just Vite's bundle for the renderer — it has no Electron preload, so the React app crashes when loaded outside Electron.
- **Don't** spawn a second Electron instance against the live SQLite DB. Quit the current one first.
- **Don't** hand-write screenshots into the repo root. Use `screenshots/`.
