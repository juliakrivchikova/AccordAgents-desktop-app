# Repository Guidelines

> **Read `docs/parity-requirements.md` first. It is the most important document in this project.**
> It states the two parity requirements every decision here must satisfy, and it is the only place an exception to them may exist — approved personally by the User, never by an engineer, a review, or an accord. Anything in this file or elsewhere that conflicts with it is wrong.

## NON-NEGOTIABLE PRODUCT INVARIANTS: PARITY

**1. WORKING WITH ONE SPECIFIC PARTICIPANT IN ACCORDAGENTS CHAT MUST FEEL LIKE WORKING WITH THAT AGENT THROUGH ITS REGULAR, DEDICATED CLI.**

**2. FOR THE USER THERE MUST BE NO DIFFERENCE BETWEEN A PARTICIPANT THAT RUNS LOCALLY AND ONE THAT RUNS IN THE CLOUD.** Same controls, same feedback, same capabilities, same consequences for the same action. Transport, provisioning, and authentication may differ; what the user does, sees, and gets must not.

Both are stated by the User. An unapproved divergence from either is a defect, not a design decision — fix it, or bring the proposed exception to the User for approval before listing it as an approved exception in `docs/parity-requirements.md`. Track an unresolved defect as a defect.

Before every product, architecture, implementation, UI, and commit decision, explicitly check that this invariant still holds. AccordAgents must mirror the current CLI behavior at the time a feature is implemented, including output rendering and streaming, permissions and approvals, sandboxing, model selection, sessions and resume behavior, compaction, goals, skills and rules, MCPs and tools, cancellation, errors, warnings, and user controls. The user should not need to learn different single-agent behavior merely because the agent is running inside AccordAgents.

Treat the dedicated CLI as the source of truth. Do not invent app-specific semantics for a single participant when the CLI already defines them. If multi-participant coordination inherently requires a difference, keep the divergence as narrow as possible, make it visible to the user, document why it exists, and add verification for both the parity path and the divergence. CLI behavior can evolve; verify the current behavior when implementing or revisiting a feature rather than relying on an old assumption. Any unexplained mismatch is a product correctness bug.

**Approved exception — code delivery from the cloud.** A participant running in the cloud hands over code changes the way a remote colleague does: it pushes a branch and opens a GitHub pull request. It does not write into the user's working tree, and there is deliberately no automatic write-back from the worker mirror. Credentials for that come from the user's Settings environment variables, which apply to cloud participants exactly as they do to local ones. Recorded in `docs/parity-requirements.md`.

**AccordAgents does not manage git worktrees.** The app never creates, moves, or deletes a worktree — not locally, not on a cloud worker, not per participant, not per run. When a task needs isolation, the User asks the participant for it and the participant creates the worktree itself with ordinary git commands, exactly as it would in its dedicated CLI. Do not propose or build app-managed worktrees; do not let any app operation destroy a participant-created worktree or its uncommitted changes on its own (the User may still delete such a project copy herself in Settings, where it is marked). Recorded in `docs/parity-requirements.md`.

**Nothing new goes around the User's server.** Every feature that moves data or commands between the desktop, the phone, the server and machines goes through the User's server by default. A path around it (SSH, rsync or scp, a direct connection between devices, a third-party relay, or an outside service used to carry data between devices) needs a weighty reason and the User's personal approval *before* it is built: bring her the reason and how the same thing would work through the server; never build it and report it afterwards. No engineer, review or accord approves it. The SSH paths that exist today are setup and maintenance only and must not be made to carry anything else; their list is in `docs/parity-requirements.md` ("Every device talks only to the User's own server"). Recorded in `docs/parity-requirements.md`.

## Project Structure & Module Organization

This is an Electron desktop app built with TypeScript, React, and Vite. Main-process code lives in `src/main`, with service classes under `src/main/services`. The preload bridge is in `src/preload`, shared types and utilities are in `src/shared`, and the React renderer is in `src/renderer`. Renderer assets belong in `src/renderer/assets`. The app-wide style entrypoint is `src/renderer/styles/app.css`, which imports foundation/theme files and view-specific CSS under `src/renderer/styles/views`. Build output goes to `dist`; do not edit generated files by hand.

The project limit is 1000 lines per source file and 400 for TypeScript files under `src/renderer`; a service that outgrew one file is a facade (`chat.ts`) and a folder of parts (`chat/`). Read `docs/code-structure.md` before adding to a service, `main.ts`, the phone app or a big test.

For chat role presets, saved participants, and runtime participant sessions, read `docs/chat-roles-and-participants.md` before changing role or participant behavior.

For chat concurrency and cancellation changes, treat `src/main/services/chat.ts` and its parts in `chat/`, `src/shared/chatRunState.ts`, chat storage summaries, and the renderer chat UI as one contract. Active chat runs are tracked with `metadata.activeRunIds`; `metadata.running` and `metadata.runId` are compatibility fields. Chat conversation mutations from concurrent runs must go through the `ChatService` mutation queue rather than direct stale snapshots.

## Build, Test, and Development Commands

Prefer the Makefile aliases when working locally:

- `make install`: install Node dependencies with `npm install`.
- `make dev`: run the Vite dev server and launch Electron.
- `make start`: build the app and run Electron from `dist`.
- `make build`: compile the main process and build the renderer.
- `make typecheck`: run strict TypeScript checks.
- `make clean`: remove `dist`.
- `npm run signed:mac-arm64`: build the signed and notarized macOS arm64 DMG; follow `SIGN.md` when a user asks for a signed DMG.
- `npm run test:permissions`: build the main process and run targeted service tests for chat permissions/cancellation, role archive behavior, repo file mentions, participant request threads, chat rename, git repo-file listing, CLI permission handling, and warnings.
- `npm run test:app-skills`: build the main process and run app-skill service tests.
- `npm run test:cloud-runs`: build the main process and renderer component harness, then run AWS worker tests followed by the full renderer component suite. Use this for cross-cutting changes to cloud runs.

Equivalent npm scripts are in `package.json`, for example `npm run dev`, `npm run build`, and `npm run typecheck`.

## Coding Style & Naming Conventions

Use strict TypeScript and keep types explicit at IPC, service, and shared boundaries. Match the existing style: 2-space indentation, double quotes, semicolons, and named imports. React components and service classes use `PascalCase`; functions, hooks, variables, and IPC handlers use `camelCase`. Keep shared contracts in `src/shared/types/`.

## Renderer UI code

Before writing or changing anything under `src/renderer` or `src/components`, read `src/components/ui/AGENTS.md`: the UI kit, its tokens, sizes and radii, hover and focus, icons, Select, Spinner, and the loading and layout-stability rules the User set. Write and review renderer code with the repo-local `renderer-ui-code` skill (`.agents/skills/renderer-ui-code`, mirrored in `.claude/skills`): find and reuse before writing, one implementation per concern, state and effects where they belong, pure functions, types instead of tests, and the checks that close a change. Keep the canonical skill files in `.agents/skills` and use relative links from `.claude/skills` for the shared instructions and resources. Codex metadata stays in `.agents`.

## Testing Guidelines

There is no full test suite or single full-project lint runner, but targeted Node service tests and renderer lint guardrails exist. Run `make typecheck` and `make build` before submitting broad changes. Use `make lint-colors`, `make lint-lines`, and `make lint-unused` for renderer style, line-count, and unused/orphan checks. Choose the smallest relevant `test:*` command in `package.json`. To exercise a single main-process test, build main if stale and run `node --test dist/main/main/services/<name>.test.js`. The broader `test:permissions` and `test:cloud-runs` scripts suit changes crossing their component boundaries. For behavior that touches Electron IPC, provider integrations, git diff handling, conversation storage, or chat concurrency, include manual verification notes in the PR. If adding tests, colocate them near the code under test or use `*.test.ts` / `*.test.tsx`, and add the command to `package.json`.

## Inspecting the running desktop app

Whenever the user asks an agent to **see**, **screenshot**, **scroll**, **click**, **type into**, or **read DOM/CSS state in** the live desktop app — for reproducing UI bugs, verifying a renderer fix, or any UI-driven check — follow `docs/inspecting-the-desktop-app.md`. It uses the Chrome DevTools Protocol against Electron's renderer (port 9222). Do not use macOS `screencapture`, AppleScript, `CGWindowList`, or any window-focus tricks, and do not curl `http://127.0.0.1:5173/` directly — that's Vite's bundle without the Electron preload, so the React app crashes when loaded outside Electron.

In AccordAgents Chat, use the repo-local `/electron-desktop-qa` skill for this workflow. Use its recovery steps for the observed failure and the current platform.

**Never leave the user an app instance they cannot close.** Never start a separate test instance of the app with `launchctl submit`: launchd restarts such a job every time it exits, so quitting the app only brings it back. A test instance that must outlive your turn uses only the detached recipe in `docs/inspecting-the-desktop-app.md`, which stays closed once the user quits it. Stop every temporary instance you started before you finish; leave one running only when the user asked to keep using it, and tell them its label and how to stop it. This rule covers separate test instances; it does not change how the user's own running app is restarted.

**A test copy never takes the user's focus.** Start every separate test instance with `ACCORDAGENTS_QA_BACKGROUND=1`, as in the QA skill's recipe: on macOS it then runs without a Dock icon, cannot become the active app, and opens its windows behind the user's. A copy started without it took the user's keyboard and clicks as it opened, and its window looks like their own app, so they took it for a freeze (2026-12-03). Only an instance the user asked to use themselves (the detached recipe) opens normally. A check that needs the window focused uses CDP `Emulation.setFocusEmulationEnabled`.

**Stop everything you started.** Before you finish, stop every process you started for the work: test instances, dev servers (Vite, Astro), local hubs, headless browsers, watchers and test runs left in the background. Stop each by its exact PID, port or profile path, never by a name pattern. Leave one running only when the user asked to keep it, and tell them what runs and how to stop it. Leftovers hold memory the user's own work needs; one forgotten dev server ran for four days (2026-12-03).

If the real desktop check is blocked, report the exact missing access or capability and what you could verify independently. Ask the user when continuing requires their action, permission or a choice to accept a different level of evidence.

## Verifying changes

The author reads the diff and verifies the result before handoff, merge or push. Choose the smallest check that can expose the regression. The scope depends on what could break, including in unchanged callers (the User, 2026-12-03).

- For wording or documentation, read the changed text in context and check any changed links or commands. For isolated logic, exercise an input that distinguishes the old and intended results. These checks are sufficient when they cover the risk.
- For a change to an interaction or layout, check that interaction or layout in the running UI. When correctness depends on IPC, persistence, the server or a worker, exercise the affected path across that boundary. Include restart, cancellation or another device when the change can affect that case.
- Run a separate review with the author's CLI when the change could regress other flows or the User asks for a review. For example, a one-line change to a shared permission default warrants a review. Use Claude Code `/code-review` or Codex `/review` (`codex review` from the shell). If the CLI has no built-in review, the author checks the affected callers against the diff. Follow the User's choice when they name a reviewer.
- When a change grows a payload, check its size on representative data against the destination's limit.

Report the checks performed, their results and any relevant gap. If a necessary live check is blocked, state which behavior is still unverified. The same criteria apply on `beta` and `main`.

## Commit & Pull Request Guidelines

**Working branch (`beta`):** ongoing work in this repository targets `beta` (stable releases still come from `main`, and `beta` must keep `main` as an ancestor). Local changes land on `beta` either as commits on `beta` (merge `origin/beta` rather than rebasing when it moves) or by merging a local feature/worktree branch or PR targeting `beta`; push `beta` only when the User asks. Cloud participants always deliver code changes by pushing a branch and opening a GitHub pull request targeting `beta` (`docs/parity-requirements.md`, approved cloud code-delivery exception).

Use a short imperative Conventional Commit subject, for example `fix: preserve thread creation order`.

PRs should include a concise description, validation commands run, linked issues when applicable, and screenshots or a short recording when they demonstrate a visible change. Call out changes to stored conversation data, settings, provider configuration, or CLI-agent behavior.

## Security & Configuration Tips

Do not commit provider API keys, local paths, generated logs, `node_modules`, or `dist`. Treat settings and debug logs as sensitive when they include prompts, diffs, or model responses.
