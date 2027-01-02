# How the code is cut into files

No source file is longer than 1000 lines (`make lint-lines`,
`scripts/file-lengths.test.mjs`). A file that grows past it is cut by subject,
never by line count alone.

No line limit is ever raised to make a change fit (the User, 2026-12-18): not
the 1000-line file limit, not the 400 lines of a renderer file, not
`maxTestToProdRatio` in `scripts/line-ratchets.json`. Reaching a limit means
refactoring: extract the abstractions the code shares, remove the duplication,
cut by subject. Tests are refactored the same way. A folder has no limit of its
own (removed 2026-12-22): it failed a change for the lines others had merged.

## A service in parts

A service that outgrew one file is a facade and a folder of the same name:

- `chat.ts` — the facade: the class the rest of the app uses. It holds no state
  and no logic; each method hands the call to the part that owns it.
- `chat/` — the parts. One subject per folder (`turns`, `approvals`, `members`,
  …), one part per file. A part is a class that owns its state, or a file of
  plain functions that read none.
- `chat/modules.ts` — the registry: every part once, built in one place. A part
  names the other parts it uses in its constructor
  (`Pick<ChatModules, "store" | "activeRuns">`), so what it touches is read off
  its first lines.
- `chat/dependencies.ts` — what the service is given from outside (storage,
  settings, …), named by each part the same way.
- `chat/types.ts`, `chat/constants.ts` — what several parts share; what one
  folder shares is in that folder.

`cliAgents`, `settings`, `storage`, `artifacts`, `artifactStore`, `cloudRunAws`,
`scripts`, `machineLink`, `machineInstaller`, `appMcp` and, in `src/hub`,
`hubOps`, `hubServer` and `hubAlerts` are built the same way.
`codexApprovals`, `remoteAgentSetup`, `hubMachineScope`, `shared/types` and
`shared/appMcpToolContracts` are folders of functions or types behind an entry
file: import them from the entry.

What the app calls a **paper** (the User, 2026-12-30) is an `artifact` in code:
files, types, tables and the links `#artifact:<id>` keep the old name, so old
chats, servers and machines go on working. Every text a person or an agent
reads says paper, the agents' tools too (`app_paper_*`, `app_paper_proposal_*`;
the User, 2027-01-01). Their old names (`app_artifact_*`) still work: see
`shared/appMcpToolContracts/oldPaperTools.ts`. Its statuses, the User's answers and the
signatures: `docs/papers.md`.

Rules:

- A field belongs to one part. Others read it through that part, or call a
  method of it; they do not keep a copy.
- Parts import each other's types only; values go through the registry. A plain
  function file may import another one. Nothing imports in a circle at run time.
- File names are camelCase and differ by more than case (macOS).
- New code goes to the part whose subject it is; a new subject is a new part.

## The processes and their builds

AccordAgents Chat coordinates CLI participants (Claude Code, Codex CLI, Gemini
through the Antigravity CLI `agy`, and Grok Build) in one project workspace,
with roles, behavior rules, decisions, permissions and history kept together so
context carries across sessions and providers.

- `src/main` (CommonJS, Node target): the Electron main process, compiled into
  `dist/main` by `tsconfig.main.json` together with `src/preload` and
  `src/shared`. The Electron entrypoint is `dist/main/main/launcher.js`
  (see `package.json#main`), which loads `./main`. The tests and the
  development app run this output. The packaged app runs the main-process
  bundle instead: `scripts/build-main-bundle.mjs` bundles each file the app
  starts (launcher, main, native process supervisor, agy's MCP bridge,
  terminal host, project file filter, preload) with esbuild into
  `dist/main-bundle`, and packaging puts it in as `dist/main` and keeps only
  `node-pty` in `node_modules`. Packaging refuses a bundle that is missing,
  stale or short of an entry, and the release check runs each entry from the
  package (`scripts/main-bundle.cjs`, `scripts/verify-packaged-entries.mjs`).
  A file the app starts from must be one of those entries, and code finds the
  files beside it through `MAIN_DIRECTORY` (`src/main/mainDirectory.ts`), not
  its own `__dirname`.
- `src/preload`: `index.ts` exposes the IPC bridge to the renderer through
  `contextBridge`; `browserPage.ts` runs beside the pages of the browser panel
  and exposes nothing to them.
- `src/renderer` (ESNext, DOM target): the React app, bundled by Vite into
  `dist/renderer`.
- `src/shared`: imported by all of them; the wire format lives here.

## The app itself

`src/main/main.ts` starts the app step by step; each step is a file of
`src/main/desktopApp/`. They share one object, `DesktopApp`
(`desktopApp.ts`): its services, its window and what it is doing. The IPC
handlers are in `desktopApp/ipc/`, one file per subject.

Desktop IPC keeps the controller of every long chat request (creating a chat,
sending, compacting or restarting a participant, starting an Accord, mention
continuations) in `activeReviews` while the request is open.
`conversations:cancel-review` (Stop, in `ipc/chatIpc.ts`) aborts that
controller if there is one and otherwise calls `chatService.cancelRun(runId)`;
`chat:send-now` leaves a run held there alone. Progress uses
`conversations:review-progress`; chat changes reach the renderer as deltas on
`conversations:updated`.

## Main-process services

In `src/main/services`, most of them a facade and a folder of parts:

- `chat.ts`: the product's orchestration for the `chat` conversation kind.
  Per-participant CLI sessions (`ChatParticipantSession`) keep a persistent
  `sessionId`, so a CLI resumes its context across turns.
  `resolveChatDeliveryTargets` selects the recipients of a user message. A send
  stores the message, then runs its recipients in the background, each with its
  own `runId` and `AbortController`. In the sessions view, a member asks another
  member through a participant request or delegation; the classic view also
  recognizes requests inferred from mentions. `metadata.activeRunIds` is the
  source of truth for active runs (`metadata.running` and `metadata.runId` stay
  for compatibility). Concurrent chat writes go through `withChatMutation`,
  which waits for queued saves and merges storage before it mutates;
  long-running turn code does not emit `queueSnapshot` or call
  `saveConversation` directly. Turns of one participant run in order
  (`participantTurnQueues`); different participants run at once. Resume flows
  can share a run ID: active runs are reference-counted globally and per
  conversation, and `cancelRun(runId)` aborts every local controller registered
  for that ID.
- `providers.ts`: defines `ParticipantRunResult`. Hosted API providers are not
  supported; its runner only refuses and points to the CLIs.
- `cliAgents.ts` and `cliAgents/`: how each CLI is run, one folder per provider.
  CLI readiness locates executables with `which` on Unix and `where.exe` on
  Windows. Codex runs through a resident `codex app-server`
  (`codex/codexRuns.ts`), with a one-shot `codex exec` path that refuses
  actions requiring native approval; `src/main/services/codexExec.ts` builds
  fresh and resumed invocations, selects the sandbox and repository flags, and
  requests JSON events plus a last-message file. Antigravity and Grok Build
  share one ACP client (`acp/`); they try to pass the member's instructions at
  `session/new` and use the first message if the CLI lacks support or refuses
  the parameters (`acp/acpSystemPrompt.ts`). Antigravity runs one live
  `agy acp` process per member (`gemini/antigravityAcp.ts`) and reaches the
  app's MCP tools through a stdio proxy registered in
  `~/.gemini/config/mcp_config.json`: the native one
  (`native/gemini-mcp-proxy`) when it answers its self-check, else
  `geminiMcpProxy` in the app's Electron binary (`gemini/mcpProxyConfig.ts`).
  Ordinary turns on a Gemini API key use agy's print mode
  (`src/main/services/geminiExec.ts`); a native `/goal` on that route requires
  the macOS Expect terminal transport. Grok Build runs one live
  `grok agent stdio` process per member (`grok/`): Always-approve and
  Auto-review use session metadata (`_meta.yoloMode`, `_meta.autoMode`), Plan
  uses `session/set_mode plan`, and Grok's permission and exit-plan requests use
  its own approval choices (`grok/grokLaunch.ts`, `grok/grokAcpProcess.ts`,
  `acp/acpRights.ts`). Read `docs/chat-roles-and-participants.md` before
  changing a provider. See "Known unapproved divergences (defects)" in
  `docs/parity-requirements.md` for the limits on Antigravity approval prompts
  with a Gemini API key and on Grok shell deny rules.
- `speechToText.ts` and `speechToText/`: dictation on this Mac (Apple silicon
  only), with one of two models the User picks in Settings → General: Whisper
  (`whisperServer.ts`, a warm server) or TinyASR (`tinyAsrEngine.ts`, one run of
  `native/tinyasr-engine` per recording). `models.ts` says what each model
  needs; TinyASR gets only the recognizers for the Mac's own languages
  (`tinyAsrPacks.ts`, pinned revision and checksums) and takes speech for one of
  them. `modelStore.ts` downloads and checks the files. A newly picked model is
  downloaded while the current one keeps working.
  Every text field of the renderer that takes dictation uses one hook
  (`components/chat/use-dictation.ts`); one window records at a time
  (`microphone-lock.ts`). What sends a field (a comment, an answer on a card)
  waits for the words still being said into it: `speaking-field.ts`.
  Wherever the User writes to an agent outside the composer, the field is
  `components/chat/writing-field.tsx`: text, the microphone, and files where the
  place takes them (on the phone `src/mobile/composer/answer-field.tsx`). Do not
  make another one (the User, 2027-01-02).
- `settings.ts`: JSON settings under Electron `userData`. Saved CLI provider
  keys use the OS secret store when available and local base64 obfuscation
  otherwise; public settings expose only `hasApiKey` for the key. It owns
  `chatRoleConfigs`, `chatBehaviorRules` and `chatParticipantConfigs`; read
  `docs/chat-roles-and-participants.md` before changing them.
- `storage.ts`: conversations in SQLite at `userData/accordagents.sqlite3`,
  through the `sqlite3` CLI. A reusable `SqliteSession`
  (`src/main/services/sqliteSession.ts`) runs commands with a default timeout
  of 45 s (`storage/database/sqlite.ts`), counted only while the app can run:
  time the computer sleeps is left out (`runningTimeLimit.ts`). A column of
  JSON text is selected with `jsonColumn`, never as it is: the sqlite shell
  takes seconds to print 100 KB of it. Summaries and payloads are in
  `conversations`, paginated message rows in `conversation_messages`. At
  startup, `clearInterruptedRuns` preserves nonterminal remote runs.
  `RunOwners.recoverStaleChatRun` reconciles stale local state and adds an
  interrupted-run warning when it marks pending replies interrupted.
- `browser/`: the browser in a chat's right panel, after Claude's desktop app.
  `browserService.ts` keeps each chat's tabs; a tab (`browserTab.ts`) is a
  `WebContentsView` drawn over the slot the panel reports
  (`src/renderer/components/browser/use-page-slot.ts`). It lies above all HTML,
  so while a menu or a dialog covers it the panel shows a still of the page.
  A chat whose member opened a page is kept (`shows`) until the window brought
  the browser up there: there may be no window at that moment. The browser takes
  the place of whatever the side panel shows, with that page in front, and Back
  returns what was there; one that is up already keeps its page. This holds except
  while the User types there or something in it is not saved or sent
  (`src/renderer/lib/unsaved-text.ts`): the panel stays, and the Browser button
  has a dot.
  `devServers.ts` runs what the project's `.claude/launch.json` lists
  (`launchConfig.ts`) and stops it when the app quits. `browserTools.ts` is the
  same browser for members (`app_browser_*`), `memberAccess.ts` which pages they
  open without asking, `pageControl.ts` their clicks and keys over CDP. Pages
  have a session of their own, apart from the app's (`browserSession.ts`).
  `suggestionsPlace.ts` has a field's suggestions (a datalist) come up under it,
  which Electron gets wrong for a page that is not its whole window.
- `machineBrowser/`: the same for members on a machine, in the machine's own
  Chrome over its private pipe (`chrome.ts`, `chromePages.ts`); `chromeTab.ts`
  is to the tools what `browserTab.ts` is here. On the desktop
  `browser/machineTabs.ts` lists its tabs and `browser/machinePage.ts` passes
  their live picture and the User's input (`viewRoom.ts`), which
  `src/renderer/components/browser/machine-page.tsx` draws and hears. See "The
  browser of a machine's members" in `docs/machines/03-machine-runtime.md`.
- `git.ts`: wraps `git` for repository inspection and the `GitDiffMode` values;
  `pasted` mode bypasses git.
- `command.ts`: `runCommand`, the helper many subprocess callers use (others
  call `spawnCommand` directly). It honors an `AbortSignal` and enforces
  `timeoutMs`, escalating from SIGTERM to SIGKILL. CLI runs use the
  configurable `cliAgentRunTimeoutMs` (`src/shared/cliAgentRunSettings.ts`):
  24 hours by default, from 1 hour to 7 days, so an agent turn is not capped at
  minutes.

## The renderer

`src/renderer/App.tsx` is the composition root for the shell, settings, chat and
the read-only view of legacy records; most behavior lives in
`src/renderer/app/*` hooks and `src/renderer/components/**`. State is local
React state plus the `onReviewProgress` and `onConversationUpdated`
subscriptions. Sending to an existing chat leaves the global `busy` flag alone;
starting a new chat sets it while the chat is created. A pending reply's Stop
uses its run ID. Stop all uses `activeRunSummaryForConversation` to select
supported active IDs and pending reply IDs, and also stops members waiting on
requests.

## How conversations persist

Conversations are append-mostly. A chat conversation stores timeline messages
plus `metadata.participants`, `metadata.participantSessions`, run state,
warnings, app-tool approvals and participant-request state; `findings` is
usually empty for chat. The old review and plan modes are gone, but their
records (`general`, `code-review`, `implementation-plan`) may still be in
storage with `findings`, embedded `rounds` and plan-decision metadata, often
only partly filled. Nothing starts or writes them; the renderer opens them
read-only in `components/conversation/archived-conversation-view.tsx`, so take
care around `ConversationKind` branches. A new long-running flow follows the
existing pattern: emit progress, mutate through the owning service, queue a
save, and push a snapshot through `onConversationSnapshot`.

## The phone app

It stands in `src/mobile`. `npm run build:mobile` (`scripts/build-phone.mjs`)
puts it into `dist/mobile`: the page by Vite (`vite.mobile.config.mts`), the push
worker by esbuild, with the page's built files listed in the worker for a start
without a connection. The page is `index.html`, the worker starts in
`service-worker.js`, where a stable release reads the version from the history,
so that file stays at this path. What ships as it is, the site's headers among
it, is in `public/`.

- `protocol/`: what the phone asks of the server and how each answer is read.
  A field, a kind or a row this app does not know never breaks the rest.
- `storage/`: the database, described once for the page and the worker, and what
  is kept in localStorage. Names and shapes are the ones the app before this
  one, in plain JS, left on phones.
- `queue/`: everything the User does on the phone, one builder for each
  operation, kept on the phone until the server answers; and the send log.
- `data/`: what the server said and what is being written now, the unread marks
  and the drafts. `phone.ts` puts it all together; a screen gets a `Phone`.
  `way-back.ts` writes the marks the old app keeps beside its queue, for a
  return to it.
- `view/`: pure functions from that data to what a screen draws.
- `app/`: where the User is and how she gets there. `places.ts` names every
  screen and everything that opens over one; `history.ts` keeps an entry of the
  browser's history for each, so Back of the phone, iOS's swipe and our own
  buttons are one thing. A screen is `<Header>`, `<Body>` and `<Foot>`
  (`screen.tsx`), what it opens over itself stands in a `<Layer>`.
- `kit/`: the parts two or more screens need. They know nothing of chats, and
  take the button, the spinner and the tokens from the desktop's kit. An icon
  is regular, bold or fill: the build leaves the other weights out of the script
  (`vite.mobile.config.mts`).
- `chats/`, `chat/`, `sessions/`, `composer/`, `cards/`, `documents/`, `alerts/`,
  `members/`, `new-chat/`, `settings/`, `pairing/`: the screens, one folder for
  each part of the app. What they show is worked out in `view/`, without React.
- `documents/` is loaded after the start, by `papers.ts`, so it does not count
  into the start script; another part opens something of it with `later`
  (`app/later.tsx`). A paper with a status (`record.paper`) is `use-paper.ts`:
  an answer goes into the paper as she picks it, as a `paper.act` of the queue,
  and `view/paper.ts` says what stands now and what the one button does. From a
  server of before statuses it is `use-deciding.ts`: answers stay on the phone
  until they are sent. Which text is on screen is `opened-text.ts`: a version
  stays there while a member writes the next one, by the rules the computer has
  too (`src/shared/newerText.ts`).
- `styles/phone.css`: the phone's sizes and type over the desktop's tokens.
- `worker/`: the service worker. `page/`: the page's entry, and which screen
  stands for which place (`screens.tsx`).

To see every part of the kit without data, run
`npx vite --config vite.mobile.config.mts` and open `/parts.html`.
`scripts/phone-app.test.mjs` builds that page and drives it.

`npm run test:phone-rules` runs the tests that need no browser. `npm run
test:phone` builds everything and also runs it over a phone left by the old app,
which `scripts/old-phone-app.mjs` builds from the history, against a real hub,
rehearses the update, the way back and the update again in Chromium and WebKit,
and runs it against the servers of earlier releases, built from their tags.
It needs the whole history with its tags, both engines of Playwright
(`npx playwright install webkit chromium`), the `sqlite3` command and Google
Chrome; one that is not in its usual place is named in `CHROME_BIN`.

## Tests and guards

- A test of a part reaches it through `test/<service>Parts.ts` in the service's
  folder (`chatParts(service).turnQueue`). A stub set on the facade does
  nothing for calls between parts.
- A big test file is several files by topic (`chat.permissions.<topic>.test.ts`);
  what they share is a fixtures file in the service's `test` folder. Folders
  named `test` are not packaged.
- A guard that reads a service's source reads all its parts with
  `sourceParts` or `sourceText` (`scripts/source-parts.mjs`).
