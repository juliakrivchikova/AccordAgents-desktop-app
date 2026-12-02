# Tasks and the board

Tasks and per-project boards live only on the User's server. The desktop,
machines and members reach them through it; nothing keeps a copy.

## Where things are

- `src/shared/tasks.ts` — the wire format: tasks, boards (columns with a kind:
  backlog, open, blocked, done), requests, limits.
- `src/hub/hubTasks.ts`, `src/hub/taskRows.ts` — the server's store at
  `/v3/tasks`: owner vs member rights (a member changes its own chat's
  project), versions (`baseVersion`), retries (`requestId`), the `changes`
  feed and `head` (change sequence + waiting count), `open-assigned`.
- `src/main/services/taskTools.ts` — members' `app_tasks_*` tools.
- `src/main/services/chat/tasks/chatTasks.ts` — the task a delegation makes or
  gives again, and the main session's wake when someone else moves one of its
  tasks to a blocked or done column (once per move, folded into a resume that
  is due anyway).
- `src/main/services/desktopTasks.ts` — the User's own requests from her
  windows and the poll of the server's `head`/`changes`.
- `src/main/services/taskSync.ts` — the computer writes each open task's plan
  and live state from its chats (last write wins, never a new version).
- `src/shared/taskLive.ts` — which task a member's work belongs to, and a
  task's live state.
- Renderer: `src/renderer/components/tasks/` (side panel, task view, board
  window at `#tasks`, sidebar item).

## Rules worth knowing before changing them

- **Every delegation is a task; a plain member request is not.** The task goes
  on the board first, then the member is asked. A new member is added, its
  task made, then its request written. The request names the task (and the
  member gets the "This request is task …" app note) only when the board has
  it. Do not strip or add the id on a request after it is written: another
  in-memory copy of the chat can write the old one back.
- **Every task has a type of its board** (the User, 2026-12-02). The server
  refuses a new task without one (`taskTypeRefusal`) and a change that clears
  it; a board with no types left takes tasks without one. A delegation checks
  the type against the board before it adds or asks anyone; New task starts
  with the board's first type. The priority is Major unless named
  (`defaultTaskPriority`). Tasks made before this keep no type: nothing is
  filled in for them, their type picker shows empty.
- **A type tasks have is removed only with a type to move them to**, as
  Jira does (the User, 2026-12-02). A board change that removes such a type
  names the replacement in `typeReplacements` (removed type → kept type, ids
  or names); the server moves its tasks in the same write, with a history
  line "Type: Feature (type Bug removed)" on each (`typeMoves`). Without one
  it refuses, saying how many tasks have the type, for an agent and the User
  alike; with no type left to move them to it refuses too. A board read with
  `typeUse: true` (Board settings, `app_tasks_board`) gives `typeUse`, tasks
  per type id; a delegation's type check does not count. In Board settings
  Remove on a used type asks in its row which saved type its tasks move to;
  a type without tasks just goes. Save reads the counts again: a type that
  got tasks since comes back to the list, to be removed with a replacement.
  A server not updated yet (no `typeUse`) would clear the type, so the dialog
  removes no saved type until it updates. A removed priority is still
  cleared on its tasks.
- **A task nobody can work on leaves the work column** (the User,
  2026-12-02). When its assignee is removed from its chat, or the chat is
  archived, a task in the board's work column (the first open one, In
  progress) goes back to the backlog, unassigned, with a history line by
  AccordAgents; tasks in other columns stay with their grey note; an
  unarchive moves nothing back. The server does it as it takes the chat's
  change (`HubTasks.followChats`), for members here and on machines alike,
  and only for what that change did: a member in its copy of the chat before
  and not after it. A member the main session has just added can have its
  task there before the chat's copy lists it; that is not a removal.
- **Finished work nobody moved**: when a delegated request is answered and
  its task still stands in the work column, the main session's resume line
  names the task and asks it to move it (`ChatTasks.stillInWork`, read from
  the server, at most 3 s, with the chat's run lock let go; nothing when it
  does not answer). The app does not move it itself.
- **Status words on a card**: in the work column nobody at it is "Not
  running · 2h" (amber); On hold (column id `on-hold`) is "Paused 6d"; the
  columns where a task waits say "Since …".
- **The board looks as mockup v5** (`design/tasks-board/v5`, 03 to 07): seven
  214 px columns on one screen (narrowed to 150 px before it scrolls; a task
  open in the drawer keeps their width), chips of 18 px (the type outlined,
  the priority, the fields marked "on cards"), a closed column as one line a
  task. Styles under `styles/views/tasks` sit in the components layer: a kit
  control (an input, a select) is restyled with utility classes, not there,
  and an unlayered rule of the chat (the side panel header's `h2`) wins over
  them, so the task panel's crumb is a `span`. A field named "Story points"
  (or "Points") shows its number with its unit on cards, "1 pt", "8 pts"
  (`taskFieldChipText`). A link says where it points after its label
  (`taskLinkPlace`): a GitHub repository and branch, the repository of a
  pull request or issue, "Jira", "Linear", a Sentry issue's id, else its host
  and path. A task not started yet shows its assignee under Start. The side
  panel takes a running task's step from the server when its window has not
  seen the step yet (opened while it ran), as the board does.
- **Which task a member's work belongs to** (`ChatTaskWork`): a turn belongs to
  the tasks of the requests it answers (its trigger, requests combined into it,
  the batch a resumed turn carries, a member's own question followed to the
  task it served); a card belongs to the tasks of the turn it holds. Plan,
  step line, "Running" and cards show only on those tasks. Work no
  task-bearing request asked for shows on all of the member's tasks.
- **Plans** are the CLI's own: Claude Code `TaskCreate`/`TaskUpdate` (and its
  list on disk after a restart), Codex `turn/plan/updated`, Grok's ACP `plan`.
  Antigravity sends none; its task shows only its live step.
- **TaskSync** reads only chats with a task here or one just given; a task
  given to another member clears the last assignee's state and plan on the
  server until its chat says the new one's.
- The phone does not read tasks yet; the server refuses it.
