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
- `src/hub/hubTaskComments.ts` — comments under a task and the members
  that follow it (subscribers), and the notices the server writes into
  members' chats for them (`HubOps.writeServerNotice`).
- `src/main/services/taskTools.ts` — members' `app_tasks_*` tools. Their
  answers are short (the User, 2026-12-26: an edit gave the whole task back
  each time): a create or a change answers with the task's version and column
  (a member's own part's too, the checklist when it added items); one refused
  because somebody else changed the task gives the task as it stands. A list
  has no links; a read gives the history only with `history: true`. A task, a
  comment or a follower of another chat carries that chat's `chatId`, what
  `app_chat_message_member` writes to it by.
- `src/hub/taskPlans.ts` — a member's own plan of steps (`app_tasks_plan`)
  and how it shares a task or a part with its CLI's list (Plans, below).
- `src/main/services/chat/tasks/chatTasks.ts` — the task a delegation makes or
  gives again, the main session's wake when someone else moves one of its
  tasks to a blocked or done column (once per move; see "The main session's
  wake" below), and the note an assignee gets about tasks its turns left In
  progress (`leftInWork`).
- `src/hub/taskTurnEnds.ts` — which ends of a task's request the server moves
  the task for (`HubTasks.turnsEnded`).
- `src/main/services/desktopTasks.ts` — the User's own requests from her
  windows and the poll of the server's `head`/`changes`.
- `src/main/services/taskSync.ts` — the computer writes each open task's plan
  and live state from its chats (last write wins, never a new version).
- `src/shared/taskLive.ts` — which task a member's work belongs to, and a
  task's live state.
- Renderer: `src/renderer/components/tasks/`: the chat's side panel
  (`chat-tasks-section.tsx`, a task opened in it `chat-task-panel.tsx`), the
  sidebar item, and the sections of a task that both windows show ("A task has
  two views" below).
- The board's window: the app's page at `#tasks`, opened by
  `src/main/desktopApp/boardWindow.ts`. Its code is in `tasks/board/`:
  `tasks-board-app.tsx` (the window), `use-board-data.ts` (what it shows and
  what changes it), `board-toolbar.tsx` (the header, with the menus of
  `board-filters.tsx` and `board-view-menu.tsx`), `board-lanes.ts` (each
  column's cards, their order, where a task may be moved), `board-columns.tsx`
  and `board-card.tsx` (how they are drawn), `board-column-strip.tsx` (the row
  of columns under the board), `board-panel.tsx` (a task opened) and
  `board-settings.tsx`.
- The board's projects: the project is chosen as a filter too, several at
  once, none meaning every project (the User, 2026-12-19); the choice is kept
  in `accordagents.tasks.boardProjects.v2`. Several projects show as one board
  (`board/board-projects.ts`): their columns, types, priorities and list
  fields are joined by name (A's columns B and C with D's C and E are B, C, E,
  and C holds the tasks of both), each entry with its name for id (filters
  kept for several projects mean the same whatever projects come and go); one
  project's board is its own as before, ids included. The board reads each
  project's list (`useBoardLists`), asks each for the filters in its own ids,
  and leaves out the tasks of a project that has none of a filter's values. A
  read that fails keeps a project's last list for the same ask; a project with
  none is left out with a notice. A card names its project while several are
  shown; a task opened, New task and Board settings work on one project's own
  board (the last two ask which).
- The board's filters (`board/board-filters-state.ts`,
  `board/board-filters.tsx`) take several values of each field, none meaning
  all: chat, type, priority, assignee (a split task's members count), column
  (only the columns chosen are shown) and each list field. All are chosen in
  the header's Filter menu; a row under the header holds only the filters in
  force, a chip each with ×, and Reset takes all off (none in force, no row;
  the User, 2026-12-24). They are kept per choice of projects (one project's
  under its own name, as before) in this computer's `localStorage`
  (`accordagents.tasks.boardFilters.v1`), and values gone from the board no
  longer filter. The chat is not kept: it follows where the board was opened
  (a chat's Open board shows that chat, the sidebar every chat; the User,
  2026-12-03). The server applies them (`TaskListQuery` `chats`, `columns`,
  `types`, `priorities` by id, `assignees` with `TASK_NOT_ASSIGNED`,
  `fieldValues`; `src/hub/taskListFilters.ts`), so a closed column gives and
  counts (`doneTotals`) only what they let through; one chat also goes as
  `chat`, and the board filters what it gets again, for a server from before
  them. With `filterChoices` (the board's list only) the server also gives
  whom the assignee filter offers and which chats the chat filter offers,
  whatever the other filters let through.

## Rules worth knowing before changing them

- **Only work with a result to follow is a task; the main session decides**
  (the User, 2026-12-03: "it is a mistake that a member can no longer be
  started without a task"; "the main session must understand it itself").
  `app_chat_delegate_task` with `onBoard: false` starts or asks a member with
  no task (a question, a lookup, a one-off check); her own word ("without a
  task", "make a task") wins. A board task needs a `description`: the main
  session's 2–3 lines (what and why, up to
  `DELEGATION_DESCRIPTION_MAX_CHARS`), which becomes the task's description;
  the full brief stays in the member's chat only. A missing one is refused
  before the type check (`ChatTasks.typeRefusal`), wherever a task will be
  made: not with no server linked, nor for rework. With a task, it goes on the
  board first, then the member is asked. A new member is added, its task
  made, then its request written. The request names the task (and the member
  gets the "This request is task …" app note) only when the board has it. Do
  not strip or add the id on a request after it is written: another
  in-memory copy of the chat can write the old one back. A plain member
  request is never a task.
- **A task several members work on** (the User, 2026-12-03, mockups v6 and
  v7 13–14). One member doing a task end to end is the ordinary task, one
  assignee. Given to a second member (the same `taskId` to
  `app_chat_delegate_task`, `addMember` on the server, by the chat's main
  session or the owner only), the task splits: the main session becomes its
  assignee and leads it (given by the owner too; refused in a chat without a
  main session), the old assignee and the new member are its members
  (`members_json`, at most `TASK_MEMBERS_MAX`), each with its own part's
  column (the old one's part where the task stood, with its plan and its
  own cards or reason when blocked, the new one's in the backlog). A member's `column` in `app_tasks_update` moves only its part; a
  part going to the working column puts the task there too. The member gets
  the "This request is your part of task …" note (`delegatedTaskPartNote`,
  the request item's `taskPart`). A member's turn ending stopped or failed
  moves its part, not the task (`partTurnEnded`), its row saying why ("CLI
  error"); the main session's own
  turn ending does not pause a task whose members still work, nor does
  `stillInWork` or `leftInWork` name it. A task moved to another chat drops
  its members, and so does one put back in the backlog when its chat is
  archived or its assignee removed (`chatChanged`). Its assignee stays its
  chat's main session: the server refuses giving it to anyone else or
  unassigning it, and takes only the main session back as its assignee (a
  task stored otherwise before; the User, 2026-12-03); neither view of a task
  shows an assignee picker for it. A member removed from the chat no longer
  works on a part (`removedMembersSql`, a history line: a part left in the
  work column would hold the task there). The list's `assignee` filter matches
  members too. The task's live state is its members' (`teamTaskLive`: a
  card waits when any does, runs when any runs); each member's plan and live
  state are kept per member (TaskSync, `entry.members`); a plan the task had before it was split is
  cleared, and with no member left in the chat the task is idle. A server
  from before split tasks ignores `addMember`: the delegation then gives the
  task again to the member as its assignee, as before.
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
  progress), Paused (put aside), Blocked, Done, and Other for any
  column the project gives its own meaning (In review, Waiting for delivery, a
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
  every read; a change sent with "open" is taken the same way). The default
  columns On hold and Waiting to deploy were renamed Paused and Waiting for
  delivery (the User, 2026-12-03; ids kept): a stored board that still has
  the old default name under the default id reads the new one
  (`migratedColumns`), a column its owner renamed keeps her name, and so
  does one whose new name another column of the board already has. Members
  and programs naming a column by its old default name still reach it
  (`boardColumn`). The tools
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
  review when it hands the work back, Paused when it switches to another of
  its tasks, Done when nothing is left. Blocked is only for an answer or a
  step of the User's or the main session's, and it is reached with a card
  (`app_tasks_block`, below), never as a plain move; work that waits for
  another member or a check goes on in its column, and the card on the board
  says whom it waits for (the User, 2026-12-26). Its task note (`delegatedTaskNote`), the
  members' instructions and `app_tasks_update` say so, for every CLI, here
  and on machines alike. A member of a split task does the same with its
  part (above).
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
  quit, a crash or a restart, "Did not start", "CLI error"), with a card of
  its own that says why and has one button, Continue ("A blocked task has a
  card", below). A board with no column of that kind keeps the task where it
  is, the reason on its card and in its history. A task still in the Backlog,
  whose member's turn on its request failed before it took it up, is blocked
  the same way. Tasks in any other column are never moved, nor is a
  split task by the turns of its assignee, which leads it (its members hold
  it; their parts move by their own turns). The server does it as it takes the
  message's change (`HubTasks.turnsEnded`), so members on the computer and on
  machines are moved alike, with a history line by AccordAgents and the
  reason on the card (`columnNote`, cleared by the next move or once a turn
  of its assignee on it is seen to begin after it; members read it as
  `movedBecause`); a move to a blocked column is told to its followers. A request withdrawn, cut for a message delivered now
  (its member goes on) or ended by the archive moves nothing here. A removed
  assignee or an archived chat sends a work-column task to the backlog
  (above).
- **One task at work per member** (the User, 2026-12-03: "at a given moment
  you work on something concrete, and the rest is paused; anything beside
  it goes on as background tasks or subagents"; `src/hub/taskFocus.ts`). A
  member holds a task in the Working column as its assignee, or as a member
  through its part of a split one (the main session leading a split task
  does not hold it). When it takes up work there (its own move, the User's,
  a delegation's), the server moves its other task in that project's
  Working column, or its part of one, to Paused, with a history line
  "Switched to “…”: moved to Paused" by AccordAgents and no note on the card
  (the line after a column shows only automatic session state). A board
  without a Paused column keeps it where it is. A task (or part) the app
  holds in Blocked for its member's answer counts as at work and is paused
  the same way. The pause is written in the change's own transaction, and
  the followers of Paused of each task it moved are told by AccordAgents
  (not the member whose change it was); a telling a server stop cut short is
  finished when the same change is sent again (`hub_task_move_tells` under
  the change's request).
- **A member standing on a card of its turn is blocked** (the User,
  2026-12-03: "the member is blocked until it is answered", by the main
  session or by her; kept for permissions on 2026-12-26;
  `src/hub/taskWaits.ts`). As a sync says its turn on the task waits on a
  permission, a plan or its CLI's own question, the server moves the task, or
  the member's part, from the Working column to the first blocked column, with
  the note "Waits for answer" (a part keeps a `waits` flag in
  `members_json`). That card is drawn in the open task too, answered there as
  anywhere. Once a sync says the wait is over (the member works again,
  or its turn ended without a running state ever synced), it goes back to
  the Working column ("Answered: …", "No longer waits: …"). A task its member
  moved itself, or moved on from Blocked meanwhile, is left where it is. A
  turn stopped or failed while it waits moves it on from Blocked as it would
  from the Working column. Neither move wakes anyone: the member's card
  wakes the chat's main session itself (`ChatTasks.tasksChanged` skips it),
  and followers are not called for a wait that ends soon. A task held so
  that is given to another member or to nobody, moved by the User to
  another chat, or split by the main session, is back in the Working column
  (the old assignee's part with it, held again by its own wait).
  Such a task counts as at work (`taskAtWork`, `partAtWork`): Running and
  plans still show on it.
- **A blocked task has a card** (the User, 2026-12-26: "a task is blocked and
  there is no card at all" must not happen, and blocking is "an explicit tool
  whose required parameter is the question"; `src/shared/taskCards.ts`,
  `src/hub/taskCards.ts`). A member blocks its task, or its own part of a
  split one, with `app_tasks_block`, naming at least one card: a `question`
  (options, or her own words), a `proposal` (a few sentences, one question,
  the recommended button first, one button always a no) or a `step` only the
  User can do ("Done", "Not now"). Everything it needs is asked at once, each
  thing its own card, and called again it adds cards or takes back ones no
  longer needed (`withdraw`; the row says "No longer needed"). The main
  session blocks its own tasks with it, and a member's: the answers then go
  to that member. A move to a blocked column with `app_tasks_update`, or a
  task made in one, is refused with the name of the tool; a program from
  before the tool (a machine not updated yet) still gives a reason, kept as
  the task's `columnNote`. The User moves a card there herself without a card
  or a reason.
  - **The server owns these cards**: each is a question card of the chat
    (`ChatAppToolApproval` with `request.blocksTask`) and a short line on the
    task (`cards_json`), written in one transaction (`changeTaskCards`), so
    neither stands without the other, whoever is offline. What a stop between
    two writes left undone is done at the server's next start (`reconcile`).
  - **Where a card is seen**: in the task opened on the board, in the task in
    the chat's side panel, above the main composer, and in the session of the
    member that raised it (the main session's cards stand on the main
    timeline only); on the phone, above the chat's composer. It is one card:
    the first answer, from the User or the main session, closes it
    everywhere and leaves a row with the question, the answer and who gave it
    (a paper's question leaves none, see below). "Open in chat" on the board
    goes where it was asked. The board's card shows the question itself under
    "Waits for answer", how long it waits and how many more there are; of a
    paper's questions, "Meeting plan: 3 decisions needed", which counts as one.
  - **Folding** (`chat-awaiting-fold.tsx`, `chat-card-folds.ts`): the first
    card is open, the others are rows. A message of the User's in that chat
    which answers nothing folds the cards that block a task; it closes the
    others (a member's own questions, proposals without a task) as before.
    The fold is worked out from the card's `afterMessageId` and the chat's
    messages, so every device shows it; one she folds or opens by hand is
    kept on that device. A folded card never opens by itself. The phone shows
    every waiting card as a row, which opens as a sheet.
  - **The main session hears of members' cards** at once, one line for those
    raised together, and may answer any of them
    (`app_chat_answer_approval`), one it raised for a member too; which ones
    it answers is agreed in the chat, not in the code. The cards of its own
    task are the User's: answered in words in the chat, it takes them back.
  - **Each answer goes to the member at once** and starts it, or reaches the
    turn it is in: a system message with the question, the answer, and which
    of its questions still wait. It does the part the answer unblocks. While
    a question of its waits, the task stays in Blocked and shows that the
    member works; the member cannot move it out of there. With the last one
    answered the task goes to the Working column once the member's turn on it
    is seen (`started`), at once when one runs already; until then the task
    says the answer is given and the member has not started.
  - **After a failed turn** the server blocks the task with its own card
    (`failed`): why it stopped, and Continue, which starts the member again
    with the answers the failed turn had not finished with. It closes by
    itself if the member goes on earlier. A Stop raises no card: the task is
    Paused, and its open questions stay.
  - **What closes a card without an answer**: its member takes it back, the
    User moves the task out of Blocked, the task goes to another member, its
    member leaves the chat, or the chat is archived (the task goes to the
    Backlog).
  - **Papers attached to a task** (the User, 2026-12-30): a paper of the
    project stands on the task (`papers_json`,
    `src/hub/taskPapers.ts`, `src/shared/taskPapers.ts`), and each open
    question of it holds the task as one of these cards. Nobody raises them
    with a tool: `TaskPapers.sync` compares the papers with the cards after
    every change of either and raises, keeps or closes, while the task has an
    assignee and is not done. Such a card has `paper` (which question, of
    which version); only the User answers it, and the paper keeps the answer.
    A request to change locked text is such a question too, and allowing it
    asks for Touch ID or Face ID. Moved out of Blocked by the User, the task
    is not asked the same question again (`passed`). A task takes up to 50 of
    them (`TASK_OPEN_PAPER_CARDS_MAX`) beside its 12 other cards.
    Members attach papers as she does: `papers` in `app_tasks_create` and
    `app_chat_delegate_task`, `addPapers` and `removePapers` in
    `app_tasks_update`; `app_tasks_read` lists them, and a card of theirs
    names its paper. A paper a delegation's task cannot take leaves the task
    given without it, and the answer says so, as with a checklist.
    **When they do** (the User, 2026-12-30: «если надо что-то согласовать с
    пользователем, зафиксировать решения, например план реализации задачи,
    hld, AC»): the instructions every member gets say that what has to be
    agreed with the User goes into a paper on its task, unless she explicitly
    asked for something else (`MEMBER_PAPER_INSTRUCTIONS`), and send the
    member for everything after that (Draft, questions, signatures, comments)
    to the app's `papers` skill (`src/main/appSkills/papers/SKILL.md`). Small
    models wrote
    the paper and forgot the task, so the answer of `app_paper_create`
    starts with that next step (`PAPER_NEXT_STEP`) when the paper asks
    something; a question written without its block comes back with how it is
    written (`looseOptionsProblem`, `src/main/appToolWiring.ts`).
  - **The papers of a task are one list** (the User, 2027-01-02;
    `TaskPapers`): the board's tab Papers, and in the chat's side panel,
    which has no tabs, a section under the assignee and the members. A row
    has the name, "2 decisions needed" in amber and one chip: "Signed",
    "Not signed" or "Signature not needed", no version and no Draft.
    "Signed" means that everyone whose signature the version in force needs
    has given it, also while a Draft stands over it (`signatureOf`). What is
    not signed comes first, then what is signed, then what needs no
    signature. Of a paper from a server of before statuses, or one that could
    not be read, the chip is left out. In a list narrower than 400px the
    state stands under the name. A task without papers has no list in the
    side panel: "Attach paper" is beside "Add link" there.
  - **A paper that holds a task is one row**
    (`docs/design/comments-and-decisions/README.md`): the paper's name and
    "3 decisions needed", on a task also "Signature needed" while hers is
    asked for (she signs in the paper, there is no card with Sign on the
    task), on the task (`taskWaits`, `TaskPaperRows`), above
    the composer (`awaitingPapers`) and on the phone (`askedOnce` in
    `src/mobile/view/cards.ts`), never a card for each, and no line for each
    once answered or closed (`usedApprovalInTimeline`): the paper, the task's
    history and her message with the answers keep them (an answer given on the
    card itself has no message). It opens the paper beside its chat, where all
    of them are answered and sent together. A paper on two tasks of a chat asks
    each question once there. Answers that come in one message are settled
    together (`TaskCards.answeredInPapers`): the member is started once. When
    that message was hers to another member, or went to another chat, one
    notice brings it all of them. One message that answers the papers of two
    tasks delegated to a member ends both with the reply to it
    (`replyToCardAnswer`), and a decision she changes later is an ordinary
    message to the member, no work on the task. The cards stay what devices and
    the server exchange, so an app older than the row shows them one by one and
    its answers count. A phone is told of a paper of another chat in a field of
    its own (`otherChatPaper`), which an older phone app does not read: it
    keeps the card. A phone that does not know that chat keeps it too.
  - **A paper linked in a task's text** (description, checklist, comment)
    opens as an attached one does (`openPaper`, `PaperLinks`), whatever
    chat of the project it is of. The link holds only its id:
    `ArtifactClient.chatOf` finds its chat in this computer's copy of the
    papers, else on the server, which gives it to the copy. One that is gone
    or whose chat this computer does not have, or a server that does not
    answer, is said in a notice, as with any link to such a chat (Open in
    chat, a member's session, a card from another chat: `openTaskChat`), and
    what is open stays. A link in a chat
    (its messages, a paper's text, an Accord's subject) goes the same way: a
    paper of that chat opens beside it, one of another chat in that chat
    (the User, 2027-01-01).
  - **A chat and a member named in a task's text** (`[title](#chat:<id>)`,
    `@handle`) are the chips of a message and open there (the User,
    2027-01-01; `TaskTextLinks`). Handles are those of the task's chat: a
    member is its session, the main session the chat itself, a member of a
    classic chat its chat. In a comment written in another chat a handle both
    chats have may be either's, so it stays as written. Names come from the chat list this computer already
    holds (`ConversationSummary.chatParticipants`), never from a request for a
    chip. What nobody can open stays as written.
  - **Tasks blocked before cards**: once a computer or machine runs a program
    with the tool, the main session of each of its chats (not archived) is
    given that chat's blocked tasks without a card, once, to raise a card or
    move the task (`askForCards`).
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
- **The main session's wake** (`ChatTasks.tasksChanged`, `taskResume`; the User
  through @main, 2026-12-13, after a move to Blocked sat unseen for eight
  minutes behind a request still running): when someone other than the main
  session moves one of its chat's tasks to a blocked or done column, the app
  writes one line for it (`taskWake`, once per move) and starts a turn of the
  main session with it; a main session in a turn of its own takes that turn
  after it (same-member turns queue). System lines are never part of the
  "unseen chat messages" a turn reads, so this turn is the only carrier. The
  main session's resume of the task's request (`delegationGroupResumeText`)
  names where the task went too, but it comes when the member's whole turn
  ends, which may be hours, so it carries the line only when it is about to go
  out: the item is `answered`/`resuming_requester` and no other task of its
  turn is still at work (the group resumes once, when all ended) → no wake of
  its own. While
  the member is still at work: a move to **Blocked** wakes at once (the member
  waits for someone); a **Done** move by the request's own member (it is just
  finishing) waits `TASK_MOVE_GRACE_MS` (150 s), one timer per move,
  cancelled when the resume carries the line (`resumeCarried`), and wakes the
  main session when it runs out with the member still at work; a move by
  anyone else, or when the request is no longer running with a resume ahead
  (failed, stopped, or the app's own move after a stopped turn), wakes at
  once. The app's Blocked while its member waits for an answer
  (`taskWaits`) wakes nobody here: the member's card does; nor does a task
  blocked with cards, of which the server tells the main session itself
  ("A blocked task has a card", above). A failure's card wakes it as the move
  does. The grace timer
  lives in memory: a restart interrupts the running request, whose resume
  then carries the line.
- **Status words on a card** (its last line, `BoardTaskStatus`): "Running",
  its step on a line of its own under it (and "2 background tasks" beside it
  when its CLI has background work beside the turn, Claude Code's words);
  "Background  2 tasks" in a neutral colour when only its CLI's background
  tasks run, no turn (the User, 2026-12-02: background work alone is not
  Running; in any column its work belongs to); "Waits for answer" (yellow),
  with how long, and under it the question that waits and how many more
  there are; "Running" beside it while its member does the part an answer
  unblocked;
  "Waits for @handle" when its turn on the task ended waiting on members it
  asked (`ChatTaskWork.waitsFor`, from `sessionsTaskWaitsOn`); "Chat archived"
  or "Assignee removed"; the app's reason when the app moved it, or its
  member's blocked reason. A card with none of these to say has no such line
  (the User, 2026-12-24: little noise); the task opened on the board still
  says it: the Paused column "Paused 6d", the others "Since …". So a task left
  In progress with nobody at it says "Since …" only once opened, and the
  reminders above go out.
  In the desktop side panel task list (`ChatTasksSection`), the metadata line
  renders optional type and red priority before the column (grey), then the
  assignee's session state in its colour, then plan progress and detail
  separated by spacing and commas (no middle dots): "Feature  In progress
  Running  2/6  step", "In progress  2 background tasks", "Bug  Critical
  Blocked  Waits for answer  2h" (the User, 2026-12-03: purple is only for the
  word Running, and the column is always second after the title; optional type
  and red priority labels precede it as rendered since commit 82255979). With no session state the detail is the app's reason, else
  "since …". A split task's row shows optional type/priority, its column and
  "N members"; its members' rows show their part's column, then their state.
  In the open task, a member's row (`TaskMemberRows`) says its state alone,
  "Waits for answer", "Running", and its part's column only while it has none
  (the User, 2027-01-02); its plan unfolds from its count. A board card has no middle dots either. Neither a card nor a
  side panel row counts comments: only the open task does, at its Comments
  heading or, on the board, its Comments tab (the User, 2026-12-03, as
  mockups v7 13 and 16).
- **Background stopped** (the User, 2026-12-02: lost background work is
  shown, nothing is woken): a task whose live state had background work
  (`backgroundLabels`, as the CLI described them) while its member now has
  none and no turn on it, and whose CLI did not say the work ended, reads
  amber "Background stopped" with how long ago, sorted with the waits (on the
  board, among the tasks of its priority); the open task lists what stopped.
  Its CLI's process going away with tasks live (a kill,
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
- **The board's window** (the User, 2026-12-24: a modern board in the manner
  of Linear, what matters in a task read at a glance, little noise). Its
  header starts at the left edge with the title, then the projects, Filter and
  View; at its end stand Search, how many of the tasks shown wait for her ("2
  waiting for you", a click opens the next one), Board settings and New task.
  On macOS it leaves room for the window's own buttons; in full screen, where
  macOS hides them, it starts at the window's left edge. A column's width
  follows the window, not the room left beside an open task, so opening one
  does not wrap the cards anew; the open task's card is kept in sight (the
  User, 2026-12-05). While the columns do not all fit, a row under the board
  names them all with their counts, marks those in sight, goes to the one
  clicked and takes a card dropped on it. Purple says only that an agent
  works, so the board's main buttons are black, or white in the dark theme.
- **A card says the same things in the same places** (`board/board-card.tsx`;
  the User, 2026-12-24). First its priority's mark, its project while several
  are shown (the name alone, no letter badge before it) and, at the end, its
  assignee by name, with its CLI's mark and, for a split task, how many
  members it has. Then the title. Then its type and the fields marked "on
  cards", against its plan's and its checklist's counts. Then how its agent
  is doing (Status words, above). Last, its chat's name (the User,
  2026-12-29). A closed card shows the day it was closed and no counts; one
  that waits for her has a yellow edge.
- **View is how she looks at the board, Board settings are the board itself.**
  View (`board/board-view.ts`; the User, 2026-12-24) holds on this computer
  only and applies at once: the order of the cards, their density (Standard or
  Compact), whether empty columns show (empty: no task there that the filters
  and the search let through), and what cards show: project,
  priority, type, chat, plan, checklist and each field marked "on cards", all
  on at first (chat since the User, 2026-12-29; a view kept before that under
  `accordagents.tasks.boardView.v1` is read without its `chat`). Reset is
  there while it differs from the usual view. Board settings change the board
  for everyone, agents included, as `app_tasks_board` does: Columns (each kind says in its list what it
  means), Types, and Fields with the built-in Priority. Their entries are
  renamed in place and moved by their handle (dragged, or with the arrow keys
  on it), and one Save sends all three, a field typed in the last row and not
  yet added too. A list's values are written with commas between them, one
  that has a comma of its own in quotes ("Austin, TX").
- **The order in a column is by priority** unless View says otherwise (the
  User, 2026-12-24; `boardLanes`): as the board lists its priorities, a task
  with none last. Of one priority, first what waits for her or whose
  background work stopped, then what runs, then what has only background
  tasks, then the latest to come to the column; so a new title or a comment
  moves no card. View also offers Agent activity (as the chat's side panel
  lists its tasks) and Last updated. A done column always has the newest
  first, whatever View says, and lists `TASK_DONE_SHOWN` of them until Show
  more. Cards are not put in order by hand.
- **A card is dragged to another column** (the User, 2026-12-24;
  `board/use-card-drag.ts`), or onto that column's name in the row under the
  board, without scrolling there; between columns and at the board's edge it
  goes to the nearest one. With View's Empty columns off, that row comes up
  while a card is held and names the columns left off too, so a card can go
  there while the columns shown stay in place; held at an end of the row, a
  card scrolls it. It is the same change as picking the column
  in the open task: her own move, with a history line, and Blocked asks her
  for no reason. Two things refuse it (`boardMove`), said while the card is
  held over the column and again when it is dropped: a done column while its
  checklist has open items ("Cannot move to Done: 2 checklist items are
  open"), and, with several
  projects shown, a column its project does not have. Otherwise the card
  stands in its new column at once; if the server refuses the move, it goes
  back and the server's reason is shown. Esc puts a held card back, a drop on
  its own column changes nothing, and a finger scrolls the board instead of
  dragging.
- **The board's keys** (the User, 2026-12-24; `board/use-board-shortcuts.ts`):
  N is New task, / Search, F Filter; the arrows go from card to card, along a
  column or to the next one that has cards; Enter opens the card in focus; Esc
  closes the open task and returns to its card, or, with none open, clears the
  search. A task with text in it that is not saved (a description, a comment,
  an answer) stays open: Esc, another card or the list of projects goes back
  to that text, opening its tab, and says so; only its Close button lets the
  text go.
  They work while the focus is on the board and not in a field, a menu or a
  dialog, which keep their own keys, and on a Russian keyboard layout too. N, /
  and F come before a closed picker in focus, which would take the letter for a
  value. The row of columns under the board, while it shows, has a list of them.
- **What the board remembers on this computer** (`localStorage`, never the
  server): the projects chosen, the filters of each choice of projects (both
  under "Where things are"), View (`accordagents.tasks.boardView.v2`) and the
  width of the open task's panel (`accordagents.tasks.boardPanelWidth.v1`; the
  User, 2026-12-24). It does not remember the chat filter, which follows where
  the board was opened (the User, 2026-12-03), nor the words searched.
- **A task has two views, made of the same sections** (the User, 2026-12-24).
  The chat's side panel shows it with `task-view.tsx`: a narrow column beside
  the chat, everything one under another. The board's window shows it with
  `board/board-panel.tsx`, beside the columns, its edge dragged to make it
  wider or narrower (a double click puts the first width back): on top its
  chat's name, which opens the chat in the main window, and the previous and
  next task of the board; then the title, changed with a click, the column,
  priority and type, and one box for who does it; the rest in tabs, so that
  comments and history do not bury the task: Overview (plan,
  description, checklist, links), Papers, Properties (its project, every field, who
  follows it), Comments and History. That box (`board/board-task-agent.tsx`)
  has the assignee, picked there among its chat's members, its state and why,
  and what it waits for her answer on. Of a split task it has who leads it,
  then a row for each member (`TaskMemberRows`), and under one that waits for
  her, on an amber ground, the papers and cards that hold that very member
  (`cardsUnder`; the User, 2027-01-02: what blocks a given member is one press
  away); what holds no member stands under the lead. A task without a chat, or whose chat is
  in the archive, has Start in it; while that chat is made, Start stays
  pressed for its task, whatever is opened meanwhile. Both views take their sections from the
  same files (`task-checklist.tsx`, `task-members.tsx`, `task-sections.tsx`,
  `task-fields.tsx`, `task-comments.tsx`, `task-wait-cards.tsx`), so a change
  to a section shows in both, and a new one has to be put into each.
- **How a value, a link and a step are said**: a field named "Story points"
  (or "Points") shows its number with its unit on cards, "1 pt", "8 pts"
  (`taskFieldChipText`). A link says where it points after its label
  (`taskLinkPlace`): a GitHub repository and branch, the repository of a pull
  request or issue, "Jira", "Linear", a Sentry issue's id, else its host and
  path. The side panel takes a running task's step from the server when its
  window has not seen the step yet (opened while it ran), as the board does.
- **Styles** under `styles/views/tasks` sit in the components layer: a kit
  control (an input, a select) is restyled with utility classes, not there,
  and an unlayered rule of the chat (the side panel header's `h2`) wins over
  them, so the task panel's crumb is a `span`.
- **What waits for her is one amber box** (mockup v5, 02; the User,
  2026-12-02): `TaskWaitCards`, the same in the side panel and in the board's
  panel (there inside the box of who does the task, which turns amber),
  answered through the chat's own calls. No card frame or title in it: a CLI's
  question says its words once (a chip over each only when it asks several),
  its options as a compact list (radios, checkboxes where it takes several),
  "Write your own answer" and a note once picked, then Submit (primary once
  something is picked), Cancel and an outlined Open in chat in one row. A
  member's choice is drawn the same way; a question its turn left says so in
  one grey line under the header; several cards stack with a hairline, under
  the rows of the papers that hold it (`TaskPaperRows`). A
  permission, a plan or a script shows the chat's own card without its frame.
  The board reads the question from the chat's latest messages; when it is
  further back, or the chat cannot be read, the box says so with Open in chat.
  In the side panel, under the box: Assignee, Members (each with what holds
  it, as on the board), Papers, Checklist, Plan,
  Description (stored as `notes`; the User, 2026-12-03), Links, Subscribed,
  Comments, History. The side panel leaves out fields with no value, as the
  mockup does; the board's Properties tab shows them, to fill.
- **Which task a member's work belongs to** (`ChatTaskWork`): a turn belongs to
  the tasks of the requests it answers (its trigger, requests combined into it,
  the batch a resumed turn carries, a member's own question followed to the
  task it served); a card belongs to the tasks of the turn it holds. Plan,
  step line, "Running" and cards show only on those tasks. Work no
  task-bearing request asked for shows on all of the member's tasks.
- **Plans** are the CLI's own where it keeps one: Claude Code
  `TaskCreate`/`TaskUpdate` or `TodoWrite` (and its list on disk after a
  restart), Codex `turn/plan/updated`, Grok's ACP `plan`, Antigravity's
  `update_steps` (agy 1.5.16 and later; probed on 1.5.25, 2026-12-06: the
  whole list each call, steps with `title` and `status` pending,
  in_progress or done; over ACP a `tool_call`, in print mode a transcript
  tool call with the steps as JSON text). The list counts once its call
  completed (the completing `tool_call_update`, or its executed step), so a
  call agy refused changes nothing; it is never a tool row, as agy shows it
  as its checklist; a step agy marks skipped or failed shows as not done, as
  agy's own "N/M steps" counts it.
  Claude Code offers its list only on older models (Opus 4.7 and before,
  Sonnet 4.6 and before, Haiku 4.5, the 3.x family): on Opus, Sonnet and
  Haiku 5.5, Fable 5.2 and any model id it does not know, none of these tools exists, in every entrypoint
  (the dedicated CLI, Claude desktop, `-p`), by the CLI's design since about
  2.1.233 (probed on 2.1.333 and 2.1.335, 2026-12-03). They come back with
  `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` (env, or `env` in Claude Code settings,
  `~/.claude/settings.json` included) or with one of them named in `--tools`
  or `--allowedTools`; the app sets none of these. The `system/init` event's
  `tools` list, or the `deferred_tools_delta` attachment of a transcript,
  shows whether a session has them (QA on claude-haiku-4-5 showed plans;
  a 5.x member showed none).
- **A member's own plan** (the User, 2026-12-03: progress on long runs for
  every member, whatever its CLI and model; `src/hub/taskPlans.ts`). A member
  whose CLI keeps no list writes its plan of steps with `app_tasks_plan`
  (text and status: pending, in progress, completed; the whole plan each
  time, `[]` clears it), into its task as its assignee, or into its own part
  of a split task (the lead of a split one has none of its own; other members
  and the User's devices are refused). It shows where a CLI's list does: the
  Plan block, "2/6" on the card and in the side panel's row, the member's row
  of a split task. The tool's description, the members' instructions, the
  task notes and the main session's role text ask for one on work of more
  than a few steps, and tell a member whose CLI keeps its own list to keep
  that one instead (no duplicate). It is not the task's checklist: the plan
  is the member's working steps and never holds the task back from Done.
  How the two sources share a task or a part: one plan shows, the one made
  last. A member's write takes the place of its CLI's list (its answer then
  asks it to keep the CLI's list if it has a plan tool), and a list its CLI
  makes after the write takes the place of the member's: a member that
  follows its instructions never makes both, and a CLI that lost its list
  (the User switched the member to a 5.x model) never leaves a stale one
  standing. "After" is by the clock of the device the member runs on, the
  one place that sees both: the tool sends its write's time (`at`, stamped
  where the tool runs, on the computer or the member's machine), and a CLI's
  list goes with its progress's `createdAt` (`planAt` in the sync entry,
  stamped on that same device). The server keeps a member's own plan over a
  list made before it, however late the list is synced (`madeAfter`; a list
  with no time, from a computer before this, counts as later); a cleared
  plan (`[]`) keeps its time, so an older list does not come back. TaskSync
  sends a CLI's list when it changed, or, while the server shows the
  member's own (`planAt` in the open tasks it reads), when the CLI made it
  after that time, even with the same steps; never an older one.
  Stored in `plan_json` as `{ by: "agent", participantId, steps, at }` (a
  CLI's list stays a bare array; `steps` is empty once the member cleared
  it) and in a part as `planBy: "agent"` and `planAt`; reads and lists give
  `planBy` (with a plan) and `planAt`. A sync's clearing (`plan: null`)
  takes a CLI's list or a plan an earlier assignee wrote, never the
  assignee's own. A plan is its assignee's, either kind: the server drops it
  when the task is given to another member or to nobody (`assigneesPlan`,
  and an archived chat or a removed assignee in `chatChanged`; given back
  later, it has none) or moved to another chat (`movedToChat`), whether or
  not the computer that synced a CLI's list is on; a split moves it to the
  old assignee's part, a part member given the task takes its part's plan
  along (`partsWithoutAssignee`: a split task left unassigned by an earlier
  version, or a main session that had a part), and a task split under its
  main session keeps no plan of its own, the lead's included. A task or a
  part in a done column takes no plan (the tool refuses it), so a closed
  card never shows progress again. Like a sync's plan, a write makes no new
  version and no history line; it moves the change feed so windows read it
  again. A server from before plans refuses the action; the tool then says
  the server keeps plans once it updates.
- **A checklist is what must be done before Done; it is not the plan** (the
  User, 2026-12-03, mockup v7, 10 and 11). Items (text and done) come from
  whoever names them: an agent passes them in `app_tasks_create`
  (`checklist`) as its skill or the User says, the main session in
  `app_chat_delegate_task` (`checklist`, the same list and limits: a new
  task's items; a rework or a part given with `taskId` adds those the task
  lacks, the server's add; a list that does not read is refused before a
  member is added or asked, none with `onBoard: false`; items a task cannot
  take, past its limit, leave it given without them and the answer says so),
  and agents and the User add (items she puts on a task before Start go in
  its main session's first message, `taskStartMessage`),
  reword, tick, untick and remove them (`checklist` of `app_tasks_update`,
  items named by id or text, applied to the list as it stands, so no
  `baseVersion`). The server owns the order (the User, 2026-12-13): `insert`
  puts a new item at a place, `move` moves one, `order` sets the whole order
  (a place is `at` from 1, `before` or `after` an item), applied in the order
  add, rename, check, uncheck, remove, insert, move, order, each to the list
  as the step before left it; each makes a history line saying what moved
  (`src/hub/taskChecklistOrder.ts`). The User drags an item by its handle in
  the task view (or moves it with the arrow keys on the handle); it goes
  through the same `move`, named by the item it lands next to. The tool
  descriptions tell agents to edit items in place by id, never to remove and
  re-add them. A server from before places ignores them: a member's tool
  answer says so (`checklistOrderNotKept`), and so does the task view.
  Nothing adds items by itself. One checklist per task, a
  split task included; any member of it ticks. The server refuses any move
  into a done column from a column that is not one while an item is open,
  whoever asks (`src/hub/taskChecklist.ts`, in `HubTasks.applied`), and
  names the open items; a part of a split task going to Done is not the
  task and is not held. The app's own moves never go to Done, and a removed
  column's tasks go to one of its kind or the Backlog. A column given the
  done kind in the board's settings is not a move: its tasks stay in it as
  they are. The column
  list shows Done held with "N checklist items are open", and a card dragged
  to a done column is refused in the same words; the plan never
  holds anything. Limits: `TASK_CHECKLIST_MAX` items of
  `TASK_CHECKLIST_ITEM_MAX_CHARS`; lists and the `changes` feed carry only
  the count (`checklistProgress`, counted in SQL), a read the items. A server
  from before checklists gives no `checklist`: the task view shows none and
  holds nothing, and a member's tool answer says the items were not kept.
  The phone has no task view, so no checklist there.
- **TaskSync** reads only chats with a task here or one just given; a task
  given to another member clears the last assignee's state and plan on the
  server until its chat says the new one's. A split task sends no plan of
  its own: each member's plan and live state go in `entry.members` (only
  members the server already has), and the task's live state is
  `teamTaskLive` of theirs.
- **Comments and subscribers** (the User, 2026-12-02: agents in different
  chats coordinate through a task, as through comments under a Jira
  ticket). A comment (the User's from the task view, a member's with
  `app_tasks_comment`) is told to the task's assignee and its members, never
  to its author. A follower is woken only by what it chose (the User,
  2026-12-03: "the agent subscribes to a specific change, not everything";
  `src/hub/taskFollows.ts`, `hub_task_subscriptions.events_json`): the
  columns it named (the task's move to any of them, never by whoever moved
  it) and the comments it asked for, none, the answers to its own (`replyTo`
  one of its comments) or all. `app_tasks_subscribe` with nothing named
  follows Done only; sent again, what it names replaces its choice and what
  it leaves out takes nothing away (`followedTogether`: its comment's
  answers, a legacy follower's Blocked stay); `on: false` stops,
  and every follower's notice says so. A member that comments is told of the
  answers to it from then on (a follower that asked for no comments gets
  them too, its columns kept); the assignee and members need no following.
  The User adds and removes any member of the project's chats in the task,
  where each follower shows what wakes it; one she adds follows Done and
  every comment. A follower stored before the choice keeps what following
  meant then: blocked and done columns, every comment. The task chat's main
  session is not told of comments (only of Blocked and Done, as before, by
  its own computer: a move notice to a blocked or done column never goes to
  it, even when it follows the task; one to a column it named does). A removed column's tasks go to a column of its
  kind (a done one to another done one), with a line in their history; that
  is nobody's news, neither its followers' nor its chat's main session's (no
  new `columnSeq`): a done task stays done, only the board changed (the
  User, 2026-12-02). When no column of its kind is left they go to the
  Backlog, which no move tells either. The app's own move of a task to a
  blocked column (its assignee's turn on it failed, below) is told to the
  followers of that column by AccordAgents; its move to Blocked while its
  member waits for an answer, and back, wakes nobody (taskWaits). A member taken out of a chat follows none of
  its tasks from then on; an archived chat's members keep following (it may
  be restored), and a comment says it did not reach them.
- **Files** (2027-01-02): the User attaches pictures and files to a task's
  description and to a comment (`src/hub/taskFiles.ts`), as many as one message
  takes. A task may have no chat, so their bytes are kept in one folder beside
  the chats' (`TASK_FILES_CHAT`), on every device and on the server. Start puts
  the description's files into the chat's first message, a comment's files go
  with its notice; `app_tasks_read` lists the description's with their ids, and
  `app_chat_read_attachment` opens them for a member that sees the task. Only
  the User attaches. They go with the task when it is deleted.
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
