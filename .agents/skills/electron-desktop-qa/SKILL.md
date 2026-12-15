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

## Check the affected behavior in Electron

Use the Electron renderer over CDP. A browser pointed at Vite has no Electron preload. For the supported CDP helpers and platform-specific recipes, see [Inspecting the running desktop app](../../../docs/inspecting-the-desktop-app.md).

1. Check for an existing target with `curl -fsS --max-time 2 http://127.0.0.1:9222/json`. Reuse it when the window has loaded the changed code and the check is safe for that profile. A matching title or checkout alone cannot establish that. For renderer changes confirm Vite applied the update or reload the rebuilt renderer. Main and preload changes need a new process or a reloaded preload, as applicable. Use an isolated instance for another build, fixture data or actions that would disturb the user's work.
2. Build the affected output if stale. For an isolated instance, choose an unused port and a fresh profile. From the checkout under test, for example:

   ```bash
   qa_profile=$(mktemp -d)
   ACCORDAGENTS_QA_BACKGROUND=1 ACCORDAGENTS_USER_DATA_DIR="$qa_profile" node_modules/.bin/electron . \
     --user-data-dir="$qa_profile" --remote-debugging-port=9223 --use-mock-keychain \
     --disable-backgrounding-occluded-windows --disable-renderer-backgrounding \
     --disable-background-timer-throttling
   ```

   `ACCORDAGENTS_QA_BACKGROUND=1` keeps the copy out of the user's way: on macOS it runs without a Dock icon, never becomes the active app and opens its windows behind theirs, fully transparent and letting clicks through, so they never see it, while CDP clicks, typing and screenshots work as usual. Leave it out only for an instance the user asked to use themselves. When a check depends on the window having focus, enable CDP `Emulation.setFocusEmulationEnabled`.
   The macOS mock keychain avoids credential prompts for disposable UI checks. For a keychain integration test use a dedicated QA environment with a real keychain. On a headless Linux worker run Electron under `xvfb-run -a` with `--no-sandbox`. On a fresh macOS worktree, use the guide's “Validate Electron in a worktree” checks. If the binary or its signature fails, follow that section's repair or same-version fallback.
3. Attach with `scripts/cdp.cjs` on that port. Drive the changed interaction all the way through its visible controls to its observable end result (do not stop at confirming a button, banner, or composer rendered: click, submit, or trigger the flow and assert the resulting state in the live DOM). Capture and inspect a screenshot for an appearance change or when the user requests one. The guide covers background-window captures.
4. Report every check honestly: list every assertion or boolean check that returned `false` or failed alongside its exact detail. Never omit, hide, or summarize away a failed or `false` check as passed.
5. Close the CDP connection and stop what you started for the check: the temporary instance and any Vite server, local hub or headless browser, each by its exact PID, port or profile path. For an instance the user asks to keep, use the guide's “Detached macOS instance for the user” recipe, which stays closed when the user quits. It also covers cleanup of the QA profile and sessions created by the run.

## When the renderer is unreachable

Use the error to choose the next step. A refused connection calls for checking the port and process. For an actual sandbox denial, retry with escalation if this session permits it. On Linux, diagnose display errors with the worker's headless-display setup. macOS signing recovery applies to a failing macOS binary. When the applicable recovery fails, report the exact error, what was verified and which real check remains blocked. Ask the user only if further progress needs their decision or access.
