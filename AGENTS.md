# Repository Guidelines

> The parity requirements below are this product's invariants. `docs/parity-requirements.md` holds them in full, with the standing decisions and the only list of approved exceptions; an exception is approved by the User personally, never by an engineer, a review or an accord. Where this file or anything else conflicts with that document, the document is right. Before changing behavior that a requirement or standing decision covers (participants and what the user sees and controls for one, cloud runs and workers, data moving between devices and the server, git worktrees, the terminal panel, the project files tree), read that section of the document and its approved exceptions.

## Product invariants: parity

**1. A participant that runs in the cloud must behave exactly like one that runs locally.** Same controls, same feedback, same capabilities, same consequences for the same action. Transport, provisioning and authentication may differ; what the user does, sees and gets must not.

**2. Working with one participant in AccordAgents Chat must feel like working with that agent through its own dedicated CLI.** AccordAgents mirrors the CLI's current behavior: output rendering and streaming, permissions and approvals, sandboxing, model selection, sessions and resume, compaction, goals, skills and rules, MCPs and tools, cancellation, errors, warnings and user controls. The user should not have to learn different single-agent behavior because the agent runs inside AccordAgents.

Both are stated by the User. An unapproved divergence from either is a defect, not a design decision: fix it, or bring the proposed exception to the User for approval before listing it in `docs/parity-requirements.md`. Track an unresolved defect as a defect. A change that touches participant, cloud or sync behavior is checked against both requirements before it is done.

The dedicated CLI is the source of truth: do not invent app-specific semantics for a single participant where the CLI already defines them. CLI behavior evolves, so check its current behavior when implementing or revisiting a feature. If multi-participant coordination really requires a difference, keep it as narrow as possible, make it visible to the user, document why it exists, and add verification for both the parity path and the divergence.

**Approved exception — code delivery from the cloud.** A participant running in the cloud hands over code changes the way a remote colleague does: it pushes a branch and opens a GitHub pull request. It does not write into the user's working tree, and there is deliberately no automatic write-back from the worker mirror. Credentials for that come from the user's Settings environment variables, which apply to cloud participants exactly as they do to local ones. Recorded in `docs/parity-requirements.md`.

**AccordAgents does not manage git worktrees.** The app never creates, moves, or deletes a worktree — not locally, not on a cloud worker, not per participant, not per run. When a task needs isolation, the User asks the participant for it and the participant creates the worktree itself with ordinary git commands, exactly as it would in its dedicated CLI. Do not propose or build app-managed worktrees; do not let any app operation destroy a participant-created worktree or its uncommitted changes on its own (the User may still delete such a project copy herself in Settings, where it is marked). Recorded in `docs/parity-requirements.md`.

**Nothing new goes around the User's server.** Every feature that moves data or commands between the desktop, the phone, the server and machines goes through the User's server by default. A path around it (SSH, rsync or scp, a direct connection between devices, a third-party relay, or an outside service used to carry data between devices) needs a weighty reason and the User's personal approval *before* it is built: bring her the reason and how the same thing would work through the server; never build it and report it afterwards. No engineer, review or accord approves it. The SSH paths that exist today are setup and maintenance only and must not be made to carry anything else; their list is in `docs/parity-requirements.md` ("Every device talks only to the User's own server"). Recorded in `docs/parity-requirements.md`.

## Hard stops (never skip, even after compaction)

- **Guard tests:** never weaken, rewrite, or delete a failing pre-existing guard test to match changed behavior. Stop, show the User the old test name, its assertion, and any matching decision in `docs/`, and change it only after explicit confirmation.
- **Parity and recorded decisions:** follow the parity invariants and standing decisions in `docs/parity-requirements.md` above; never add an unapproved exception.
- **Target-runtime verification:** verify packaging, Electron Forge, mobile PWA, worker, or main/preload config changes in the real target runtime (built/packaged app or deployed runtime), not only via dev server or regex over config text.
- **Loosened rules and static config contracts:** test negative and foreign inputs whenever removing a prefix or broadening a matcher; derive static config contract tests from the real code owner instead of a second hand-typed array.
- **Review manifest gate:** before opening a PR (`gh pr create`) or pushing to a shared branch (`beta`, `main`), complete the verification required by "Verifying changes" below (including separate CLI review where that section asks for one), then record and verify the SHA-bound receipt on the exact committed `HEAD` with `npm run review:manifest -- --base origin/beta --committed-only --write-status` followed by `npm run review:manifest -- --base origin/beta --committed-only --check-status --strict` (enforced by `scripts/harness-guard.mjs` via `.agents/hooks.json`, `.claude/settings.json`, and `.codex/hooks.json`; Codex activates project hooks only after trusting them once via `/hooks`, and again if a hook command changes). Any new commit (including a merge onto `beta`) invalidates the receipt and requires recording a fresh receipt after re-verifying the delta.

## Project Structure & Module Organization

This is an Electron desktop app built with TypeScript, React, and Vite. Main-process code lives in `src/main`, with service classes under `src/main/services`. The preload bridge is in `src/preload`, shared types and utilities are in `src/shared`, and the React renderer is in `src/renderer`. Renderer assets belong in `src/renderer/assets`. The app-wide style entrypoint is `src/renderer/styles/app.css`, which imports foundation/theme files and view-specific CSS under `src/renderer/styles/views`. Build output goes to `dist`; do not edit generated files by hand.

The project limit is 1000 lines per source file and 400 for TypeScript files under `src/renderer`; a service that outgrew one file is a facade (`chat.ts`) and a folder of parts (`chat/`). Read `docs/code-structure.md` before adding to a service, `main.ts`, the phone app or a big test.

For chat role presets, saved participants, and runtime participant sessions, read `docs/chat-roles-and-participants.md` before changing role or participant behavior.

`cliAgents.ts` and `cliAgents/`: how each CLI is run; read `docs/chat-roles-and-participants.md` before changing a provider.

For chat concurrency and cancellation changes, treat `src/main/services/chat.ts` and its parts in `chat/`, `src/shared/chatRunState.ts`, chat storage summaries, and the renderer chat UI as one contract. Active chat runs are tracked with `metadata.activeRunIds`; `metadata.running` and `metadata.runId` are compatibility fields. Chat conversation mutations from concurrent runs must go through the `ChatService` mutation queue rather than direct stale snapshots.

`AppBridge` in `src/shared/types/appBridge.ts` is the whole IPC surface. A new IPC route changes all three layers plus that type: its handler in `src/main/desktopApp/ipc/`, its method in `src/preload/index.ts` and the renderer call sites. The renderer reaches the main process only through `window.consensus` (typed by `src/preload/global.d.ts`) and has no Node access (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`).

Conversations are stored in a SQLite database at `userData/accordagents.sqlite3`. Storage shells out to the `sqlite3` CLI; there is no native binding.

`src/shared/warnings.ts` is shared because the main process (writing warnings during a run) and storage (reading old conversations) must produce identical sanitized output. `sanitizeWarningText` summarizes raw CLI diagnostics in one line and drops obsolete warnings. A warning pushed into `conversation.metadata.warnings` is already a clean sentence; sanitization is the safety net, not the formatter.

The rest of the architecture (processes and builds, the main-process services, the renderer, how conversations persist) is in `docs/code-structure.md`.

## Build, Test, and Development Commands

Prefer the Makefile aliases when working locally:

- `make install`: install Node dependencies with `npm install`.
- `make dev`: run the Vite dev server and launch Electron. It builds main first (`npm run build:main`), because Electron loads the compiled main and preload from `dist/main` even in dev.
- `make start`: build the app and run Electron from `dist`.
- `make build`: `npm run build` (main process and its esbuild bundle, the native Antigravity MCP proxy, renderer, phone app, machine, hub and whisper bundles). The proxy needs `rustc` and whisper needs `cmake`; without them a local build skips them, while CI and release builds fail (`scripts/build-gemini-mcp-proxy.mjs`, `scripts/build-whisper.mjs`).
- `make typecheck`: run strict TypeScript checks.
- `make clean`: remove `dist`.
- `npm run signed:mac-arm64`: build the signed and notarized macOS arm64 DMG; follow `SIGN.md` when a user asks for a signed DMG.
- `npm run test:cloud-runs`: build the main process and renderer component harness, then run AWS worker tests followed by the full renderer component suite. Use this for cross-cutting changes to cloud runs.

Equivalent npm scripts are in `package.json`, for example `npm run dev`, `npm run build`, and `npm run typecheck`.

Debug logs (JSONL of progress events and raw provider and CLI output) go to Electron's `userData/debug-logs/<date>.jsonl`. `DebugLogService` turns them on when the app runs unpackaged; force them on or off with `ACCORD_AGENTS_DEBUG_LOGS=1` or `=0`.

## Coding Style & Naming Conventions

Use strict TypeScript and keep types explicit at IPC, service, and shared boundaries. Match the existing style: 2-space indentation, double quotes, semicolons, and named imports. React components and service classes use `PascalCase`; functions, hooks, variables, and IPC handlers use `camelCase`. Keep shared contracts in their subject's file under `src/shared/types/` (`src/shared/types.ts` is the entry).

## Renderer UI code

Before writing or changing anything under `src/renderer` or `src/components`, read `src/components/ui/AGENTS.md`: the UI kit, its tokens, sizes and radii, hover and focus, icons, Select, Spinner, and the loading and layout-stability rules the User set. Write and review renderer code with the repo-local `renderer-ui-code` skill (`.agents/skills/renderer-ui-code`, mirrored in `.claude/skills`): find and reuse before writing, one implementation per concern, state and effects where they belong, pure functions, types instead of tests, and the checks that close a change. Keep the canonical skill files in `.agents/skills` and use relative links from `.claude/skills` for the shared instructions and resources. Codex metadata stays in `.agents`.

## Testing Guidelines

There is no full test suite or single full-project lint runner, but targeted Node service tests and renderer lint guardrails exist. Run `make typecheck` and `make build` before submitting broad changes. Use `make lint-colors`, `make lint-lines` (file length, renderer line counts, per-subsystem line ratchets in `scripts/line-ratchets.json`), and `make lint-unused` for renderer style, line-count, and unused/orphan checks. Choose the smallest relevant `test:*` command in `package.json`. To exercise a single main-process test, build main if stale and run `node --test dist/main/main/services/<name>.test.js`. The broader `test:permissions` and `test:cloud-runs` scripts suit changes crossing their component boundaries. For behavior that touches Electron IPC, provider integrations, git diff handling, conversation storage, or chat concurrency, include manual verification notes in the PR. If adding tests, colocate them near the code under test or use `*.test.ts` / `*.test.tsx`, and add the command to `package.json`.

## Inspecting the running desktop app

Whenever the user asks an agent to **see**, **screenshot**, **scroll**, **click**, **type into**, or **read DOM/CSS state in** the live desktop app — for reproducing UI bugs, verifying a renderer fix, or any UI-driven check — follow `docs/inspecting-the-desktop-app.md`. It uses the Chrome DevTools Protocol against Electron's renderer (port 9222). Do not use macOS `screencapture`, AppleScript, `CGWindowList`, or any window-focus tricks, and do not curl `http://127.0.0.1:5173/` directly — that's Vite's bundle without the Electron preload, so the React app crashes when loaded outside Electron.

In AccordAgents Chat, use the repo-local `/electron-desktop-qa` skill for this workflow. Use its recovery steps for the observed failure and the current platform.

**Never leave the user an app instance they cannot close.** Never start a separate test instance of the app with `launchctl submit`: launchd restarts such a job every time it exits, so quitting the app only brings it back. A test instance that must outlive your turn uses only the detached recipe in `docs/inspecting-the-desktop-app.md`, which stays closed once the user quits it. Stop every temporary instance you started before you finish; leave one running only when the user asked to keep using it, and tell them its label and how to stop it. This rule covers separate test instances; it does not change how the user's own running app is restarted.

**A test copy never takes the user's focus.** Start every separate test instance with `ACCORDAGENTS_QA_BACKGROUND=1`, as in the QA skill's recipe: on macOS it then runs without a Dock icon, cannot become the active app, and opens its windows behind the user's, fully transparent and letting clicks through, so the user never sees it. A copy started without it took the user's keyboard and clicks as it opened, and its window looks like their own app, so they took it for a freeze (2026-12-03); a copy merely shown behind their windows still caught their eye where they did not cover the screen (2026-12-07). Only an instance the user asked to use themselves (the detached recipe) opens normally. A check that needs the window focused uses CDP `Emulation.setFocusEmulationEnabled`.

**Stop everything you started.** Before you finish, stop every process you started for the work: test instances, dev servers (Vite, Astro), local hubs, headless browsers, watchers and test runs left in the background. Stop each by its exact PID, port or profile path, never by a name pattern. Leave one running only when the user asked to keep it, and tell them what runs and how to stop it. Leftovers hold memory the user's own work needs; one forgotten dev server ran for four days (2026-12-03).

If the real desktop check is blocked, report the exact missing access or capability and what you could verify independently. Ask the user when continuing requires their action, permission or a choice to accept a different level of evidence.

## Verifying changes

The author reads the diff and verifies the result before handoff, merge or push. Choose the smallest check that can expose the regression. The scope depends on what could break, including in unchanged callers (the User, 2026-12-03).

- For wording or documentation, read the changed text in context and check any changed links or commands. For isolated logic, exercise an input that distinguishes the old and intended results. These checks are sufficient when they cover the risk.
- For a change to an interaction or layout, check that interaction or layout in the running UI. When correctness depends on IPC, persistence, the server or a worker, exercise the affected path across that boundary. Include restart, cancellation or another device when the change can affect that case.
- Run a separate review with the author's CLI when the change could regress other flows or the User asks for a review. For example, a one-line change to a shared permission default warrants a review. Use Claude Code `/code-review` or Codex `/review` (`codex review` from the shell). If the CLI has no built-in review, the author checks the affected callers against the diff. Follow the User's choice when they name a reviewer.
- When a change grows a payload, check its size on representative data against the destination's limit.

Report the checks performed, their results and any relevant gap. If a necessary live check is blocked, state which behavior is still unverified. The same criteria apply on `beta` and `main`.

## The phone app is deployed separately

The PWA the phone runs is not served by the desktop app. It is a Cloudflare Pages site at `mobile.accordagents.com`, and a change reaches the phone only after `npm run build:mobile && npm run deploy:mobile`. Every beta and stable release through the GitHub Actions `Release` workflow runs that deploy from the released commit (see the `release-beta` skill); a stable release skips it, with a warning, when `beta` has phone app changes the release lacks. Between releases it is done by hand. Merging and restarting the desktop does nothing for the phone. The project's production branch is called `staging`, so deploying to `main` publishes a preview that the phone never sees. See `docs/deploying-the-phone-app.md`, including the `ASSET_VERSION` bump that busts the phone's cache.

## Skill routing

- Use /fix-with-e2e-repro when the defect depends on a live interaction or integration. For isolated logic, exercise the failing input.
- Restart the user's development app on request → invoke /restart-the-app. For QA, use the isolated instance in /electron-desktop-qa.

## Commit & Pull Request Guidelines

Use a short imperative Conventional Commit subject, for example `fix: preserve thread creation order`.

PRs should include a concise description, validation commands run, linked issues when applicable, and screenshots or a short recording when they demonstrate a visible change. Call out changes to stored conversation data, settings, provider configuration, or CLI-agent behavior.

## Security & Configuration Tips

Do not commit provider API keys, local paths, generated logs, `node_modules`, or `dist`. Treat settings, saved conversations and debug logs as sensitive when they include prompts, diffs, or model responses.
