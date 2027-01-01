# Machines transport — the machine runtime

> **Current state (2026-10-29).** The User's server owns every chat (agreements
> Д1–Д13, `docs/parity-requirements.md`). A machine is a plain client of it:
> it reads the chats from the server's feed (`src/main/services/serverChatLink.ts`,
> `hubOpsClient.ts`), takes the turns asked there of the members it hosts,
> writes their replies, cards and turn ends as operations, and reads its
> settings from the server, sealed for it alone (`machineServerSettings.ts`).
> Its room on the server carries only live control with the computer that set
> it up: greeting and status, power, scheduled scripts, a picture asked for,
> prompt suggestions, background tasks, live progress and turn holds. The
> signed device events, the `chat.changes` copy of every chat and the chat
> copy made at setup that the sections below describe are removed (Д7); they
> are kept here as history.

A **machine** is a computer that runs AccordAgents without a window and hosts chat members. It is the same application code the desktop runs (`src/machine/main.ts` composes the same services through `src/main/platform.ts`), enrolled with one desktop through a machine-host pairing, and reachable only through the User's own server: it meets the owner's devices in the server's rooms, and every durable event goes through the server's one order (`02-event-contract.md`). Without a server there is no machine ("Set up your server first"). There is no worker and no SSH turn pipeline: the machine keeps its own copy of every chat of its owner, its own provider sessions, and the settings the desktop sends it.

## What travels between the desktop and a machine

Every message is sealed with the pairing's key (`src/shared/machineLink.ts`); live ones pass through the machine's own room on the User's server, durable ones are signed device events in the server's order:

| Direction | Message | When |
|---|---|---|
| machine → desktop | `machine.hello` | on every (re)connect, including the machine's own link coming back: device id, name, app version, platform, installed providers, runtime instance id, active runs, results waiting in the outbox |
| desktop → machine | `machine.hello.ack`, `machine.settings.sync` | after hello; the settings snapshot (roles, rules, saved prompts, member presets, limits, agent environment values) also travels with every turn request. The snapshot and the trust roster are published to a machine only when what it uses differs from what this desktop last published to that runtime process: the machine record keeps keyed digests of both (`published`, timestamps excluded) with the hello `instanceId` they were given to, so a reconnect, a hello request or a desktop restart publishes nothing, while a new runtime process (restart, reinstall, wiped data) is given both again. A command runs with the settings it carries; newer settings the machine had already applied are put back once it has run (compared by `exportedAt`), and an older settings event is not applied over newer ones. `hello.ack` carries `compactionDelegation` when this desktop runs the compactions members on the machine ask for themselves |
| desktop ↔ machine | `chat.changes` events | every chat save, on the desktop or on a machine, is one signed event committed with the save, carrying what that save changed; every chat goes to every enrolled machine, and one whose runtime cannot fold them yet (`chatChanges` in its hello) is sent none until it can, then all of them in order. A new machine gets every chat once, over its setup SSH connection, and continues from there with events. The rules (who may change what, forwarding between machines, cleanup) are in `02-event-contract.md`, "Chat change events". The machine keeps its own `participantSessions`, `activeRunIds`, `running`, `runId`, `pendingAppToolApprovals` and watcher positions. |
| desktop → machine | `machine.turn.request` | the member's home is this machine: run this member for this message, with the desktop's run id and pending message id. It names the newest chat change the machine must have applied first (a phone sends no turn request: the machine starts the turn once when it reads the phone's message from the server). A machine whose runtime cannot fold chat changes yet is sent no turn: the turn fails with a message saying the machine is updated the next time it is connected and idle. A Stop that lands during the preparation means the request is never sent. |
| desktop → machine | `machine.turn.request` with `compaction` | compacting a member whose home is this machine (`@x /compact`, the Compact button, or a delegated self-compaction): the same command as a turn (queued while the machine is away, admitted after every earlier command of that member has finished, stopped with `machine.turn.cancel`, answered with `machine.turn.finished`), naming no message (`messageId` is `compaction:<runId>`, so a runtime that cannot compact fails it rather than running a turn). The machine runs its own `ChatService.compactParticipant` for the member's session and returns the outcome line it wrote and the member's `contextUsage`; the desktop shows both exactly as for a local member. Its result carries `compaction`, so one learned after a desktop restart that never ran still leaves its "Could not compact…" line. Sent only to a runtime whose hello says `compactionSupported`; any other gets "…older version… cannot compact members…" until it is updated |
| machine → desktop | `machine.compaction.delegate` | a member on the machine asked to compact its own context (`app_chat_request_compaction`), and the enrolling desktop is connected and said it takes these: the desktop runs it as a compaction the User started (shown, stoppable) and sends it back as a compaction command; refused unless the member's home is that machine. With no desktop, the machine compacts the member itself as before |
| machine → desktop | `machine.turn.progress.delta`, `machine.turn.finished` | streamed progress and the finished messages (same ids on both sides), sent in order; the result carries the member's `contextUsage` after the run, which the desktop stores for that member only when it is the sending machine's own. The machine keeps a finished turn in its outbox (`machine-outbox.json` under its user data, so it survives a restart of the runtime) and resends it on every hello until the desktop answers `machine.turn.finished.ack`. Whatever the status (reply, stopped, failed, stop not confirmed), the machine's copy of the bubble contributes its text and the run's other messages, live or late: a desktop that finds no pending turn for it (restart) folds the result into the chat the same way before acknowledging. |
| desktop → machine | `machine.turn.finished.ack` | sent only after the outcome (reply, stop, unconfirmed stop, failure) has been written to the desktop's SQLite; a failed write sends no ack and the machine keeps the result |
| machine → desktop | `machine.turn.unknown` | a stop named a run this runtime does not know (not running, no result waiting): the held stop is dropped and the member's bubble says the stop was not confirmed (Rule 2) |
| machine → desktop | `machine.conversation.backdelta` | older runtimes only: messages the machine wrote outside a turn result. Stored as before; an updated runtime writes them as chat change events, and only delivers a back delta it had queued before its update. The copy messages (`machine.conversation.sync`, `.sync.done`, `.resync`, `.delta` from the desktop) are retired and ignored when an older peer still sends one. |
| machine → desktop | `machine.approval.requested` / `machine.approval.updated` | a member on the machine needs a permission or app-tool approval: the desktop shows the same card it shows for a local member, tagged with the member's home machine |
| — | desktop stale-run sweep | a pending bubble of a member whose home is another machine is never swept as "Interrupted before completion": that machine owns every outcome of its runs, including runs it started itself (a resume after an approval) that the desktop never registered; the machine in turn ignores a swept copy of any bubble it holds (finished or still running). Inside a machine runtime its own members (the desktop's record id arrives in `machine.hello.ack`) are swept like local ones, so the machine recovers its own lost runs after a restart |
| desktop → machine | `machine.hello.request` | a desktop that connected and received no hello within a moment asks for one (the server's room seats a restarted desktop in place of the old one without announcing it); the machine then greets, re-sends held results, re-offers approvals and re-forwards rows the desktop does not hold |
| desktop → machine | `machine.approval.decision` | the User's whole card answer (approve/deny, scope, an edited Codex proposal, the native decision id); the machine applies it through the ordinary approval path and the member resumes |
| machine → desktop | `machine.approval.result` | outcome of applying that decision together with the approval and policies as the machine now holds them; the desktop stores them and only then lets the card call return. After a reconnect the machine offers every approval it holds again, so one raised while the desktop was away is not lost |
| desktop → machine | `machine.turn.cancel` | Stop. If the machine is unreachable or does not confirm within a few seconds, the bubble shows "Stop requested — waiting for <name>" (Rule 2, an approved parity exception in `docs/parity-requirements.md`); the stop is kept and delivered again on the machine's next `machine.hello`, and "stopped by user" appears only after the machine confirms. Every dispatched turn and every held stop is stored in the machine's record on the desktop, so both survive a desktop restart: the restarted desktop asks the machine about each recorded run it did not list, a result the machine still holds lands as a late result, and a run the machine does not know is closed (`machine.turn.unknown`) instead of staying pending forever; when that answer arrives after a desktop restart, the member's bubble is updated (stopped, or stop not confirmed) and stored before the held stop is dropped. A hello carries the runtime's `instanceId`, `instanceSequence` (a start counter kept in `machine-instance.json`; published only when read and advanced reliably), `instanceStartedAt`, `activeRunIds` and `pendingTerminalRunIds`. No turn is ever closed from process order or clocks: after a hello the desktop asks the machine about every turn it still waits on whose request has already left and that the machine did not list (`machine.turn.query`; a turn still in preparation is never asked about, and an answer for one is ignored); a runtime that does not hold the run answers `machine.turn.unknown` and the turn is closed then, as a lost run, or as "stop not confirmed" (`terminalReason: stop-unconfirmed`, never "stopped") when a stop was held. A late hello from an older instance is ignored only when both hellos carry a reliable counter. Messages from a machine are decrypted and applied strictly in arrival order on both sides; a redelivery of the very same result (same receipt UUID and machine finish time) is folded once (`metadata.machineOutcome`), while a real result still replaces a provisional desktop-side outcome such as a timeout; the run's CLI warnings reach the chat with a late result too. |

Dedicated provider/AWS credential records, cloud-run settings, and other machines' records are excluded (`SettingsService.exportMachineSettingsSnapshot`). Manually configured agent environment values do travel, including any secrets the User explicitly put there; these are sealed in transit and stored through the machine's secret store.

## Install on a Linux computer

1. Install Node 20+, the `sqlite3` CLI, `git`, and the provider CLIs you use (`codex`, `claude`); log the CLIs in on that computer (native auth is per machine and is never copied).
2. Build the bundle on the desktop: `npm run build:machine` → `dist/machine/` (`accordagents-machine.cjs`, `package.json`, `appSkills/`, `README.md`).
3. Copy `dist/machine/` to the computer (for example `~/accordagents-machine`) and run `npm ci --omit=dev` inside it.
4. In the desktop app: Settings → General → Machines → Add machine. Copy the enrollment and save it on the computer as `~/accordagents-machine/enrollment.json` (it carries the key the machine's first hello is sealed with and the address of the User's server; treat it like a password). Adding a machine needs a server of the User's (Settings → Server).
5. Start it:

```sh
node ~/accordagents-machine/accordagents-machine.cjs \
  --enrollment ~/accordagents-machine/enrollment.json \
  --user-data ~/.accordagents/machine \
  --name my-cloud-box
```

The desktop shows the machine as Connected in Settings → Machines within a few seconds. Assign a member to it in the member editor ("Machine" row) and use the chat as usual.

### Joining by a Server link (a remote VM)

Instead of step 4, the User can send a Server link to whoever creates the machine (Settings → Machines → Remote → Add machine → Remote VM → Get link). The link works once and for 24 hours; the server keeps only its hash and a package it cannot open (agreement «единый механизм обслуживания машин через сервер», 2.2). On the machine:

```sh
read -r LINK   # paste the link, then Enter: it stays out of the shell history
printf '%s\n' "$LINK" | node ~/accordagents-machine/accordagents-machine.cjs --join \
  --user-data ~/.accordagents/machine --enrollment ~/accordagents-machine/enrollment.json
unset LINK
```

The link goes on stdin, never in argv. The command claims the link with the machine's own key and waits until the owner's computer accepts it, which that computer does by itself when it reads the roster (every 15 seconds while a link of its waits). It keeps the link in `<user-data>/machine-join.link` while it waits, so running it again without stdin goes on with the same claim, and forgets it once accepted or refused for good (a new link refused for good leaves the one it was waiting with before). Then it writes the enrollment (mode 600; `<user-data>/enrollment.json` without `--enrollment`) with the server's id and key pinned: the runtime started with `--enrollment` that file (step 5 and the systemd unit below) talks only to a server that proves that key. The machine shows in Remote; its row opens its page, where Remove from my machines takes it off the roster. The same machine can join its owner's server again with a new link from the same owner. A machine serves one owner: what it keeps (the CLIs' sign-ins, notes, project copies) is that owner's. `<user-data>/machine-owner` names that owner's computer: `--join` writes it at once (a hard link of a full file, so two joins at the same moment cannot both pass) before it claims anything, and when it is missing the runtime writes it, however the machine was set up, once the owner's server knows its key as a machine (so an enrollment that server never admitted names nobody); the runtime does not start when the record names another owner's computer or cannot be read (the installer likewise refuses another owner's enrollment in its install directory, by `environment-owner.json`); that refusal shows only in the runtime's own output, like a start with an unreadable enrollment. `--join` does not set up a data directory a machine already ran in when it holds no such record (it has the machine's key, but neither an owner record nor `machine-join.fresh`, which `--join` leaves when it made that key and any start of the runtime removes): its owner is recorded once that machine starts with its enrollment and its server admits it, or, when that cannot happen (its server no longer has it), by naming the owner's computer in `machine-owner` (the refusal prints the command). When the runtime cannot write the record, or the record changes under it while it starts, it says so in its output; a record naming another owner or one it cannot read then stops it the same way SIGTERM does. One `--join` runs at a time in a data directory: from before the machine's key is read until the enrollment is written it holds the newest of `<user-data>/machine-join.lock.<n>`; the next run takes the next number only once that one is marked free or its run is gone (its process ended, or it was taken before the last boot), and no run ever moves or removes another's newest one. `--join` refuses a link from another owner's computer, whatever `--enrollment` path it is given; another owner gets a new machine. The same owner on a new computer names that computer in `machine-owner` (the refusal prints the command) and runs `--join` again.

### The agent setup through the server

A machine whose hello lists the `agents.setup` operation takes the User's agent setup (rules, MCP servers, skills: the bundle `src/main/services/remoteAgentSetup` builds, the one the SSH path copies) from its settings document, not over SSH (agreement «единый механизм…», 2.3). The computer cuts the bundle into units, one per manifest link source (a skill folder, a rule, `CLAUDE.md`, `AGENTS.md`) and one for the rest, seals each unit's tar in 16 MB pieces with a key of its own (AES-256-GCM, bound to the unit, the piece's place and their number) and puts them on the server; the document names the units with their keys (`maintenance.agentSetup`, `src/shared/machineAgentSetup.ts`), and its PUT lists the pieces as `bodies`. The server keeps those bodies while a machine in its roster has a document naming them (pins renewed before every sweep), and refuses a document naming a body it does not wholly have (409 with `missing`): the computer then puts those units up again. A unit already on the server is not sent again (`<userData>/machine-agent-setup.json`), so a changed `CLAUDE.md` sends that file and the manifest, not the skills.

The machine fetches only the units no bundle of its holds, unpacks them into `<program folder>/agent-setup/bundles/<fingerprint>` (made aside, moved in whole), hard-links the units it has from the bundle that holds them (`units.json` in each bundle), and switches the bundle on with the SSH path's activation script, in the members' profile. It does this by itself when its settings arrive; a dropped connection retries a piece, a refusal from the server fails the setup until the next settings or the next request for it. Before a Cloud run turn the computer builds and puts up what changed and asks `agents.setup` with the bundle's fingerprint, which waits for that setup to be on; the computer also looks for changes at its start, every 10 minutes and when a machine greets. A look reads only the files' stat; when it moved, the files whose stat moved are read again and the setup is built only if what they hold changed (Claude Code rewrites the manifests of the skills it syncs, unchanged, every few minutes). `agents.setup` is not queued with the changes that run one at a time: it only waits for the bundle, so a second request for the same bundle sees how far it got. A machine set up over SSH whose program lists the operation gets both paths into the same folder; the one that finds the bundle active already does nothing.

### What a machine gets from this computer

At its first connection a machine's owner chooses what members there get from this computer: the global `CLAUDE.md`, the global `AGENTS.md`, skills, rules, the CLIs' plugins and the variables of Settings → Environment, and which projects are copied now (`src/shared/machineSharing.ts`; `MachineChoiceDialog` in `src/renderer/components/settings/machine-sharing.tsx`, the same step for an AWS instance and a remote VM). A machine that joins by a link is recorded as waiting for the choice (`machineSharing[id] = { pending: true }`) and gets none of it until the choice is made; Settings → Machines offers Finish setup for it. A machine from before the choice existed has no record and gets everything, as before. The choice is changed on the machine's page (From this computer), each switch saved at once. A machine that waits is sent no app settings either (roles, chat rules, saved prompts, participant settings; the User, 2026-12-20), only the automatic-stop switch. `SettingsPublication` leaves out per machine what its owner turned off (`machineSharing`): no environment variables, and an empty plugin set, by which the machine removes the plugins it installed for this computer; the agent setup is built as a variant of the full bundle for each choice in use (`agentSetupVariant`, made from the same files and hard-linked), and the machine's settings name its variant. The machine applies a new variant by itself between turns, never before one, so what is turned off is gone within minutes; turning on something whose units the machine does not hold (skills, say) waits for their download first. A project not chosen is still copied when a chat in it first runs there. The projects chosen and not copied yet are kept with the choice (`projectsToCopy`); after a restart of the app the copies go on once the machine connects (`resumeProjectCopies`), and the tools and the sign-ins wait for Finish setup. A choice made before the Plugins switch existed keeps plugins on.

### Sign-ins through the server

A machine whose hello lists the `sign-in` operation signs a CLI in with that CLI's own sign-in, in the members' profile on the machine (agreement «единый механизм…», 2.4): `codex login --device-auth`, `grok login --device-auth`, `claude auth login`. The page and the code go to the computer as the operation's progress (`interaction`), held in memory only: the journal on the machine never keeps them. Claude's code comes back from the computer as the operation's input, sealed like every operation body; the computer checks it belongs to the page it showed before sending it, and the machine checks it again and asks again on a refusal. The credentials stay where the CLI keeps them on the machine. Skip (`cancel`), the CLI's own limit and the computer going away end the CLI's process: the computer sends `alive` every 15 seconds while it waits (`MACHINE_SIGN_IN_ALIVE_MS`), and the machine ends a sign-in it has heard nothing about for a minute (`MACHINE_SIGN_IN_GONE_MS`). While the page waits for the User the machine says nothing new, so the computer waits six minutes for its next word, longer than the CLI's own five. The desktop side is `MachineSignIns` (`src/main/services/machineSignIns.ts`): the AWS setup's sign-in steps, Accounts on the machine's page and a Cloud run's preparation use it for a machine that joined, and the sign-in card is the same one the SSH path shows. A CLI has one sign-in on a machine at a time: a Cloud run prepared while the same CLI is being signed in from its page shows that one's page and code and ends with it. Tests: `src/machine/signIn.test.ts` (stand-in CLIs, never the real ones) and `src/main/services/machineSignIns.test.ts`.

**Switching the account.** Settings → Machines → a machine → Accounts (a remote VM and an AWS instance alike) names the account of each installed CLI and runs the same `sign-in` to switch it (`MachineAccountSignIns`, `src/main/services/machineAccountSignIns.ts`): one per machine, going on when its page is closed, ending with the machine's `checks`, since only they say which account the CLI is on. For that the machine asks each signed-in CLI for its email after the checks (`src/machine/signedInAccounts.ts`; `account` of the sign-in's check, missing from an older runtime, and then the row says only "Signed in"). `claude auth login` and `grok login` keep the old account until the new sign-in is finished; `codex login` signs it out as it starts, so the page asks first and a cancelled one leaves Codex signed out. A changed account reaches members as a changed variable does: `CliAgentRunner.signInChanged` replaces a kept process at its member's next turn, and one with work still running only once that is over. The model lists and the start defaults said in the hello are read again at once. Claude's sign-in has no limit of its own, so the wrapper ends it after 290 seconds, before the computer stops waiting. Tests: `src/shared/machineAccounts.test.ts`, `src/machine/signedInAccounts.test.ts`, `src/main/services/machineAccountSignIns.test.ts` and `src/renderer/components/settings/machine-accounts.test.tsx`.

### Tools as root: the helper

The runtime never has root. What the agents need from the system (apt packages, the headless browser) it asks of one script, `/usr/local/libexec/accordagents-helper`, which the loader writes with a sudoers line letting the machine's user run that script (`src/main/services/machineRootHelper.ts`); the script takes a closed list of actions, never a command. The helper is how the program itself gets something as root, not a limit on members: a user the loader creates may run anything as root (`src/machine/loader.ts` writes it `NOPASSWD:ALL`), and so may the `ubuntu` user of an AWS instance. A machine joined by hand with `--join` has no helper unless its owner installs it: the tools step then says in words that the machine cannot install tools as root, and the owner installs what is missing themselves. Google Chrome has no Linux arm64 package, so on arm64 (a VM on a Mac) the helper's `chrome` action installs Playwright's Chromium (`MACHINE_PLAYWRIGHT_VERSION`) into `/opt/accordagents/chromium` and links it as `/usr/local/bin/chromium`; on amd64 it installs Google's `.deb`. A failed operation reports the command's last words (`errorMessage`), not only its exit code.

Local check on one Mac: a hub started with `--set-owner` (it prints its `hubId` and `hubKey`), the isolated desktop's `settings.json` naming `{"hub": {"url": "http://127.0.0.1:<port>", "hubId", "hubKey"}}` (`ACCORDAGENTS_HUB_URL` carries no key, so Get link refuses under it), Get link through the UI, then the `--join` command above with a new `--user-data` directory, and the runtime with `--enrollment <user-data>/enrollment.json`.

### The browser of a machine's members

A member on a machine has the tools `app_browser_*` as one on the desktop does, over the machine's own Chrome (`src/main/services/machineBrowser/`). Its tabs are among the others of the chat's panel. What the two sides say about tabs and dev servers goes through the machine's room (`src/shared/machineBrowser.ts`); the live picture of the page the User looks at, and what she does on it, have a room of their own on her server (`src/shared/pageView.ts`, `src/main/services/viewRoom.ts`). That holds what she types, passwords too: it is sealed for the two devices, a message is taken once, and nothing of it is stored or logged on either side or on the server. Each side says every two seconds that it is there. After six seconds of silence the panel shows that no picture comes, and what she did meanwhile is not carried out later.

Chrome starts with the first page a chat needs and ends ten seconds after the last one closes. It runs as a system user of its own, `accordagents-browser`, and its sign-ins are that user's (`/var/lib/accordagents-browser`): one set for the machine's program, all its chats and members. Settings → General → Browser of the desktop holds for it too.

The panel comes up by itself for a page a member opens, on a machine as on the desktop. The machine keeps with each tab when a member last opened a page in it (`openedAt`), so a desktop that was asleep, closed or cut off meanwhile sees on the next contact what it missed, once: a panel the User closed stays closed until a member opens another page. A machine whose program is from before `openedAt` tells only a desktop it can reach.

**What keeps a member's command from the browser.** The site cards ask before a member opens a site; a command in its shell must not get around them. So the browser opens no port and no display: the only way to drive it is the pipe it was started with, whose other end the program holds. The helper starts it only for the program of one of this machine's services (`src/main/services/machineBrowserScripts.ts`), and the program cannot be traced or debugged by other commands of its user. `scripts/machine-browser-closed.test.mjs` tries the ways around it on a real machine: the helper asked from a shell, the pipe taken from the program or from Chrome, the folder of the sign-ins, a debugger's port. Run `npm run test:machine-browser-closed` there as the machine's user, on a machine for tests: it makes a service of its own and removes it.

**What does not keep it.** A command with sudo can reach the browser, the pages in it and its sign-ins, and so can one that replaces the program's own files, which belong to the same user. That is what a command with full access can do on the User's own computer, where it runs with her rights. A machine is as private as the members the User lets work there.

**When something ends.** A tab stays until the User, a member or the page itself closes it. A Chrome told to close reports its pages closed too, for as long as that takes, so nothing it says after that counts; one that the system ends reports none. A page is opened again by its address after the program, Chrome or the machine restarted (after the program's own restart the page that was there, not one still on its way); what was typed into it and not sent is gone, a sign-in stays (one made less than half a minute before Chrome was killed may not). Short of memory, Chrome is ended before the program and the members, and the tab says so. A page that did not open says why until another comes: the program stops Chrome's own repeated tries, and a download, a stopped load or an answer without a page leaves the tab where it was. A browser alone needs about 1 GB, so a new AWS instance has 4 GB (`AWS_WORKER_INSTANCE_TYPE_DEFAULT`); one from before keeps its size.

### Virtual machines on a Mac: what closes the Mac to them

A Mac that hosts virtual machines runs them with Lima's user-mode network, so all their traffic leaves through the sockets of Lima's agent, under the machines' service account (`src/main/services/hostedMachines/hostScripts.ts`). Two things close what is not the internet. The network rule (a pf anchor on that account) closes the local network and the other machines; it passes every packet of the account's own TCP on 127.0.0.1 (`flags any no state`), Lima's ssh to the machine, because on a Mac whose firewall filters `lo0` the machine's answers otherwise fell to the block and its setup hung (a Mac mini, 2026-12-21). macOS's firewall may skip traffic to the Mac's own addresses (some Macs skip `lo0`), so the Mac itself is closed by a macOS sandbox profile under which every start of Lima runs: no IPv4 address of the Mac and no IPv6 at all (the machines' network is IPv4 only), except the one port Lima's ssh to the machine listens on, which the command fixes in the machine's settings before the start (`HOSTED_SANDBOX_PROFILE`). Before each start the command checks under the profile that no address of the Mac answers, and refuses to start the machine otherwise. The User chose this as the first step on 2026-12-20; the later step is an own Lima build that filters addresses itself.

### systemd unit

```ini
[Unit]
Description=AccordAgents machine
After=network-online.target
Wants=network-online.target

[Service]
User=ubuntu
Environment=ACCORDAGENTS_MACHINE_ENROLLMENT=/home/ubuntu/accordagents-machine/enrollment.json
Environment=ACCORDAGENTS_USER_DATA_DIR=/home/ubuntu/.accordagents/machine
Environment=ACCORDAGENTS_MACHINE_NAME=my-cloud-box
ExecStart=/usr/bin/node /home/ubuntu/accordagents-machine/accordagents-machine.cjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

## Run recovery and Stop (2026-09-06 follow-up)

The desktop now saves a run intent **before** sending `machine.turn.request`;
an intent that cannot be saved never starts a provider turn. Both `pendingRuns`
and `pendingCancels` are retained when a fresh `SettingsService` reads the file,
and settings writes replace the file atomically. A retained intent is queried
after restart, never automatically replayed. A provisional `unknown` answer
cannot overwrite a terminal already saved from the machine.

Native continuations created by `ChatService` after an approval participate in
the host's live-run inventory, Stop, and result outbox. Releasing the provider
controller is not the final result: the host waits for the continuation's caller
to append its final messages and for the chat save to complete. Stop on a pending
machine continuation that the desktop did not dispatch is routed to its home
machine. The replica rejects a desktop stale-recovery mark only for participants
owned by this machine; recovery of desktop-local participants still replicates.

Outbound commands are serialized starting with sealing. Stop before the first
frame write prevents dispatch, including time spent queued behind other traffic;
an ambiguous failed write retains both the intent and any requested Stop for
reconciliation. A result acknowledgement binds to its receipt UUID and machine
finish time, so an older native continuation's acknowledgement cannot remove a
newer result that reused the same run id. A missing desktop chat is a failed save,
not permission to discard the machine's result.

Codex Stop captures child process identities before native interruption can
reparent them, terminates the remaining tree, and waits until those processes
have exited. A provider process exiting first is not confirmation; a zombie that
has stopped executing is. The provider session id remains resumable.

Focused verification: `test:permissions` 855 passed / 8 skipped,
`test:machines` 33 passed, and the Cloudflare relay/mailbox tests 30 passed.
The relay-room test now subscribes to the desktop's phone-join event before
opening the phone, avoiding a missed-event hang. Typecheck and production build
passed. Full-diff review found and corrected the persistence, native-continuation,
receipt-acknowledgement and dispatch/cancel issues covered by these regressions.

### Real desktop and EC2 verification, 2026-09-06

An isolated Electron instance on macOS controlled a separate headless runtime on
the User's EC2 (Linux x64, Node 22.23.1, Codex 0.153.4) through the deployed public
relay. Only synthetic chats and test settings were replicated; native provider
authentication already on the EC2 was reused, not copied from the desktop.

- Initial reply and 20 consecutive warm turns passed with one app-server process;
  full-answer durations were 3.4–11.9 seconds, median approximately 5 seconds.
  These are not first-token latency measurements.
- A real app permission card was answered on the desktop and resumed the member
  on EC2. Stop removed a verified live Python child in 192 ms in the first probe
  and 170 ms after the update; the desktop showed `stopped by user` afterwards.
- A subsequent EC2 turn completed after Stop and the runtime update; its receipt
  UUID was stored on the desktop and the machine outbox was empty after ACK.
- A desktop restart during a real EC2 command also preserved its full late
  result and receipt, with an empty outbox after ACK. Freezing only the EC2
  runtime before Stop showed the waiting badge; after unfreezing, the actual
  command exited and only then did the desktop report `stopped by user`.
- Against a separate macOS machine runtime, closing and restarting the isolated
  desktop during a live command preserved the final reply without a false
  interruption. Stop followed by another turn preserved the native session id.

Screenshots: `screenshots/qa-ec2-updated-real-relay.png` and
`screenshots/qa-machine-codex-stop-real-relay.png`. This proves the tested vertical
slice, not the full cutover: physical-phone QA, Claude quota-dependent QA, durable
delivery of all events, process recovery after a runtime crash and the remaining
event-contract work are still required.

## Durable conversation and outcome delivery (2026-09-06)

(History. The conversation sync/delta/backdelta rows this section describes
were retired on 2026-10-01 in favour of chat change events; the inventory and
copy barriers below no longer exist. The sealed mailbox went with the relay on
2026-10-26: these events now go through the User's server's order.)

The conversation sync/delta/backdelta and finished/finished-ack rows in the table
above now use `DeviceEventChannel` and the pairing's sealed mailbox as well as
the live room. New enrollment requires and registers that mailbox. Native turn
commands, progress, settings and approval RPCs used the direct sealed link at
that stage; the command and approval sections below supersede that limitation.
Progress conversion remains required before cutover. The terminal file outbox
is retained until its receipt is applied; SQLite additionally retains its signed
event and fragments, including the desktop's acknowledgement, across disconnect.
No native action is replayed by this delivery layer.

Failed durable copy batches retry their retained event rather than automatically
sending a full copy three times. A restarted machine restores the partial-copy
barrier and inventory before connecting, so previously applied batches are not
mistaken for offline replies. Legacy direct-wire test paths still exercise their
older bounded resync behavior. A late terminal clears only its run's metadata
before publishing the snapshot, preserving other concurrent runs and keeping
the sidebar and saved chat consistent.

The real QA driver `qa-machine-mailbox-return.cjs` uses an isolated Electron
profile and a separate native Codex runtime against the published public relay:
it closes the controller during an actual Python command, waits for the relay
to accept the completed outcome, stops that QA machine, then restarts only the
controller. It checks the returned answer, saved run state and retained intents;
with `QA_NEW_CHAT=1` it also checks the visible sidebar has stopped spinning.
`QA_RESUME_MARKER` resumes observation of an already executed probe; it never
replays its command. This Mac check does not replace Linux or physical-phone QA.

The fresh-chat public-relay probe passed with marker
`BUFFERED_REPLY_70f528c21c6747079a6fd8fa064261be`; screenshot
`screenshots/qa-machine-mailbox-return.png` was inspected. It also exposed and
fixed a startup race: a delayed initial sidebar list could overwrite a newer
pushed terminal state. Summary refreshes now preserve updates received since
their read began, and an older refresh cannot overwrite a newer refresh.

Verification for this delivery slice: 51 machine tests, 84 storage tests,
856 permission/cancellation tests (8 platform skips), 24 snapshot/update tests,
and the targeted chat-action renderer tests passed; typecheck, production build,
color and unused/orphan checks passed. The repository-wide line-count guard
still fails on pre-existing oversized renderer files, including the two touched
action hooks (previously 638 and 599 lines); unrelated file splitting is not
part of this change. Review covered persistence, receipt loss, apply failure,
fragment repair, restarts, ownership and the full changed data path. Full
transition acceptance remains open as listed below and in the event contract.

## Native process ownership — Mac and Linux real-provider verification

Codex and Claude resident sessions on macOS/Linux now share one supervisor
process per app data directory. Each participant session owns a separate SQLite
lease and increasing process generation in `native-processes.sqlite3`. The
supervisor starts a shell gate, records its PID and birth identity durably, and
only then permits `exec` of the provider; the shell is replaced by the provider,
so there is no extra resident process per participant. The gate uses its own
file descriptor and cannot consume native stdin. A failed receipt write admits
no provider input; transport initialization failure never replays the prompt
through a one-shot CLI.

When the app crashes, the supervisor remains alive to close and verify its own
provider trees. Stop captures descendants before closing stdin, including Claude
background work in separate process groups. A new app waits for the previous
supervisor's stored closure; losing the supervisor itself does not prove Stop.

The supervisor belongs to its app: on macOS it ignores the quit the system
sends every instance of the app's bundle at once (Quit & Reopen after a
privacy permission changes, logout; Electron turns SIGTERM into the same quit)
and ends when its app disconnects, after closing its sessions. A supervisor
that dies anyway (SIGKILL, a crash) takes its providers with it: before the
gate shell execs the provider it leaves a watchdog in the provider's process
group that holds the gate open, and when the gate closes without the provider
having exited (the kernel closes it with the dead supervisor) the watchdog
sends the group SIGTERM and, 2 s later, SIGKILL. On 2026-12-07 a Quit & Reopen
after a Screen Recording change quit the supervisor instances within 10 ms;
three Claude Code members kept editing files for minutes with nobody reading
them, and none could start again.

A new start whose previous supervisor is gone without a closing receipt, on
the same verified host and boot, ends what that lease has of its own: its
provider and each process it recorded while the pid still carries the
recorded start time, their children by parent pid, and the members of the
provider's process group while that group is provably the provider's (the
recorded provider leads it, or a recorded process is still in it). SIGTERM,
SIGKILL after 2 s, then it waits until nothing of its own runs, closes the
lease as `orphans-terminated` and starts. The same rule decides whether a
lease is gone and what is signalled. A group whose leader and recorded
processes are all gone may have ended while nobody watched and its id gone to
an unrelated process's group, so its members are unproven: never signalled,
and they do not hold the next start. Only the supervisor, which samples its
own provider without a gap, follows the group after its leader exits. A lease
whose app still runs elsewhere, one of an unverified or unrecorded host or
boot, and a pid now held by another process are never touched, and nothing is
signalled for them (not even the old supervisor). The same app instance that
lost its supervisor gets its sessions back this way: its native handles report
the provider as exited at once, every member kind starts a new process on its
next message, and the close is confirmed once nothing of it runs; a check
without that proof is tried again every 5 s, so the chat is not held until a
restart. A member's Stop (and the main session's force stop) ends such
orphans too, and never reports "stopped" without proof: it names processes
still running after SIGKILL, unproven processes left in the earlier CLI's
group (the User can end them if they are its own), and a check that could not
be made (an unreadable process table, a lease with no host and boot).
An answered approval or choice card whose executor is gone on the same boot,
its supervisor and every process of its own with it, stops waiting; the
answer is still never applied a second time.
A different OS boot on the same OS host permits retiring the old process lease,
but says nothing about whether the old command executed. Linux identities use
kernel boot ID and `/proc/<pid>/stat` start ticks, independent of wall time;
macOS `ps` reads use a fixed UTC/C environment. The Linux field semantics come
from the [kernel proc documentation](https://www.kernel.org/doc/html/v6.15/filesystems/proc.html).
Normal machine shutdown drains active outcomes to the durable channel before
closing it; a failed final save does not count as completed shutdown.

The supervisor's local IPC is bounded to 64 KiB input/output chunks and preserves
backpressure per session. Three local echo sessions shared one supervisor with
59,280 KiB RSS, median 0.10 ms / p95 0.30 ms round trip, and 915 bytes of process
receipts in a 12 KiB database (measurement before adding OS host/boot fields).
This is synthetic local overhead, not Codex latency, Linux resource usage or a
relay cost measurement. A separate 42,047,781-byte input passed unchanged and
left less than 2 KiB of process metadata. No prompt, response, CLI arguments or
environment is written into the process registry: only scoped process identities,
a hashed OS host identity, boot identity, generation and shutdown state. The
registry stays on that machine and is not replicated or uploaded.

Local checks: 152 lifecycle / CLI protocol tests passed with two platform skips,
including guarded Codex and Claude protocol fixtures, process crashes, detached
children, full-disk refusal, blocked output in one of two sessions, large output,
large stdin, synchronous/asynchronous startup refusal and concurrent shutdown;
296 chat / machine-link / machine-host tests also passed. These support the real
Electron/public-relay checks completed on 2026-09-06 with native Codex 0.153.4 on
macOS and the User's Linux EC2, using isolated profiles and synthetic chats.
Foreground Stop confirmed process exit in 705 ms on Mac and 959 ms on Linux;
subsequent turns resumed the same native session and retained its context.
Killing each machine runtime while its provider was executing a child command
left the supervisor alive to verify the old process tree was gone before a new
runtime resumed the session. The desktop showed the lost turn as failed, never
as a confirmed User Stop. A frozen Mac runtime produced the waiting-for-machine
Stop badge and confirmed interruption only after it returned. A completed reply
arrived through the public mailbox after the controller restarted with the
machine already shut down. Linux also passed an approval answered through the
desktop card and normal shutdown with no remaining owned provider processes.
The EC2 was stopped again after QA. Real Claude verification remains blocked by
the provider quota; physical-phone checks remain open. Windows and other provider
paths have not acquired this process-ownership mechanism yet.

### Durable command admission, 2026-09-06

`NativeCommandStore` now owns dispatch admission in `accordagents.sqlite3`.
The source commits a signed request; through the User's server it keeps no
recipient rows, and the server's order delivers it. An already enrolled, offline
machine shows "Waiting for <name>"; neither simultaneous connectivity
nor a new SSH process is required. The receiver records acceptance before ACK,
serializes commands per member session in signed logical order, and claims its
executor generation before native input. A retained Stop uses an independent
stream and a durable tombstone, including when it arrives before its request.

After runtime loss a claimed command is never replayed. Recovery requires the
previous app identity to be gone and its guardian to have closed the provider
tree (or verified reboot of the same OS host); it then records an uncertain
execution outcome. A terminal has one immutable identity, including through
concurrent Stop, shutdown and failed-write retries. Receiver application of
the started state and terminal must save successfully before their ACKs.

Each request retains its settings snapshot, encrypted before event/blob
persistence, so a later settings change cannot change an offline command.
Separate settings updates are also durable and sealed. The receiver replaces
configuration and its locally encrypted environment in one fsynced atomic write;
an unreadable source secret refuses export instead of silently removing that
variable on the machine. Concurrent headless starts publish one complete secret
key exclusively, and a corrupt key is never replaced.

Real Electron/public-relay QA on 2026-09-06: an offline request showed the waiting
badge and completed after machine startup; another command and its answer
crossed the mailbox with no simultaneous controller/machine connection, then
appeared once after desktop restart with the machine already off. Stop queued
offline was delivered and confirmed; a separate Stop on a running Python child
confirmed in 631 ms with that PID gone. The next Codex turn resumed the same
session and returned an earlier marker from context. Supporting failure tests
cover failed admission, failed claim/terminal/started-state writes, early Stop,
duplicate recovery, a surviving guardian, settings/key failures, and receipt
index repair. These results do not mark the full transition or cutover ready:
durable approvals, PWA and the remaining event contract are still open.

## Cost on a large chat

Every conversation snapshot on the desktop triggers a replication pass for the
chats a machine hosts; unchanged message objects cache their hashes and queued
snapshots coalesce. The new durable channel was measured with 14,000 synthetic
rows / 42,047,781 bytes of message JSON: 94 batches, 281 mailbox POSTs,
75,153,690 bytes of sealed HTTP bodies, maximum 700,124 bytes per POST. Fragment
base64 inside the sealed envelope explains the extra encoding overhead compared
with the earlier direct-link measurement (~55 MB). Local encoding, SQLite
persistence and a fake successful HTTP sink took 10.45 s; this is not network
latency. Cold stamps took 72.7 ms; warm shared-object passes had median 0.30 ms /
p95 0.70 ms. A later full copy can still repeat this cost when the desktop's
volatile replication inventory is lost; the machine's incoming inventory persists.

A fresh read-only measurement of the User's actual database found the largest
chat by message bytes had 329 rows / 3,483,428 bytes, with a 333,527-byte largest
message; the largest conversation shell was 750,744 bytes. No content left the
computer for that measurement. The 14,000-row case is a historical scale fixture,
not a claim about today's largest chat. A separate public-mailbox probe carried
13,920,011 raw bytes in 36 fragments, maximum 700,218 bytes per POST, and applied
once after sender exit. Single large messages and metadata in the converted
events now fragment. In the isolated QA profile a retained command body was at
most 99,459 bytes (settings ciphertext included), a settings update 98,658 bytes,
and started/Stop bodies 173/133 bytes; these are QA settings, not a new measurement
of the User's catalogue. Their large bodies use the same fragments and bounded
SQLite stdin path, rather than one CLI argument or relay frame. Progress and
approval control are covered below.

Bodies, fragments and event headers stay in the endpoints' local SQLite and,
since the User's server carries them, in its order too. Both forget them after
grace periods: a device its own events a week after the server has them, the
server as `docs/parity-requirements.md` (phase 2) states. The relay cost
measurement ended with the relay.

## Durable approval decisions (2026-09-06)

Approval requests, updates, decisions and results now travel as signed
device events through the User's server's order (the sealed live room and
mailbox until 2026-10-26). The table's earlier synchronous
card RPC is superseded: the desktop commits the decision locally and displays
"Approval saved" or "Refusal saved" while application is unconfirmed, including
while the machine is offline. A result is correlated by decision id, not just
card id; concurrent retries cannot resolve a different decision's call. Queued
feedback survives ordinary card notifications and clears only for its matching
receipt, including a result arriving before the local callback finishes.

`native_approval_effects` in the machine's SQLite claims each approval once,
after validation and before changing permissions, applying an app tool or
answering the provider. Codex decisions wait for the native adapter's delivery
acknowledgement. A failed pre-effect claim leaves the decision queued; a failed
result write retries the same response without applying again. After process
loss, an existing claim cannot be reused: the old executor must be proven gone,
and missing delivery confirmation is reported as uncertain. Stop can still
enter while an approval waits for native delivery; shutdown drains that work.
This guards native effects; canonical conflict projection across all peers is
still separate unfinished work.

Real Electron/Codex/public-relay QA: with the machine frozen, "allow once" saved
locally in 229 ms. The desktop was killed, the machine resumed and fetched the
requested page, then the machine was stopped before the desktop restarted.
The new desktop received the approved card and the single "Example Domain"
answer from the mailbox, with exactly one native approval claim. A second
permission request on the final build was refused through the real card and
stored as denied with its own receipt, without a lingering waiting badge.
These are macOS checks; they do not claim physical-phone, Linux approval-replay
or Claude verification for this change.

On that real QA chat the decision body was 347 bytes, result 1,115 bytes and
native-effect identity fields 294 bytes before SQLite overhead. A decision or
result carries its card/policies, not the 14,000-message history; a large edited
proposal uses the existing bounded blob fragments and SQLite stdin path.
The whole conversation snapshot/save path still has the previously measured
large-chat cost. Approval bodies/receipts remain on user machines in SQLite
and in the User's server's order until its retention forgets them.

## Artifact revision identity (2026-09-06)

Artifact bodies now live in immutable `artifact_revisions` rows, identified by
the version event id and SHA-256 of the exact UTF-8 content. Display numbers
live in a separate projection; signatures and draft provenance bind to the
immutable identity. Re-projecting one of two competing v2 revisions retains
the other body and its signatures, without counting them toward the winner.
Projection validates revision ancestry and never executes an external action.

The desktop signs using the identity/hash it displayed and submits revisions
with the base identity/hash it read. A stale base is rejected, including when
the displayed number stayed the same. Retrying on the new base preserves the
user's typed text and revision note; successful edits refresh the version list.
App MCP accepts the same identity guards. Numeric-only legacy callers still
resolve the requested version at apply time; universal artifact event emission
must carry the resolved immutable identity, not re-resolve it on another peer.

Legacy migration copies one version per read, then atomically binds signatures,
sources and cached publication responses. Failure leaves the migration
restartable; a completion marker prevents a second migrating process from
re-binding old signatures after projection. Old tables remain for recovery,
but their version/signature INSERT/UPDATE paths are fenced against old binaries.
This is not downgrade support: cutover still requires the verified application
drain and database backup before a new binary opens user data.

The current User chat contains two published artifacts and five versions:
132,622 bytes of content in total, with a largest version of 34,491 bytes.
This is that chat's measurement, not a whole-installation census. Legacy bodies
temporarily occupy both old and new local SQLite tables. A version remains
limited to 512 KiB; SQL, including escaped bodies, now goes through stdin rather
than an operating-system argument. The tested signature list is under 1 KiB
and does not embed the body or conversation. This step adds no relay payload;
artifact event fan-out, losing-revision UI and conflict replay are still open.

Verification for this storage step: 75 service/MCP/chat-rename cases, the 17-tool
terminology guard and 20 artifact renderer/navigation cases pass. Fault cases
cover migration write failure/retry, concurrent migration/publication/revision,
old-writer rejection and two offline v2 identities with accumulating signatures.
In an isolated real Electron instance, User created and signed v1, saved a
512-KiB unsigned v2, restarted the app and read both identities unchanged; a
concurrent edit then produced a stale-base response, and the UI retry saved the
typed text and note intact while preserving the original v1 signature.

## Durable streaming and SQLite throughput (2026-09-06)

Machine progress now uses signed text/activity deltas in the same per-run stream
as the terminal. Text coalesces at 100 ms; observed tool/status transitions are
retained. The sender retries an identical failed frame before later frames and
holds the terminal until all preceding progress is stored. A SQLite projection
stores only frame references; loading a pending message reconstructs its partial
answer without updating every conversation/message row for each token. Startup
replays locally authored events committed before a projection failure, and a
crash outcome retains that partial output beside its diagnostic. It does not
invent a completed reply or replay the native command.

Storage reuses a `sqlite3` process through stdin/stdout, opening a fresh database
connection for each operation and closing it before reporting success. Temporary
tables, PRAGMA state and uncommitted transactions cannot leak into the next
operation; `.bail on` rolls back a failed batch. A timeout kills the process and
rejects without retrying an operation whose commit is uncertain. The process
exits after one idle second or parent-pipe closure. Applied-event/ACK caches are
bounded to 2,048 identities and never stand in for a successful SQLite commit.

The size regression uses a 14,000-row, roughly 41-MB chat and database triggers
that forbid rewriting its conversation/message rows during progress. A 1-MiB
answer in 256 chunks produces under 1.3 MB of delta JSON, versus over 130 MB of
cumulative snapshots; even a blocked writer queues under 1.5 MB of deltas while
preserving 256 distinct activity changes. Frame bodies and references remain in
the owning and receiving machines' SQLite/blob stores and in the User's server's
order, which forgets a run's events a day after the run. SQL goes through pipes,
never a growing command argument.

Real isolated Electron + native Codex + public-relay verification on macOS:
a desktop restart during streaming retained the received prefix, and a later
machine SIGKILL between event commit and projection commit retained 4,794
characters with an honest failed outcome and no automatic rerun. Stop confirmed
interruption, retained 3,353 characters in the existing processing transcript,
and a following request completed through session resume. The measured 80-line,
12,287-character answer produced 660 frames / 1,194,233 bytes of event-envelope
JSON; average creation-to-application delay was 732 ms, maximum 2,276 ms, and the
terminal took 2,525 ms. This is a material improvement over the initial 195-second
backlog, not proof of end-to-end latency parity or of Linux/phone behavior.

Checks: storage 87/87, machines/relay 63/63, final progress/SQLite/channel 15/15,
and final host/link 12/12. The broad permissions run had 863 passes, 8 skips and
one four-second fixture-startup failure under load; that shutdown case passed
in an isolated rerun. Real Claude streaming is unverified while its quota is
unavailable. These checks complete this streaming slice, not the whole signed
machines transition or its final release gate.

## Where the machine keeps data

Under the user-data directory: `accordagents.sqlite3` (its copy of the chats it hosts, artifacts, chat events), `settings.json` (the desktop's shareable settings plus the machine's own records), `machine-secrets.key` (0600; seals the machine's secrets), `machine-outbox.json` (finished turns not yet acknowledged by the desktop; an unreadable file is never overwritten, a damaged one is set aside as `.corrupt-<time>` and, if it cannot be moved or copied aside, is left untouched and reported instead of being overwritten, entries with an unexpected shape are archived in `.rejected-<time>.json` and, until that archive is written, carried back into the outbox file so a later write never discards them; a failed write is retried every 30 s and reported in the machine's hello, which the Machines settings show as a warning), `machine-instance.json` (start counter, advanced atomically; when it cannot be read or written the machine publishes no sequence and the desktop falls back to the start time), `chats/<id>/` (history files the CLIs read), `debug-logs/`.

## Local QA on one Mac

`scripts/probes/machines/` holds the drivers used for the end-to-end check: an isolated desktop (`ACCORDAGENTS_USER_DATA_DIR=/private/tmp/accordagents-qa-machines npx electron . --remote-debugging-port=9223`) with a server of the User's set up in Settings → Server, `qa-create-machine.cjs` (mints the enrollment through the bridge), the machine runtime started with that enrollment and its own user-data directory, `qa-wait-machine.cjs`, `qa-machine-turn2.cjs <marker>` (a member turn through the real UI), `qa-machine-approval.cjs` (a permission approval answered on the desktop for a member on the machine), `qa-machine-stop.cjs` (Stop, no orphaned processes), `qa-machine-stop-unreachable.cjs` (Stop while the machine process is frozen: waiting state, then confirmation), and `qa-machine-second-turn.cjs <conversationId> [marker]` (a second turn on the resident session). They were written against a local relay under `wrangler dev`, which went with the relay on 2026-10-26; a recipe with a local server is not written down yet. A plain `http:` server address is accepted only on this computer. In-process, `scripts/machine-hub-order.test.mjs` (`npm run test:hub`) runs the desktop's and the machine's services through a real server: turns, streaming, approvals and Stop, and the server folding the machine's reply with the desktop away.

## Not yet on machines (tracked, next)

- User choices (`User choice:` blocks) raised by a member on a machine reach the desktop as ordinary messages; the answer travels back as the next user message, which is the same round trip a local member gets. Nothing else is forwarded for them yet.
- A machine-hosted member's requests to other members run on the machine's copy; routing them to the other members' home machines follows the event contract (`docs/machines/02-event-contract.md`).
- Conversation copies/deltas, native command admission/Stop, settings, approvals, progress and terminal outcomes now use durable delivery and accepted-event clock observation; the PWA's IndexedDB clock/outbox and chat-wide event projections remain.
- The install/upgrade service exists (`MachineInstallerService`, `docs/machines/04-install-and-upgrade.md`): versioned releases, a proven drain before replacement, rollback on a failed connect, and mirror bootstrap that refuses a dirty mirror. It is not wired to `main.ts` or the Machines UI yet, and has not been run against a real Linux machine, so the steps above stay manual until both are done.
- The machine-owned three-hour AWS idle stop now gets its key from the setup command and the installer (`docs/machines/04-install-and-upgrade.md`, "The automatic-stop key"); it has not yet been verified stopping the User's real instance. A stopped machine is now started by the User's server, with a start-only key the desktop gives it (same document, "The start key"); this has not been verified on the User's instance from her phone. The current manual QA deployment is not an always-on production installation.
- The legacy worker path and the cloud-only prompt branch remain until the cutover commit removes them.
