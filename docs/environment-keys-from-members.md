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

The file is read only as a file the member's command wrote for this: a regular
file of this computer's user, opened without following a link and without
waiting on a pipe, with no other name (a hard link would bring in a file from
outside the two folders, which following links alone does not catch), and
still at the checked path once open.

- A **new** name is saved at once only while the User's switch Settings →
  General → New chats → **Save environment variables without asking** is on
  (off by default, the User, 2026-12-02) and the member runs in a mode that
  runs commands without asking her (`savesEnvironmentVariablesItself`: the
  same modes as scheduled tasks without a card, `managesScheduledTasksItself`).
  Otherwise a new name waits for her card too. The switch is part of
  `newChatDefaults`, so it reaches machines with the settings the computer
  publishes, and a member on a machine follows it as a local one does; the
  computer checks it again when it saves (`saveMemberEnvironment`), so a
  switch turned off before the machine heard of it still asks. The
  member's access text says which applies (`environmentAccessLines`), and it
  is said again when the switch or its mode changes.
- Whatever the switch says, **replacing** a name that is listed (on, or off
  until a new value is saved), saving a name the User **deleted** (the
  computer sets it and she took it away from members), or a name that
  changes how programs start or
  which account or backend they use (`agentEnvironmentNameChangesHowProgramsStart`: `PATH`, `NODE_OPTIONS`,
  `DYLD_*`, `LD_*`, `PYTHON*`, `GIT_*`, compilers and build flags, proxies,
  certificates, the CLIs' own folders, keys and backends `ANTHROPIC_*`,
  `CLAUDE_*`, `OPENAI_*`, `CODEX_*`, `GEMINI_*`, `XAI_*`, `GROK_*`, cloud
  accounts `AWS_*`, `AZURE_*`, `GOOGLE_APPLICATION_CREDENTIALS`, `KUBECONFIG`,
  `*_BASE_URL`, `*_HOST`, `*_HOME`, `*_CONFIG*`...), always waits for the User on a
  card that shows the name and the file, never the value, and says where the
  name stands. Nothing holds the value while the card waits: the file is read
  again when she approves; a file that is gone keeps the card pending with the
  reason. A card that said Save (a new or deleted name) never replaces: when
  the name was saved since it was asked (another member's card, the page),
  approving it keeps it pending and says so; the member asks again to
  replace it. A variable that was off until a new value is saved is on again
  once the approved value is saved, as after a save on the page; the card
  says so.
- The value is never in a tool result, a chat message, a card, the server's
  feed or a debug log: only the name is. The Environment page shows it as it
  shows every value (first and last four characters of a long one).
- The check "where does this name stand" and the write happen with nothing in
  between (`saveMemberAgentEnvironmentVariable`), so two members saving the
  same new name cannot both count as new.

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
computer answers `machine.environment.answer`. Where a name stands (for the
card's words) is asked of the computer the same way
(`machine.environment.state`), so a machine member's card reads as a local
member's. The saved variable reaches the machine with the settings the
computer publishes after every change. While the computer is not connected
the save fails with that reason and nothing is kept on the machine to send
later; an approved card first asks the computer where the name stands, so
with the computer away it stays pending, nothing claimed, and can be answered
again once it is back.

Code: `chat/tools/environmentSaves.ts` (the tool, the card and
`savesNewVariablesWithoutCard`), the approve
path in `chat/approvals/approvalDecisions.ts`, `desktopApp/memberEnvironment.ts`
(the computer's save: members are restarted after their turn, as after a save
on the page), `MachineHost.requestEnvironmentSave` / `requestEnvironmentState` and
`MachineMessages.answerEnvironment`.
