# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

> **Read `docs/parity-requirements.md` first. It is the most important document in this project.**
> It states the two parity requirements every decision here must satisfy, and it is the only place an exception to them may exist — approved personally by the User, never by an engineer, a review, or an accord. Anything in this file or elsewhere that conflicts with it is wrong.

## NON-NEGOTIABLE PRODUCT INVARIANTS: PARITY

**1. WORKING WITH ONE SPECIFIC PARTICIPANT IN ACCORDAGENTS CHAT MUST FEEL LIKE WORKING WITH THAT AGENT THROUGH ITS REGULAR, DEDICATED CLI.**

**2. FOR THE USER THERE MUST BE NO DIFFERENCE BETWEEN A PARTICIPANT THAT RUNS LOCALLY AND ONE THAT RUNS IN THE CLOUD.** Same controls, same feedback, same capabilities, same consequences for the same action. Transport, provisioning, and authentication may differ; what the user does, sees, and gets must not.

Both are stated by the User and may not be weakened by an engineering trade-off. **Any divergence from either requires the User's personal approval and must be recorded in `docs/parity-requirements.md`.** An unapproved divergence is a defect, not a design decision — that document also carries the register of known open ones.

Before every product, architecture, implementation, UI, and commit decision, explicitly check that this invariant still holds. AccordAgents must mirror the current CLI behavior at the time a feature is implemented, including output rendering and streaming, permissions and approvals, sandboxing, model selection, sessions and resume behavior, compaction, goals, skills and rules, MCPs and tools, cancellation, errors, warnings, and user controls. The user should not need to learn different single-agent behavior merely because the agent is running inside AccordAgents.

Treat the dedicated CLI as the source of truth. Do not invent app-specific semantics for a single participant when the CLI already defines them. If multi-participant coordination inherently requires a difference, keep the divergence as narrow as possible, make it visible to the user, document why it exists, and add verification for both the parity path and the divergence. CLI behavior can evolve; verify the current behavior when implementing or revisiting a feature rather than relying on an old assumption. Any unexplained mismatch is a product correctness bug.

**Approved exception — code delivery from the cloud.** A participant running in the cloud hands over code changes the way a remote colleague does: it pushes a branch and opens a GitHub pull request. It does not write into the user's working tree, and there is deliberately no automatic write-back from the worker mirror. Credentials for that come from the user's Settings environment variables, which apply to cloud participants exactly as they do to local ones. Recorded in `docs/parity-requirements.md`.

**AccordAgents does not manage git worktrees.** The app never creates, moves, or deletes a worktree — not locally, not on a cloud worker, not per participant, not per run. When a task needs isolation, the User asks the participant for it and the participant creates the worktree itself with ordinary git commands, exactly as it would in its dedicated CLI. Do not propose or build app-managed worktrees; do not let any app operation destroy a participant-created worktree or its uncommitted changes on its own (the User may still delete such a project copy herself in Settings, where it is marked). Recorded in `docs/parity-requirements.md`.

**Nothing new goes around the User's server.** Every feature that moves data or commands between the desktop, the phone, the server and machines goes through the User's server by default. A path around it (SSH, rsync or scp, a direct connection between devices, a third-party relay, or an outside service used to carry data between devices) needs a weighty reason and the User's personal approval *before* it is built: bring her the reason and how the same thing would work through the server; never build it and report it afterwards. No engineer, review or accord approves it. The SSH paths that exist today are setup and maintenance only and must not be made to carry anything else; their list is in `docs/parity-requirements.md` ("Every device talks only to the User's own server"). Recorded in `docs/parity-requirements.md`.

## Commands

Prefer the Makefile aliases; they wrap the npm scripts in `package.json`.

- `make dev` — Vite dev server + Electron with live reload. Internally runs `npm run build:main` first because Electron loads the compiled main/preload from `dist/main` even in dev.
- `make build` — Compile main process (`tsc -p tsconfig.main.json`) then `vite build` the renderer.
- `make start` — Build, then run Electron from `dist`.
- `make typecheck` — Strict TS checks for both main and renderer projects (`tsc --noEmit` against each tsconfig).
- `make clean` — Remove `dist`.
- `npm run test:accord` — Build the main process, then run focused Accord launcher preference and target reconciliation tests.
- `npm run test:permissions` — Build the main process, then run targeted Node service tests for chat permissions/cancellation, repo file mentions, chat rename, role archive behavior, participant request threads, git repo-file listing, CLI permission handling, and warnings.
- `npm run test:app-skills` — Build the main process, then run app-skill service tests.
- `npm run test:scripts` — Build the main process, then run the scheduled-scripts service, schedule (cron, time zones, DST) and command tests.
- `npm run test:terminal` — Build the main process, then run the terminal panel tests (host flow control and screen restore, folders, environment, host crash and restart, a real shell through node-pty).
- `npm run test:hub` — Build the main process, then run the User's server tests (operations and their feed, roster, rooms, phone views, bodies, retention, setup) and the chats, cards and documents that devices keep through it.

There is no single full-project lint suite. Before submitting changes, run `make typecheck` and (for renderer changes) `make build`. Renderer guardrails are available through `make lint-colors`, `make lint-lines`, and `make lint-unused`. For chat permissions, cancellation, repo-file mentions, rename, git repo-file listing, CLI permission behavior, role archive behavior, participant request threads, or warnings, run `npm run test:permissions`. For app-skill service changes, run `npm run test:app-skills`. Manual verification notes are expected in PRs whenever IPC, provider integrations, git diff handling, conversation storage, or chat concurrency are touched.

Debug logs (JSONL of progress events and raw provider/CLI output) are written to Electron's `userData/debug-logs/<date>.jsonl`. The `DebugLogService` enables them automatically when running unpackaged; force on/off with `ACCORD_AGENTS_DEBUG_LOGS=1` / `=0`.

## Inspecting the running desktop app

Whenever the user asks you to **see**, **screenshot**, **scroll**, **click**, **type into**, or **read DOM/CSS state in** the running app — for reproducing UI bugs, verifying a renderer fix, or any UI-driven check — follow `docs/inspecting-the-desktop-app.md`. It uses the Chrome DevTools Protocol against Electron's renderer (port 9222). Do NOT use macOS `screencapture`, AppleScript, `CGWindowList`, or any window-focus tricks, and do NOT try to hit `http://127.0.0.1:5173/` directly — that's Vite's bundle without the Electron preload and the React app crashes when loaded that way.

In AccordAgents Chat, use the repo-local `/electron-desktop-qa` skill for this workflow. It requires retrying localhost/CDP launch failures with escalation before reporting desktop UI QA as blocked.

**Never leave the user an app instance they cannot close.** Never start a separate test instance of the app with `launchctl submit`: launchd restarts such a job every time it exits, so quitting the app only brings it back. A test instance that must outlive your turn uses only the detached recipe in `docs/inspecting-the-desktop-app.md`, which stays closed once the user quits it. Stop every temporary instance you started before you finish; leave one running only when the user asked to keep using it, and tell them its label and how to stop it. This rule covers separate test instances; it does not change how the user's own running app is restarted.

## Architecture

This is an Electron desktop app for coordinating AI agents in one shared project workspace. The current product surface is AccordAgents Chat: project chats with local CLI participants backed by Claude Code, Codex CLI, and Gemini (Antigravity CLI, `agy`), reusable roles, behavior rules, decisions, permissions, and history kept together so context can carry across sessions and providers. There are three TS projects compiled separately:

- `src/main` (CommonJS, Node target) — Electron main process. Compiled to `dist/main`. The Electron entrypoint resolves to `dist/main/main/main.js` (see `package.json#main`).
- `src/preload` — Compiled together with main. Exposes the IPC bridge to the renderer via `contextBridge`.
- `src/renderer` (ESNext, DOM target) — React app bundled by Vite into `dist/renderer`.
- `src/shared` — Imported by all three; this is where the wire format lives.

### How the code is cut into files

No source file is longer than 1000 lines; a service that outgrew one file is a facade (`chat.ts`) and a folder of parts (`chat/`), each owning its state. Read `docs/code-structure.md` before adding to a service, `main.ts`, the phone app or a big test: new code goes to the part whose subject it is.

### The `src/shared/types.ts` contract

`src/shared/types.ts` is the entry of `src/shared/types/`, one file per subject; `types/appBridge.ts` defines `AppBridge`, the complete IPC surface. Every IPC handler in `src/main/desktopApp/ipc/`, every method in `src/preload/index.ts`, and every renderer call site must stay in sync with this file. When adding an IPC route, update all three layers plus the type. Renderer code reaches the main process exclusively via `window.consensus` (typed by `src/preload/global.d.ts`); there is no direct Node access from the renderer (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`).

### Service layout (main process)

`src/main/main.ts` starts the app step by step through `src/main/desktopApp/`, which instantiates services once and wires them to IPC handlers (`desktopApp/ipc/`). Chat runs, participant compaction, mention continuations, and legacy review/plan flows accept a per-run `AbortController` keyed by `runId` in the `activeReviews` map; `conversations:cancel-review` aborts that controller. Progress is streamed back to the renderer via the legacy-named `conversations:review-progress` channel and snapshot updates via `conversations:updated`.

Services in `src/main/services` (most are a facade file and a folder of parts):

- `chat.ts` — The current product orchestration service for the `chat` conversation kind. Maintains per-participant CLI sessions (`ChatParticipantSession`) with persistent `sessionId`s so Codex/Claude resume context across turns. Mention approvals (`ChatPendingMention`) gate when an `@handle` triggers another agent. Chat sends ingest the user message synchronously, then fan out mentioned participants in the background. Each target run has its own `runId`/`AbortController`; `metadata.activeRunIds` is the active-run source of truth, with `metadata.running`/`metadata.runId` kept for compatibility. Concurrent chat writes must go through `withChatMutation`, which waits for queued saves and refreshes/merges storage before mutating. Do not emit `queueSnapshot` or call `saveConversation` directly from long-running chat-turn code. Same-participant turns serialize via `participantTurnQueues`, while different participants can run concurrently. `cancelRun(runId)` may abort multiple controllers because resume flows can share a run id, so active run bookkeeping is ref-counted.
- `consensus.ts` — Legacy review/consensus and implementation-plan orchestration. It still backs stored non-chat conversations and remaining IPC paths, but it is not the current user-facing product surface. Be careful around `ConversationKind` branching because `general`, `code-review`, and `implementation-plan` data may still exist in storage or compatibility code.
- `providers.ts` — HTTP providers (OpenAI, Anthropic, Gemini). Reads API keys from `SettingsService` at call time. Normalizes responses to a `ParticipantRunResult`.
- `cliAgents.ts` — Runs `codex`, `claude`, and `agy` (Antigravity/Gemini) CLIs. Detects them via `which`, then spawns `codex exec` / `claude` with carefully constructed argv: `--sandbox read-only`, `--cd <repo>`, `--skip-git-repo-check` for non-repo or `chat` runs, `--ephemeral --ignore-rules` when no repo is selected. Resumes Codex sessions via `codex exec resume <sessionId>`. Output goes through a temp `--output-last-message` file; raw stdout is mostly progress JSON. Antigravity and Grok Build share one ACP client (`cliAgents/acp/`: the process, its turns, cards, Stop and `/compact`, the member's rights, the warm runs). Antigravity runs as one live `agy acp` process per member (`cliAgents/gemini/antigravityAcp.ts`): its mode is `session/set_mode` (agy's own mode in the sessions view; Default answered by the app's rights under the classic controls; classic Auto-review skips confirmations), its model `session/set_model`, a goal its `/goal`, and its `session/request_permission` becomes an approval card with agy's own choices; it reaches app MCP tools through the bundled `geminiMcpProxy.js` registered in `~/.gemini/config/mcp_config.json` (the member's URL/token via the process env). A member on a Gemini API key still runs `agy --print --output-format json` (built by `geminiExec.ts`, resumed via `--conversation <id>`, tailing `--log-file` and the brain transcript), because `agy acp` cannot take the key for one process only (`docs/parity-requirements.md`). Grok Build runs as one live `grok agent stdio` process per member over ACP (`cliAgents/grok/`, T3 Code's approach): `grok agent` takes no permission flags, so its mode goes with the session (`_meta.yoloMode` Always-approve, `_meta.autoMode` Auto-review, `session/set_mode plan`), its `session/request_permission` and `_x.ai/exit_plan_mode` become approval cards with Grok's own choices, and what the member's rights allow (pre-authorized app tools, classic rights, deny rules) the app answers by itself when Grok asks.
- `settings.ts` — Reads/writes JSON settings under Electron `userData`. API keys are encrypted with Electron `safeStorage`; `hasApiKey` is the only key-related field exposed to the renderer. Owns `chatRoleConfigs` (instruction templates), `chatBehaviorRules` (reusable per-participant rule snippets), and `chatParticipantConfigs` (handle/role/CLI bindings) used by `ChatService`. See `docs/chat-roles-and-participants.md` before changing chat role presets, behavior rules, participant configs, or runtime session behavior.
- `storage.ts` — Persists conversations to a SQLite DB at `userData/accordagents.sqlite3`. **Storage shells out to the `sqlite3` CLI** (`runCommand("sqlite3", ...)`); there is no native binding. The schema stores conversation summaries/payloads in `conversations` and paginated message rows in `conversation_messages`. On startup `clearInterruptedRuns` clears `metadata.running`, `metadata.runId`, and `metadata.activeRunIds` state and appends an interrupted-run warning when needed, so a crash mid-run leaves a recoverable record.
- `git.ts` — Wraps `git` for repo inspection and the various `GitDiffMode` values. `pasted` mode bypasses git entirely.
- `command.ts` — `runCommand` helper used by every service that spawns a subprocess. Honors `AbortSignal`, enforces `timeoutMs` with SIGTERM→SIGKILL escalation. CLI runs use the configurable `cliAgentRunTimeoutMs` (`src/shared/cliAgentRunSettings.ts`): default 24h, min 1h, max 7d — an agent turn is not capped at minutes. sqlite calls use 10s.

### Renderer

`src/renderer/App.tsx` is now a composition root for shell, settings, chat, and legacy review views. Most UI behavior lives in `src/renderer/app/*` hooks and `src/renderer/components/**`. State is local React state plus subscriptions to `onReviewProgress` / `onConversationUpdated`. Chat sends should not set the global `busy` flag; active chat state is per-conversation/per-run. The chat UI derives per-message Stop controls from `message.metadata.runId`, and Stop all from `metadata.activeRunIds` plus pending message run ids. Styles are split under `src/renderer/styles`; assets are in `src/renderer/assets`.

### Warning sanitization

`src/shared/warnings.ts` is shared because both the main process (when generating warnings during a run) and storage (when reading old conversations) must produce identical output. CLI agents occasionally dump raw event JSON into stderr; `sanitizeWarningText` collapses those into a one-line "see debug logs" notice and drops obsolete patterns. Any time you push a new warning into `conversation.metadata.warnings`, it should already be a clean human sentence — sanitization is the safety net, not the formatter.

### Conversation persistence model

Conversations are append-mostly. Chat conversations store timeline messages plus `metadata.participants`, `metadata.participantSessions`, run state, warnings, app-tool approvals, and participant-request state; `findings` is usually empty for chat. Legacy review/plan conversations still use `findings`, embedded `rounds`, and plan-decision metadata. `chat.ts` snapshots chat through queued `withChatMutation` paths so concurrent participant runs do not overwrite each other. When adding a new long-running flow, follow the existing pattern: emit progress, mutate through the owning service, queue a save, and push a snapshot via `onConversationSnapshot`.

## Code conventions

- 2-space indent, double quotes, semicolons, named imports. `PascalCase` for components/classes, `camelCase` for everything else.
- Strict TS everywhere; keep types explicit at IPC, service, and shared boundaries. Add new shapes to the subject's file in `src/shared/types/` rather than redefining them on either side of the bridge.
- Do not commit provider API keys, local repo paths, generated logs, `node_modules`, or `dist`. Treat saved conversations and `debug-logs/` as sensitive — they contain prompts, diffs, and raw model responses.

## Verifying changes

Every change is verified end to end and reviewed by its own author before it is
handed over, merged or pushed, small ones included: a one-line fix, a CSS or copy
tweak, a config value, a rename. Neither step is left to a reviewer, a QA member
or whoever releases, and no commit trailer or note hands it on (the User,
2026-11-29). The `implement-change` skill lists the steps.

- **End to end** means through the real surface the User touches: the running
  Electron app for desktop behavior, the installed PWA against the real desktop
  and server for phone behavior, a real machine for a cloud member's behavior.
  Check the whole affected path, including the cancellation, archive, restart,
  failure and other-device cases it touches. A unit test, a headless measurement
  or a mocked event is supporting evidence, never the proof. When the real check
  is genuinely impossible, say so plainly and name what is missing; never call a
  weaker check verified.
- **Review** is the author's own CLI review of the whole diff: Claude Code
  `/code-review`, Codex `/review`. Not the gstack `/review`, and no other provider
  unless the User asks. Fix what it finds that is real, then check the fix again.
- When a change grows a payload, check its size on representative data and the
  limits at its destination.

Report which checks ran, what they showed and any gaps. A change without both is
not done: it does not go into `beta` or `main`, and whoever releases sends it
back to its author (the `release-beta` skill).

## The phone app is deployed separately

The PWA the phone runs is not served by the desktop app. It is a Cloudflare
Pages site at `mobile.accordagents.com`, and a change reaches the phone only
after `npm run build:mobile && npm run deploy:mobile`. Every beta and stable release
through the GitHub Actions `Release` workflow runs that deploy from the released
commit (see the `release-beta` skill); a stable release skips it, with a warning,
when `beta` has phone app changes the release lacks. Between releases it is done by hand. Merging and
restarting the desktop does nothing for the phone. The project's production branch is called
`staging`, so deploying to `main` publishes a preview that the phone never sees.
See `docs/deploying-the-phone-app.md`, including the `ASSET_VERSION` bump that
busts the phone's cache.

## Skill routing

When the user's request matches an available skill, invoke it via the Skill tool. When in doubt, invoke the skill.

Key routing rules:

- Fix a reported defect → invoke /fix-with-e2e-repro (reproduce end-to-end first, prove the fix with the same reproduction)
- Make a main-process change go live → invoke /restart-the-app (build, restart through launchd, verify the process actually came back)
- Writing, changing or reviewing renderer UI or React code → invoke /renderer-ui-code (and read `src/components/ui/AGENTS.md`)
