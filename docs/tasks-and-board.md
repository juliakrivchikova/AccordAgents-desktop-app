# Tasks and the board

Tasks and per-project boards live only on the User's server. The desktop,
machines and members reach them through it; nothing keeps a copy.

## Where things are

- `src/shared/tasks.ts` — the wire format: tasks, boards (columns with a kind:
  backlog, working, paused, blocked, done, other), requests, limits.
- `src/hub/hubTasks.ts`, `src/hub/taskRows.ts` — the server's store at
  `/v3/tasks`: owner vs member rights (a member changes its own chat's
  project), versions (`baseVersion`), retries (`requestId`), the `changes`
  feed and `head` (change sequence + waiting count), `open-assigned`.
- `src/main/services/taskTools.ts` — members' `app_tasks_*` tools.
- `src/main/services/chat/tasks/chatTasks.ts` — the task a delegation makes or
  gives again, the main session's wake when someone else moves one of its
  tasks to a blocked or done column (once per move, folded into a resume that
  is due anyway), and the note an assignee gets about tasks its turns left In
  progress (`leftInWork`).
- `src/hub/taskTurnEnds.ts` — which ends of a task's request the server moves
  the task for (`HubTasks.turnsEnded`).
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
- **Column kinds are the contract** (@main for the User, 2026-12-02): the
  User names and orders a board's columns; each has a kind that tells agents
  and the app what it means, so they move by meaning on any board: Backlog
  (tasks wait), Working (its assignee works on it right now; the default In
  progress), Paused (put aside; On hold), Blocked, Done, and Other for any
  column the project gives its own meaning (In review, Waiting to deploy, a
  custom "Auto review"). A board has one Backlog and one Working column, at
  most one Paused, and at least one Done; Blocked and Done may repeat
  (`lostColumnKind`: Board settings will not remove or re-kind the last
  one of these, and `app_tasks_board` refuses it in the same words, since
  removing the only Done column would put its tasks back among the open
  ones; @main, 2026-12-02; a board stored without one is taken as it is).
  A board stored before kinds were the contract ("open" for every column
  where work went on) reads In progress (by id, else by name; else its
  first open column, the work column then) as Working, On hold (by id, else
  by name) as Paused, every other one as Other (`migratedColumnKinds`, on
  every read; a change sent with "open" is taken the same way). The tools
  and the assignee's task note give each column's kind. The project's own
  rules about its columns (its skills, CLAUDE.md or AGENTS.md, docs) come
  first in the task note and the tool descriptions: a task an agent parks
  in an Other column while a background task waits for a review is left
  there, shows its background work, and gets no reminder.
- **A task nobody can work on leaves the work column** (the User,
  2026-12-02). When its assignee is removed from its chat, or the chat is
  archived, a task in the board's Working column (In
  progress) goes back to the backlog, unassigned, with a history line by
  AccordAgents; tasks in other columns stay with their grey note; an
  unarchive moves nothing back. The server does it as it takes the chat's
  change (`HubTasks.followChats`), for members here and on machines alike,
  and only for what that change did: a member in its copy of the chat before
  and not after it. A member the main session has just added can have its
  task there before the chat's copy lists it; that is not a removal.
- **The column is the truth; the assignee moves its own task** (the User,
  2026-12-02: "the member is responsible for statuses: it takes the task and
  moves it to In progress itself"; "stopped, error, limit are not the In
  Progress column"; "if the agent does not work because it waits for
  someone, it is blocked"; busy with another of its tasks, "Paused fits
  better"). In progress means its assignee works on it right now. A task a
  delegation gives waits in the backlog; one given again (rework) stays where
  it stands. The assignee moves it: In progress as it starts (rework too), In
  review when it hands the work back, Blocked while it waits for another
  member or the main session, On hold when it switches to another of its
  tasks, Done when nothing is left. Its task note (`delegatedTaskNote`), the
  members' instructions and `app_tasks_update` say so, for every CLI, here
  and on machines alike.
- **The app moves a task only when its assignee cannot**: a turn of the
  assignee in the task's chat that ends stopped or failed (`taskTurnEnds`):
  a request's item that goes from running to interrupted or failed (the
  task it was given with; a request given without one, once its turn ran,
  every task of its member there), or the member's own reply that ends in
  an error and answers no request (the User's message to it, its
  follow-up; quits and restarts say "Interrupted"). A member with another
  turn still running in the chat works on: nothing moves. It moves the
  task, if it still stands in the Working column with that assignee, to the
  Paused column after a Stop ("Stopped by you", the User's or the main
  session's, for members here and on machines alike, as their replies say
  "stopped by user"), else to the first blocked column ("Usage limit until …" in the
  CLI's words, "Timed out" for the turn's time limit, "Interrupted" for a
  quit, a crash or a restart, "Did not start", "CLI error"). A board with
  no column of that kind keeps the task where it is, the reason on its card
  and in its history. Tasks in any other column are never moved. The server does it as it takes the
  message's change (`HubTasks.turnsEnded`), so members on the computer and on
  machines are moved alike, with a history line by AccordAgents and the
  reason on the card (`columnNote`, cleared by the next move; members read it
  as `movedBecause`). A request withdrawn, cut for a message delivered now
  (its member goes on) or ended by the archive moves nothing here. A removed
  assignee or an archived chat sends a work-column task to the backlog
  (above).
- **Finished work nobody moved**: when a delegated request is answered and
  its task still stands in the work column, the main session's resume line
  names the task and asks it to move it (`ChatTasks.stillInWork`, read from
  the server, at most 3 s, with the chat's run lock let go; nothing when it
  does not answer), and the assignee's next turn carries an app note naming
  its tasks still In progress, other than the ones that turn takes up
  (`ChatTasks.leftInWork`, at most 1.5 s, read only for a member that has had
  a task in the chat). Neither names a task its member's background work
  still runs on (`ChatTasks.backgroundWorkOn`; background work alone keeps a
  task In progress): the resume line says that work goes on, so the main
  session leaves it. The app does not move it itself.
- **Status words on a card**: Running · step (with "· 2 background tasks"
  when its CLI has background work beside the turn, Claude Code's words);
  "Background · 2 tasks" in a neutral colour when only its CLI's background
  tasks run, no turn (the User, 2026-12-02: background work alone is not
  Running; in any column its work belongs to); "Waits for your answer" (yellow); "Waits for
  @handle" when its turn on the task ended waiting on members it asked
  (`ChatTaskWork.waitsFor`, from `sessionsTaskWaitsOn`); the app's reason
  when the app moved it; the Paused column "Paused 6d"; the
  others "Since …". A task left In progress with nobody at it says
  "Since …", and the reminders above go out.
- **Background stopped** (the User, 2026-12-02: lost background work is
  shown, nothing is woken): a task whose live state had background work
  (`backgroundLabels`, as the CLI described them) while its member now has
  none and no turn on it, and whose CLI did not say the work ended, reads
  amber "Background stopped · 5m", sorted with the waits; the open task
  lists what stopped. Its CLI's process going away with tasks live (a kill,
  a crash, a quit; Claude Code's warm process `close`/`error`) marks the
  empty list `lost`, as a machine's full list does for work it no longer
  has; a normal end clears the state first. After a start the server's
  stored state is the only record (nothing new is stored, the work itself
  lives in memory only): TaskSync reads such a chat once and judges it for
  members of this computer at once, for a machine's members once that
  machine sent its list. It stays until the member works on the task again
  or the task moves (the server clears it with the move). Background work
  belongs to the task whose turn started it (`messageId` of its reply), or
  to every open task of its member when no task's turn did.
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
