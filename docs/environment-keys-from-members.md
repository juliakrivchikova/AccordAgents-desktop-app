# Settings → Environment from members, and task keys from it

Decided by the User on 2026-12-01 (item 8 of the members' friction list).

## Task keys by name

A scheduled task can take a key from Settings → Environment by name:
`app_scripts_request_change` with `environmentNames: ["GH_TOKEN"]`. The task
gets the variable's **current** value at every run, under the same name, so a
value the User changes in Settings reaches the next run; there is no copy.

- Nothing to enter on a card for such a key, so it follows the rule of the
  scheduled tasks switch (no card while "Manage scheduled tasks without
  asking" is on and the member's mode runs commands without asking).
- A variable that is missing or switched off leaves the task waiting
  (`waiting-for-keys`; the run is recorded as blocked with
  "Waiting for GH_TOKEN in Settings → Environment.") until it is there again.
- Only Settings → Environment variables, listed and switched on, never the
  member's shell profile. A task on a cloud machine reads them as the
  computer last published them to that machine (`MachineServerSettings`).
- Names are refused when they would change how the script starts (the same
  rule as card keys: `NODE_*`, `LD_*`, `DYLD_*`, `PATH`...) or when they are
  also card keys.
- Values are redacted from run history and from what the task posts, as card
  keys are.

Code: `normalizeEnvironmentNames` (`scripts/scriptText.ts`), the run in
`scripts/runs/scriptRuns.ts` (`ScriptServiceOptions.environment`), the status
in `scripts/records/scriptRecords.ts`; read through
`AgentEnvironment.agentEnvironmentValues` on both hosts.

## A member saves a value without seeing it

`app_environment_save` takes `name` and `fromFile`. The member's own command
writes the value into a file without printing it (so the member's CLI, its
sandbox and its permission prompts apply to that command exactly as in its
terminal), then the app reads the file **where the member runs** and saves it.
The file must be in the chat's project folder or the temporary folder; a
trailing newline is dropped; `deleteFile` removes it after the save.

- A **new** name is saved at once.
- **Replacing** a name that exists, or a name that changes how programs start
  (`agentEnvironmentNameChangesHowProgramsStart`: `PATH`, `NODE_OPTIONS`,
  `DYLD_*`, `LD_*`, `PYTHON*`, `GIT_*`, proxies, certificates, the CLIs' own
  folders, `*_BASE_URL`...), waits for the User on a card that shows the name
  and the file, never the value. Nothing holds the value while the card waits:
  the file is read again when she approves; a file that is gone keeps the card
  pending with the reason.
- The value is never in a tool result, a chat message, a card, the server's
  feed or a debug log: only the name is. The Environment page shows it as it
  shows every value (first and last four characters of a long one).
- The check "is this name new" and the write happen with nothing in between
  (`saveMemberAgentEnvironmentVariable`), so two members saving the same new
  name cannot both count as new.

Why a tool that reads a file rather than a helper command or a tool that runs
a command: the app never runs a member's command itself (that would bypass
the member's CLI sandbox and prompts), and every CLI (Claude Code, Codex,
Antigravity, Grok) reaches the app's tools the same way on this computer and
on a cloud machine, with no extra program on PATH and no network access from
inside a sandbox.

### A member on a cloud machine

Settings → Environment is kept on the computer. A member on a machine saves
through the machine link: `machine.environment.save` goes to the computer
sealed for it, through the User's server (which carries it unread), and the
computer answers `machine.environment.saved`. The saved variable reaches the
machine with the settings the computer publishes after every change. While the
computer is not connected the save fails with that reason and nothing is kept
on the machine to send later.

Code: `chat/tools/environmentSaves.ts` (the tool and the card), the approve
path in `chat/approvals/approvalDecisions.ts`, `desktopApp/memberEnvironment.ts`
(the computer's save: members are restarted after their turn, as after a save
on the page), `MachineHost.requestEnvironmentSave` and
`MachineMessages.answerEnvironmentSave`.
