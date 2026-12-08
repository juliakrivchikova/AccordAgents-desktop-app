# CLAUDE.md

@AGENTS.md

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
- `npm run test:project-tree` — Build the main process, then run the project files tree tests (sorting and changes of a folder, paths kept inside the project, links, parts of a big folder, watched folders and their release, git marks, the filter and its thread, the terminal's working folder) and the tree's visible rows.
- `npm run test:hub` — Build the main process, then run the User's server tests (operations and their feed, roster, rooms, phone views, bodies, retention, setup) and the chats, cards and documents that devices keep through it.

Choose verification commands from the testing guidelines in `AGENTS.md` and the affected behavior.

Debug logs (JSONL of progress events and raw provider/CLI output) are written to Electron's `userData/debug-logs/<date>.jsonl`. The `DebugLogService` enables them automatically when running unpackaged; force on/off with `ACCORD_AGENTS_DEBUG_LOGS=1` / `=0`.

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
- `cliAgents.ts` — Runs `codex`, `claude`, and `agy` (Antigravity/Gemini) CLIs. Detects them via `which`, then spawns `codex exec` / `claude` with carefully constructed argv: `--sandbox read-only`, `--cd <repo>`, `--skip-git-repo-check` for non-repo or `chat` runs, `--ephemeral --ignore-rules` when no repo is selected. Resumes Codex sessions via `codex exec resume <sessionId>`. Output goes through a temp `--output-last-message` file; raw stdout is mostly progress JSON. Antigravity and Grok Build share one ACP client (`cliAgents/acp/`: the process, its turns, cards, Stop and `/compact`, the member's rights, the warm runs); both take the member's instructions at `session/new` (`acpSystemPrompt.ts`: ACP's `systemPrompt`, else agy's `_meta.antigravity.systemPrompt` or Grok's `_meta.rules`, else the first message; `docs/chat-roles-and-participants.md`). Antigravity runs as one live `agy acp` process per member (`cliAgents/gemini/antigravityAcp.ts`): its mode is `session/set_mode` (agy's own mode in the sessions view; Default answered by the app's rights under the classic controls; classic Auto-review skips confirmations), its model `session/set_model`, a goal its `/goal`, and its `session/request_permission` becomes an approval card with agy's own choices; it reaches app MCP tools through the bundled `geminiMcpProxy.js` registered in `~/.gemini/config/mcp_config.json` (the member's URL/token via the process env). A member on a Gemini API key still runs agy's print mode, `agy --output-format json` with its prompt on stdin (agy reads a piped prompt when no `--print` is given; argv would fail past 128 KB on Linux), built by `geminiExec.ts`, resumed via `--conversation <id>`, tailing `--log-file` and the brain transcript, because `agy acp` cannot take the key for one process only (`docs/parity-requirements.md`). Grok Build runs as one live `grok agent stdio` process per member over ACP (`cliAgents/grok/`, T3 Code's approach): `grok agent` takes no permission flags, so its mode goes with the session (`_meta.yoloMode` Always-approve, `_meta.autoMode` Auto-review, `session/set_mode plan`), its `session/request_permission` and `_x.ai/exit_plan_mode` become approval cards with Grok's own choices, and what the member's rights allow (pre-authorized app tools, classic rights, deny rules) the app answers by itself when Grok asks.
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

Use the skill whose workflow fits the requested outcome.

Key routing rules:

- Use /fix-with-e2e-repro when the defect depends on a live interaction or integration. For isolated logic, exercise the failing input.
- Restart the user's development app on request → invoke /restart-the-app. For QA, use the isolated instance in /electron-desktop-qa.
- Writing, changing or reviewing renderer UI or React code → invoke /renderer-ui-code (and read `src/components/ui/AGENTS.md`)
