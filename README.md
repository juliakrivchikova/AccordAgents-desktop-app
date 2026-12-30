# AccordAgents

AccordAgents is an open-source desktop app for macOS and Windows that runs your
CLI coding agents as one team. Claude Code, Codex CLI, Antigravity CLI
(Gemini), and Grok Build (Grok) work in one project chat with shared context,
reusable roles, per-member permissions, approval cards, and a history that
carries across sessions and providers.

Instead of copy-pasting context between separate terminals, you mention the
agent you want, let members ask each other for help, approve what needs
approval, and keep decisions, papers, and implementation history in one
place.

> Releases ship on a stable channel and a beta channel (Settings → General →
> **Beta updates**) for macOS on Apple Silicon; stable releases also ship for
> Windows x64. Interfaces and on-disk formats may still change between versions.

## Why

Use the right agent for the task without rebuilding context every time.

AccordAgents lets multiple agents work from the same project, compare
perspectives, and hand work off while you choose how much control they get:
approve once, grant it for the rest of the chat, or use Auto-run for trusted
workflows. A member running on a cloud machine gets the same controls and the
same feedback as a member running on your computer.

## What you can do

- **Chat with several agents in one project.** `@` mentions a member, `#`
  mentions a repository file or a paper, `/` opens commands, saved
  prompts, skills, and plugins. Replies open threads; members can ask each
  other for help through member requests without waiting on each other, ask
  you to pick an option with a choice card, post mid-turn updates, and react.
  Paste or attach pictures. A choice card you leave unanswered expires an hour
  after the member asked it, once you have gone on with that member; it stays
  in the chat marked Expired.
- **Reuse roles and members.** Roles are instruction templates (built-in ones
  include Chat Assistant, Software Engineer, Product Strategist, Arbiter,
  Synthesizer, and Workflow Manager); behavior rules and saved prompts are
  reusable snippets; member presets bind a handle to a role, a CLI, a model,
  reasoning effort, an avatar, and permissions.
- **Control what an agent may do.** Agent modes are Custom access, Plan only,
  and Auto-run. In Custom access you toggle repo read, file editing, web
  access, and shell access per member; anything outside the grant arrives as an
  approval card you can allow once or for the whole chat (Codex's own command
  approvals stay inside that Codex session), and shell rules you save are
  reused.
- **Reach other model vendors through the same CLIs.** Settings → General →
  **Add provider** binds a CLI to a vendor endpoint with your own API key:
  Claude Code reaches Anthropic API, Moonshot Kimi, MiniMax, or DeepSeek; Codex
  reaches OpenAI API; either reaches Z.ai GLM or a custom endpoint; Antigravity
  reaches the Google Gemini API. Members on an added provider run on this
  computer only.
- **Keep the outcome, not just the transcript.** Papers are chat-scoped
  documents with versions, drafts, diffs, and signatures. *Start an Accord*
  from the composer runs a facilitated agreement: independent drafts, one
  synthesized document, every selected member signs.
- **Work with files and a terminal next to the chat.** File links in the chat
  can open in the side panel: Markdown, CSV, and HTML with a preview and their
  source, PDFs and pictures, and any other text or code in an editor; text
  files inside the project save as you type. `` Ctrl+` `` opens a terminal
  panel under the chat; each new tab starts in the project of the chat it is
  opened from (PowerShell on Windows), and the tabs stay as you switch chats.
- **Run longer work.** `/goal` keeps a member going until an objective is
  finished, `/compact` compacts a member's context, a member can watch new
  chat activity, and every run has a Stop. A Claude Code member's background
  tasks show in the members list while they run, and opening a running member
  takes you to its turn in progress, on the phone too. A tapped phone
  notification opens the chat on the reply or the card it is about.
- **Automate checks on a schedule.** Ask a member to watch something for you:
  it writes a small node or bash script (node scripts need Node.js on the
  computer that runs them) and you approve it on a card. The
  script runs on a fixed interval or at cron times in your time zone, on this
  computer or on the member's cloud machine, and posts into the chat to wake
  members only when it finds work. Settings → **Scripts** switches scripts on
  and off, runs them now, and shows their history.
- **Run a member in the cloud.** After setting up your server (see
  Configuration), connect your own AWS account in Settings → **AWS** and the
  app creates an EC2 instance; set a Claude Code, Codex, or Grok
  member's *Run on* to *Cloud run · AWS* and it works there with the same
  controls, approvals, and Stop as a local member (while the machine is
  unreachable, Stop shows as waiting until the machine confirms). Antigravity
  members run on this computer only. A cloud member hands over code as a
  branch and a pull request, never by writing into your working tree.
- **Work from your phone.** Once your server is set up, pair the phone app at
  <https://mobile.accordagents.com/> with a QR code, then read chats with live
  progress, start a new chat with a project and members, send messages,
  mentions, and pictures, answer approval and choice cards, stop a run, and
  wake a stopped cloud machine. Message alerts name the chat and say whether a
  new message or an approval is waiting, never who wrote it or what it says;
  a chat's title is by default the start of its first message. Chats and
  cloud members keep working from
  the phone while your computer is off; local members start once it is back.
- **Find things again.** Chat search covers chat titles and messages. Chats are
  kept across restarts, and a run cut off by a restart is marked in the chat.

## Requirements

- macOS on Apple Silicon, or Windows x64 (stable releases only).
- At least one supported CLI installed: Claude Code (`claude`), Codex CLI
  (`codex`), Antigravity CLI (`agy`), or Grok Build (`grok`). It is signed in
  with your account, or runs on the API key of a provider added in Settings →
  General (Z.ai GLM, DeepSeek and others). First-run setup
  shows the install and login commands for each on macOS and links to the
  official guide on Windows; it copies a command only when you choose Copy
  and never installs software or signs in for you.
- `git` for repository features. On macOS it comes with the Xcode Command
  Line Tools; on Windows install Git for Windows so that `git` is on `PATH`.
- The `sqlite3` command-line tool for storage: preinstalled on macOS, bundled
  with the app on Windows.
- Optional: an AWS account for your server, the phone app, and Cloud run.
  Their setup commands need the AWS CLI, run in Terminal with an AWS
  administrator account.

To run from source you also need Node.js 24.15+ (or 22.22.2+) and npm.

## Install

Download the latest DMG from the
[releases repository](https://github.com/juliakrivchikova/AccordAgents-Releases/releases/latest).
The app checks for updates through `update.electronjs.org` and asks before
restarting once no member is running. While an update is ready, the Update
button next to Settings restarts into it, asking first when members are
working. Every restart for an update installs the newest release, including one
that came out after the download. Turn on Settings → General → **Beta updates**
to follow the beta channel instead; the switch applies at once, and turning it
off on a beta installs the latest stable release, even an older one.

On Windows, download `AccordAgents-<version>-win32-x64-Setup.exe` from the same
release and run it; it installs for the current user and updates the same way.
Windows gets stable releases only, so its Settings have no **Beta updates**.
The installer is code-signed; while the certificate is new, SmartScreen may
still ask first: choose **More info**, then **Run anyway**. A Windows copy
installed before Windows releases existed cannot update itself; install the
current version over it once.

Updating from 1.11.1 or earlier: the old shared relay is gone, so a phone
paired or a cloud machine connected through it is removed at the first start
of the new version. Set up your server, then pair the phone again and check
Settings → AWS.

## Run from source

```bash
git clone https://github.com/juliakrivchikova/AccordAgents-desktop-app.git
cd AccordAgents-desktop-app
npm install
make dev
```

The Makefile wraps the npm scripts:

```bash
make dev        # Vite dev server + Electron with live reload
make build      # Main process, renderer, phone app, machine runtime, and server bundles
make start      # Build, then run Electron from dist
make typecheck  # Strict TypeScript checks for main and renderer
make clean      # Remove dist, out, and signed
```

`make dev` is the normal development loop. On Windows without `make`, run
the npm scripts directly: `npm run dev`, `npm run build`, `npm start`,
`npm run typecheck`.

## Configuration

- **Local CLI setup** (Settings → General) reports detection, whether the CLI
  runs, and sign-in state separately for each CLI; several ready CLIs stay an
  equal choice until you pick one, and new chats start with a built-in
  Assistant on the default CLI you choose here. Members start read-only in the
  selected repository, with file editing, shell, and web access granted per
  member through approval cards, saved rules, or Auto-run. Codex runs under its
  OS sandbox, and Claude Code and Grok Build under their native permission
  modes (a Grok shell deny rule holds only for a command Grok asks about);
  Antigravity has no OS-enforced sandbox, so its read-only mode is best effort.
- **Add provider** (Settings → General) adds a vendor endpoint reached through
  Claude Code, Codex or Antigravity. API keys are stored encrypted, never shown to the UI
  again, and passed only to the CLI process that uses them.
- **Your server** (Settings → General) creates a small Lightsail server in your
  AWS account (about $12 a month) from one setup command. The phone app and
  cloud machines work through it, so set it up first. A server belongs to the
  computer that set it up; running its setup from another computer offers to
  start it over for that one.
- **Device Pairing** (Settings → General) generates the QR code for the phone
  app and revokes a paired phone. You confirm the pairing on the phone; it
  covers the whole app, not a single chat.
- **AWS** (Settings → AWS) connects your AWS account: pick a region, run the
  setup command it shows in Terminal with an AWS administrator account (or send
  it to your administrator), and paste its result. The app creates the
  instance and walks through its setup: tools for the agents, Codex, Claude
  Code, and Grok sign-ins, and the cloud program, which the app updates to its own
  version after each app update, once no agent is working. The same page starts and stops the instance, changes its
  type, deletes it, adds and deletes project copies on it, and cleans up or
  grows its disk. AWS bills the instance while it runs; **Automatic stop**
  stops it after three hours without working agents, unless a scheduled script
  keeps it on. Choose Cloud run in a member's settings to finish the setup for
  that member; the choice is locked after the member's first run.
- **Environment** holds the variables your agents run with; they travel to a
  cloud machine together with your settings.
- Scripts, roles, rules, prompts, plugins & skills, and members each have their
  own Settings section. See `docs/chat-roles-and-participants.md` before
  changing role presets or member behavior, and `docs/parity-requirements.md`
  for the two rules every feature must satisfy: a cloud member behaves exactly
  like a local one, and a local member behaves like its dedicated CLI or its
  own desktop app.

## Data and privacy

- On your computer, data is stored under Electron's `userData` directory:
  `accordagents.sqlite3` (chats, messages, papers, search index),
  `settings.json` (added-provider API keys, AWS credentials, and environment
  values, encrypted with Electron `safeStorage` when the OS keychain is
  available), `chats/<conversation-id>/` (pictures you attached),
  `avatars/`, `scripts/` (scheduled scripts and their history),
  `script-secrets.json` (script keys, encrypted), and paired-phone records.
- Prompts, diffs, and repository content go to the provider behind each CLI,
  exactly as they do when you use that CLI directly.
- Your server lives in your own AWS account. The desktop, your machines, and
  your phone reach each other only through it. It keeps the text of your chats
  and their search, pictures attached to messages sent since 1.11.4,
  papers, waiting cards, your members' live progress, and the list of your
  projects (with their folder paths) and members that the phone's New chat
  offers. It records every change as an event signed by the device that made
  it and forgets what every device has read after a grace period. Phone pushes
  carry nothing; the phone then reads the chat's title from your server to
  show the alert. Without that server
  there is no phone control and no cloud machine; local members work as
  before.
- Cloud run mirrors the selected project and a snapshot of your settings
  (including environment values you configured) to your own instance.
- Crash and usage reports are on by default, also when running from source;
  the app says so in a notice until you close it. The desktop app sends error
  reports and usage statistics to Sentry, each with a random ID made for the
  installation and kept on your computer, so records of one installation can
  be tied together. The statistics are
  active installs (the release name ends in `+mac`, `+win` or `+linux`), and
  once per installation each first step it reaches (first launch, a CLI ready
  with which of Claude Code, Codex and Antigravity are ready, first chat,
  first reply, members of two provider families you added to one chat, first
  member request, first Accord started and signed, first cloud machine),
  the first use of each feature (a role of your own, a member with a role
  you chose, members with different roles in one chat, a behavior rule, a
  document, a scheduled task, a memory note, a paired phone, the terminal,
  dictation, a file preview, a connector sign-in, urgent alerts, a skill),
  once a week the number of members, roles and roles of your own (in
  ranges; only the app's own role ids are named, never a role you made),
  once per day of use what happened since the last one (messages, chats,
  replies and failed, stopped or interrupted turns, in ranges, and the kinds
  of failure), for the first three turns before the first reply how each
  ended (`replied`, `failed` with the kind of failure, `stopped`,
  `interrupted` with whether it waited on a card, or `not_started` when its
  message could not be sent) and how long it ran, sent as the app closes for
  a turn the closing ends, and for such a turn still running 2 and 10 minutes
  after it began whether it waits for your answer on a card (a permission or
  a question), whether its member has shown anything yet and whether the
  app's window is in front, and
  each provider family it first uses (`claude-code`, `codex`, `antigravity`,
  `grok`, `glm`, `kimi`, `minimax`, `deepseek`, `anthropic-api`, `openai-api`,
  `gemini-api`, or `custom` for any endpoint of your own), with the system, the system
  language (`zh-CN`) and the app version. When you open the menu that moves a
  member to another provider, or move it, and its CLI's session holds a kind
  of record the app does not know, that is told once per CLI, version and
  kind: which CLI, the version its session names and the kind's own name as
  the CLI calls it (`attachment.auto_mode_rules`; `other` when it is not a
  plain name), never what the record holds. These are Sentry logs with fixed
  names and values only (that kind's name and version aside), never messages,
  code, file names, model names, handles or keys, and nothing done while
  reports are off is sent later.
  An error report holds the error (its text and where in the app's code it
  happened), what the app did just before (its window events, the method and
  status of its requests, names of the programs it started), the app's name
  and version and the system's name and version. It holds no hardware,
  memory or screen details, no sleep, battery, display, accessibility or
  network certificate events, no time zone or language, and it tells
  Sentry not to look up a place from your connection's address, which is not
  stored. Before sending one, the app masks file paths, links, email
  addresses, and anything that looks like a secret or token, and cuts error
  text to 300 characters; no screenshots, local variables, console output, or
  crash dumps are sent. Turn reports off in Settings → General → **Crash and
  usage reports** (turning them back on applies at the next start), or start
  the app with `ACCORDAGENTS_CRASH_REPORTS=0`. Turning them off in Settings
  sends one last record, `reports_turned_off`, with the installation's ID,
  the release and `team_device` only, and nothing after it. The phone app sends no crash
  reports. Every record also says whether it comes from one of the team's own
  computers (`team_device`), so those can be left out of the numbers; a build
  that is not a release says so by itself, and a team computer is marked with
  an empty `team-device` file in the app's data folder (on macOS
  `touch ~/Library/Application\ Support/AccordAgents/team-device`) or
  `ACCORDAGENTS_TEAM_DEVICE=1`.
- Diagnostic logs (progress events and raw CLI output) are written to
  `userData/debug-logs/<date>.jsonl` when running unpackaged; force them on or
  off with `ACCORD_AGENTS_DEBUG_LOGS=1` / `=0`. The CLI readiness probe logs
  omit account fields, executable paths, and environment values, but treat the
  logs and saved chats as sensitive and never commit them.

## Releases

The GitHub Actions `Release` workflow, started by hand, builds, signs,
notarizes, and publishes the macOS arm64 builds to separate public release
repositories:
[`AccordAgents-Releases`](https://github.com/juliakrivchikova/AccordAgents-Releases)
for the stable channel and
[`AccordAgents-Beta-Releases`](https://github.com/juliakrivchikova/AccordAgents-Beta-Releases)
for betas. Releases are never published to the source repository. Each stable
release also gets a code-signed Windows x64 installer and its Squirrel update
files, built by GitHub Actions and signed on a Windows PC. Each beta and stable
release also deploys the phone app from the released commit (a stable release
skips it when beta has phone app changes it lacks); between releases it is
deployed by hand. See `SIGN.md` for signing, notarization, and the release
process, and `docs/deploying-the-phone-app.md` for the phone app.

## Development

See [`CLAUDE.md`](CLAUDE.md) for the architecture (main/preload/renderer/shared
layout, the `src/shared/types.ts` IPC contract, the service layout, chat
concurrency rules) and conventions, `docs/machines/03-machine-runtime.md` for
the cloud machine runtime, and `docs/inspecting-the-desktop-app.md` for driving
the running app through the Chrome DevTools Protocol.

Before submitting changes:

```bash
make typecheck
make build                   # for renderer changes
npm run test:permissions     # chat permissions, cancellation, repo-file mentions, CLI behavior
npm run test:app-skills      # bundled app skills
npm run test:artifacts       # papers (artifacts in code)
npm run test:scripts         # scheduled scripts and their schedules
npm run test:terminal        # terminal panel
npm run test:hub             # your server: chats, cards, and documents kept through it
npm run test:machines        # machine runtime and its link through your server
npm run test:mobile-control  # phone control cards, pairing settings, push
```

`npm run | grep test:` lists every focused suite. Known open defects are
listed in `docs/parity-requirements.md` (the parity register) and
[`KNOWN_ISSUES.md`](KNOWN_ISSUES.md).

## Contributing

Issues and pull requests are welcome. Please run `make typecheck` (and the
relevant tests above) before opening a PR. By contributing you agree your
contributions are licensed under the project's Apache-2.0 license.

## Security

See [`SECURITY.md`](SECURITY.md) for how to report vulnerabilities.

## License

Open source. Licensed under the [Apache License 2.0](LICENSE).
