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
- `src/hub/hubTaskComments.ts` — comments under a task and the members
  that follow it (subscribers), and the notices the server writes into
  members' chats for them (`HubOps.writeServerNotice`).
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
  control (an input, a select) is restyled with utility classes, not there.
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
- **Comments and subscribers** (the User, 2026-12-02: agents in different
  chats coordinate through a task, as through comments under a Jira
  ticket). A comment (the User's from the task view, a member's with
  `app_tasks_comment`) is told to the task's assignee and its subscribers,
  never to its author; a move to a blocked or done column is told to the
  subscribers, never to whoever moved it. A member that comments follows the
  task from then on; a member follows or stops with `app_tasks_subscribe`;
  the User adds and removes any member of the project's chats in the task.
  The task chat's main session is not told of comments (only of Blocked and
  Done, as before, by its own computer: a move notice never goes to it, even
  when it follows the task). A removed column's tasks go to a column of its
  kind (a done one to another done one), with a line in their history; that
  is nobody's news, neither its followers' nor its chat's main session's (no
  new `columnSeq`): a done task stays done, only the board changed (the
  User, 2026-12-02). When no column of its kind is left they go to the first
  open one, which no move tells either. A member taken out of a chat follows none of
  its tasks from then on; an archived chat's members keep following (it may
  be restored), and a comment says it did not reach them.
- **The server tells, not the commenter's device.** For each member it
  writes a system message with `metadata.taskNotice` into that member's
  chat and asks that member's turn there (`HubOps.writeServerNotice`); the
  member's own device (its computer or cloud machine) claims it as any turn,
  so a local and a cloud member are told alike, with the computer off too;
  a stopped cloud machine is woken for it, as for the User's message
  (`turnHomes`). Each member's notice of one comment or move has one id, so
  a telling a server stop cut short is finished when the comment or the
  change is sent again with its `requestId` (a comment's record has no
  deliveries yet; a move's is in `hub_task_move_tells`), nobody told twice.
  A telling that fails after the comment is kept answers `server_unavailable`
  so the author sends it again with the same `requestId`, never a second
  comment. Telling takes a write per member (0.1 to 0.4 s each on a small
  chat), inside the tasks' queue: at the cap of followers the answer can
  come after the client's 30 s, and the same `requestId` then gets it.
  Only the server writes a `taskNotice` (`storedMessage` strips one a device
  sent), and a device trusts one only with the server's writer
  (`taskNoticeOfMessage`). A chat archived or gone, a member out of its chat,
  a machine off the roster or on an older program: not told, and the
  comment says so under it (a follower that left its chat is dropped).
- **How a busy member takes it** is how it takes the User's plain send (her
  rule, 2026-12-02; `takesTaskNoticeMidTurn`): it waits for the end of the
  running turn, and the User may press Send now on it, which takes it as it
  takes any message: Codex's, Antigravity's and Grok's running turn is
  joined (`turn/steer`, a second `session/prompt`, `_x.ai/interject`);
  Antigravity's on a Gemini API key, which cannot take one, is cut. Claude Code is her
  conscious exception: its queue hands the comment
  to the running step at the next tool result (no send-now); with nothing
  running it waits for the member's own compaction that has not begun, as a
  message delivered now does, but it is not one: nothing is cut for it.
  Joined, the turn goes on in the notice's reply (`continuesRunIds`), so a
  request that turn was answering gets the reply it ends with. A card the
  member waits on is never answered for it.
- **Where the User sees it**: the notice is a card (a comment) or a line (a
  move) that the timeline shows although it is a system message
  (`isChatMessageHiddenFromTimeline`); with a main session it is in the woken
  member's session, not on the main timeline (`sessionsViewLane`).
- **Prompt**: a member's comment is a `<<<TASK COMMENT nonce from @handle>>>`
  block (data, never the User's words); the User's comment is her own words
  after the app's note; a move is an `<<<EVENT>>>`. The note asks the member
  to answer under the task only when it needs an answer, never just to
  acknowledge: in live runs every member acknowledged every comment, and
  each acknowledgement woke the others.
- **Loops**: the chain of a member's comment is one more than the comment
  that last woke it about this task since its own last one (read from the
  server's records, never from the member); from `TASK_COMMENT_CHAIN_WAKES`
  on, a comment is kept and shown but wakes nobody. A task wakes members at
  most `TASK_WAKES_PER_HOUR` times an hour. Limits: a comment up to
  `TASK_COMMENT_MAX_CHARS`, `TASK_COMMENTS_MAX` per task,
  `TASK_SUBSCRIBERS_MAX` subscribers.
- The phone does not read tasks yet; the server refuses it. It shows a
  notice in its chat as text worded as the card is (`taskNoticeUserText`),
  in the woken member's session as on the desktop (the event names that
  member: `taskNotice.participantId`), waiting there with Send now while
  the member's turn runs.
