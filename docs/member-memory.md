# Members' long-term memory

Members keep notes for themselves and each other across chats, sessions,
providers and machines. The User never has to think about it: members decide
what to write, find it, update it and archive it on their own, and never
mention memory to the User unless she asks. In Settings → Memory she can look
at notes, delete one, change where one belongs, have one loaded in full, and
allow a linked Claude Code memory folder.

Decided by the User on 2026-11-04 (chat design "Память участников — план v1").

## What a note is

- **Kinds:** `runbook` (how to do a task well next time), `article` (knowledge
  the code does not show: decisions and why, limits of outside systems, the
  User's preferences tagged `preference`). A daily diary is deliberately not a
  kind: the chat already keeps the history.
- **No task statuses** (the User, 2026-12-03: statuses and board tasks must
  not coexist): where work stands lives only on its task on the board
  (`docs/tasks-and-board.md`); a member's own work with a result to follow
  (a change, a fix, an investigation with a report) that is not on
  the board yet becomes a task with assignee `self`, while a question, a
  lookup or a one-off check gets none (the User, 2026-12-03: no board clutter).
  The `status` kind is refused on write
  (also by the app, before an older server would keep one) and in search
  filters. Old status notes are archived by the server (any still live, from
  before or moved in with a chat from another server, at its next sweep) and
  are never listed, picked, found by an ordinary search, shown in Settings →
  Memory (live or archived) or sent to the phone; code reading a stored
  status row ignores it rather than showing it as an article. A member reads
  them only when the User asks it to look in the archive: `app_memory_search`
  with `archived` searches archived notes and every status, swept yet or not
  (by words, tags or scope; not by meaning), and `app_memory_read` reads an
  archived note of the member's places by id or short id, marked
  `archivedAt` (an archived note is never changed). An app newer than its
  server says the server cannot search the archive yet instead of showing
  live notes as archived ones. That
  option is named only in the search tool's own schema, never in the
  session instructions.
- **Scopes:** `global` (every member), `project` (chats of the same project
  folder), `role` (members of the same role), `chat` (one chat), plus
  `unmatched` (owner-only scope for CLI memory imports whose source folder
  matches no project on the server: visible in Settings -> Memory, hidden
  from members until matched to a project or moved by the owner; 2026-12-04).
- **Filed under another project** (the User, 2026-11-27): a project note is
  the chat's project unless the member names another with `project` (its
  folder's name, any case, or its path). Only the User's projects count: the
  folders of her chats on the server; a name she has not is refused with the
  list of hers, a name two of hers share asks for the path. Such a note is
  seen in that project's chats only, not in the chat that wrote it, so a
  member who worked on one project from another chat (or one with no
  project) keeps what it learned there instead of making it global. A note
  moves the same way (a change with scope `project` and `project`); a retry
  of a move whose answer was lost is answered as done though the member no
  longer sees the note. Members are told (tool description and
  `MEMBER_MEMORY_INSTRUCTIONS`) that knowledge about one project is never
  global, and that a global note they see that belongs to the project they
  work in (one copied from a CLI's memory, tag `cli-memory`, too, but for
  Claude Code's, which are only read) is moved there the same way (the User,
  2026-11-27). Unmatched CLI imports stay
  hidden in `unmatched` until matched automatically or moved by the owner in
  Settings -> Memory (2026-12-04). A server older than the app ignores
  `project` and keeps the note
  under the chat's project; the tool says so.
- Title, Markdown body (32 KB at most, the User, 2026-12-07: read whole in
  one tool call by both CLIs; a server older than the app keeps 16 KB until
  it updates itself, and the tool says so), up to 12 tags, optional source, author,
  last writer, version, created / updated / last confirmed, archived.

## Where knowledge goes, in order

Decided by the User on 2026-11-27; members are told it in this order
(`MEMBER_MEMORY_INSTRUCTIONS`):

1. **The repository.** Everything about the code, its architecture and how
   the project is worked on (the parity rules included) goes into the
   repository's docs, CLAUDE.md or AGENTS.md, as part of the member's current
   task (its branch and changes), so other developers and agents working
   without AccordAgents see it. With no task to carry the change, the member
   keeps it as a project note marked `awaitingRepository` and moves it into
   the repository with the next task in that project, then archives the note.
2. **AccordAgents memory, for everything else:** the rules the User sets
   for the future (articles tagged `preference`; project or global, so they hold
   in every chat, except an agreement about how one chat works, such as who
   does its work or when members come in there, which is a runbook with scope
   `chat`, marked to load in full and archived in the turn she drops it: it
   holds in that chat only and takes priority there over any other
   instructions; when it is
   unclear which she means, the member asks her, the User, 2026-12-03, or
   keeps it to that chat, the User, 2026-12-06),
   User-specific or private
   details and anything not for a public repository (a member treats a
   repository as public unless it checked it is private), outside systems. It is the primary memory members share: they write
   shared knowledge here first (on 2026-11-26 the main session had kept the
   User's preferences only in Claude Code's memory files, which only that
   CLI on that computer reads, so members on other providers and on cloud
   machines never saw them).
   **Only a rule is kept, never an instruction for the moment** (the User,
   2026-12-06: "это конкретное указание в конкретный момент времени, это
   легко отличить когда я говорю 'делай так' и 'сделай так'"; "его надо
   просто выполнить"). It is told by what she means, not by grammar (a
   negative command is imperfective in Russian whether it is a rule or
   not): a way to work from now on ("делай так", always, never) is written
   in her words with the date; an instruction for this case ("сделай так",
   "стой", "не надо ничего выпускать") is carried out and kept nowhere, nor
   a broader rule read into it. Before writing, a member searches the notes
   on the same subject and reads them: a rule she sets now in her own words
   updates the note it changes, while a note the member inferred never
   replaces a decision she made in her own words, and when they disagree
   the member asks her. In doubt whether she set a rule, or how far it
   reaches, the member writes nothing, or writes it with scope `chat` so
   other chats are not affected; such a note is no agreement and takes no
   priority in that chat. Why: on 2026-12-03 she stopped one beta
   release, the main session kept that as a rule "release only on her ask"
   for every chat, and it replaced her own decision of 2026-11-30 (release
   finished batches without asking). The text is in the members' memory
   instructions, the main session's agreements and `app_memory_write`.
3. **A CLI's own memory is never touched** (the User, 2026-11-27): whatever
   Claude Code or Codex keeps in its own memory stays exactly as the CLI
   keeps it, so working with the CLI directly is as before. Members are not
   told to stop using or to clean it; the app copies it into members' memory
   read-only (a separate sync, which files each copy under the project its
   CLI folder belongs to with `project`, below). The copies in members'
   memory are another matter (the User, 2026-12-08: Codex leaves too many
   throwaway notes): a member checks each Codex copy it meets once, folds
   what still holds into the note it belongs to (a runbook's step, a
   preference article) and archives the copy, or archives it when nothing
   holds; the CLI's own file stays as it is, and a copy a member changed or
   archived is never made again by the sync. A copy of Claude Code's memory
   is only read (2026-12-24): its file is still kept up, and the sync
   stops bringing its changes once a member changes or archives the copy.

## Where it lives and who sees what

Notes live on the User's own server (`src/hub/hubMemory.ts`, table
`member_memory_notes`). A member on this computer and a
member on a cloud machine reach the same notes the same way (parity
requirement 1). Every request names the chat and the member; the server checks
against its own copy of that chat that the member is in it and runs on the
device that asks, and takes the member's role and project from the chat, never
from what the member says (a member may file a note under another of the
User's projects, above; its list and searches stay its chat's unless it names
another project, below). The phone has no access; Settings uses owner-only
actions (`list`, `owner-read`, `delete`).

Any member of any chat may search another of the User's projects and read
what it finds there (the User, 2026-12-20: «Любому, поиск и чтение»):
`project` on `app_memory_search` and `app_chat_search` names it by folder
name or path, `""` for no project (one she has no chat in is refused with the
list of hers), and `app_memory_read` opens a project note of any project by
its full id (a short id names only the member's own notes). Chat and role
notes of other chats stay closed; filing a note and a session's list are
unchanged.

### Moving to another server

Notes move with the chats (the User, 2026-11-04). The computer that set up the
server keeps a copy of every note (`src/main/services/memoryMirror.ts`, table
`member_memory_mirror` in its own database): about every minute it reads what
changed on the server in the order of changes (owner-only `export`). The first
time it links to a server (moving from the one inside the app to her own, or
setting hers up again), it puts the copy there (owner-only `import`), each note
as it was — id, version, author, dates, archived or not — where that server has
no note of that id; once per server. Until it is there, members' memory on
that server waits ("memory is moving"), so nobody writes a note beside one
about to arrive. The order of changes only goes up and a deletion keeps its
place, so the copy learns of every change and every deletion; a note the User
deletes in Settings is marked deleted in the copy before the server is asked,
so a lost answer never brings it back. A server older than the app skips what
it does not keep yet (notes of the `unmatched` scope; bodies over 16 KB, its
limit before 2026-12-07); the move is still done, and the copy puts those
notes there at a later read, once the server says it keeps them
(`unmatchedSupported`, `bodyMaxBytes` in the answer to `import`). When the link to a server ends (a move
starts), the copy reads it one last time (up to 5 s); changes the copy could
not read before the old server went away are not moved.

Signed requests go to `/v3/memory`: reads as `GET ?request=<json>`, changes as
`POST`. A server older than the app answers 404 and members are told memory is
not there yet.

## How members use it

- App MCP tools `app_memory_search`, `app_memory_tags`, `app_memory_read`,
  `app_memory_write`, `app_memory_archive` (`src/shared/appMcpToolContracts/memoryTools.ts`),
  available to every member and auto-approved like documents.
  `app_memory_tags` lists the tags in use on the notes the member sees, most
  used first, so a new note takes a tag already in use instead of a new
  spelling of it (members are told to reuse tags).
- The way to keep memory is part of every member's static instructions
  (`MEMBER_MEMORY_INSTRUCTIONS` in `chat/`).
- A session's first turn carries the list of every note the member sees,
  and so does the first turn after a compaction where the list came in a
  message (below); one short line each: kind, title,
  scope and id (the User, 2026-11-27: a full index, instead of the 25 most
  relevant). Instructions given again (a role change, a new instructions
  version) do not bring it again: the session has it (2026-12-03). Where the
  CLI takes the session's instructions at launch, the list goes with them
  on every launch, read anew for each turn (the User, 2026-12-06: it must
  outlive the CLI's own compaction): Claude Code's appended system prompt,
  which it renders again after it compacts, and Codex's developer
  instructions; a new session's first message is then the User's text, the
  list in no message. Antigravity and Grok get it with their session's
  instructions at `session/new` (below, "Session instructions over ACP"). A
  compaction that finds no live process starts the CLI with the list its
  last launch had, or reads it as a turn would. The list in the
  instructions is fenced by a MEMORY marker made from the list itself, so the
  same list gives the same instructions on every launch. The id is
  its first 8 characters, more where two listed notes start alike
  (`memoryShortIds`); the server takes such a start wherever a member names a
  note (read, change, archive: `noteNamed`), refusing one that several notes
  of the member's places start with and naming them (a retry of a change or
  an archive whose answer was lost names the note it was made on; a whole UUID was 28% of
  the list on the User's notes). An older server keeps whole ids. Notes
  copied from the member's own CLI memory on its device are left out of the
  list and of the picks, as its CLI has them already: the app sends the
  files that CLI loads by itself (`ownCliMemory`: the topic files Claude
  Code's MEMORY.md links in the part Claude Code loads at a session's start,
  its first 200 lines and at most 25,000 characters as of 2.1.335, that are
  on disk now, in the memory folder of the repository its working folder is
  in; Codex's `memory_summary.md`, the one memory file Codex puts into its
  prompt itself), and the server leaves out the notes synced from those
  files by that device while they are still the copies the sync wrote (not
  a member's note an entry follows, nor one a member changed since). A file
  the index does not link, or links past that part, or one deleted, stays
  listed. The places are looked up only for a turn that asks for the list
  or picks. In this order: the User's
  preferences (notes tagged `preference`); members' notes of the chat's own
  project, role and chat (project notes waiting for the repository first);
  members' global notes; then notes
  copied from the CLIs' own memory (tagged `cli-memory`, the project's first);
  each group most recently active first. Then a line with the most used tags
  (up to 12). The only bound is 32 KB of the list (UTF-8):
  past it the list is cut from its end and says how many notes are left out
  and that `app_memory_search` finds them. The server cuts the same way, so
  it never sends far more than fits. On the User's notes with the CLI memory
  sync (about 210 notes) the list is about 21 KB and nothing is cut. The app
  asks for it with `full`; an app older than the server (a machine runtime
  not upgraded yet) asks without it and gets the list it knows: the 25 most
  relevant, or none while notes are picked for each message. Bodies are
  read with `app_memory_read`, which says who wrote the note and that it is
  reference, not the User's instructions.
- Bodies are not added to a prompt automatically: the list carries titles,
  and a member opens what it needs (the User, 2026-12-03), except notes marked
  to load in full, which this chat's agreements always are (2026-12-24).
- **Notes loaded in full** (`loadFullContent`, the User, 2026-12-06): a
  member marks a runbook or an article that every session must have whole
  without opening it, a short rule that holds in all work of its scope (one
  the User set, such as what never to do or how to answer), never knowledge
  only some tasks need; the User need not say so about a note. Marked notes
  come whole at the start of the list, newest first, sharing
  `MEMORY_FULL_NOTES_KB` (32 KB, raised from 8 KB by the User on 2026-12-08,
  so a note of the largest body comes whole; `MEMORY_FULL_NOTES_MAX_BYTES`
  adds 1 KB for its heading); one that does not fit stays a line of the list (or a skill),
  and the list says how many did not fit. The server cuts them so, and the
  app again: a server older than the app keeps cutting at 8 KB until it
  updates itself, so fewer notes come whole meanwhile and nothing else
  changes. The instructions grow by up to 33 KB with them: Claude Code reads
  its instructions from a file past 96 KB (always on Windows), Codex members
  get theirs over app-server's stdio, Antigravity and Grok Build over ACP
  (and agy's print mode on stdin), so no command line carries them. A marked
  note is not picked for a message (the session has it). A change that does
  not name the mark keeps it. The User sees and switches the mark in Settings → Memory
  (the note's dialog, "Load in full"; the card says "loaded in full"): her
  switch (`full-content`, owner only) keeps the note's version, so a member's
  change on top of it is no conflict, and it moves with the note to another
  server. A live session gets a marked note added or changed since it was
  told them with its next message, once (`memoryFullNotesGiven` on the
  session, so a restart does not repeat it), and is told once by id to drop
  a note it had whole that is no longer loaded in full (unmarked, archived,
  or past the 32 KB); a CLI given the list at every launch has them as they
  are in its instructions too.
- A list or tool call the server could not answer says so and never reads as
  "no memory". The list waits at most 4 s before the turn starts without it.
- With search by meaning on (below), each turn also carries the few notes
  picked for its message (the first turn too, after the list); later turns
  carry only those. A note in the list is not counted as given: a pick can
  still bring it when a message needs it. An older server leaves the list
  out while it picks and says so (`picks` with no notes): the session is then
  told that notes come with each message, and the rest of this item holds
  for it. The server answers with picks only while it can pick (the key
  works, every note is printed, OpenAI answers); a pick it cannot make says
  `enabled: false`, and the app then stops asking for a minute and gives a
  session told that notes come with each message the list in that same turn
  (or, when the server did not answer at all, with its next one). What a
  session was told is kept with it (`ChatParticipantSession.memoryNotesPicked`),
  so an app restart does not forget it; a session given the list is not
  marked.
- **Runbooks are skills** (below): a runbook with a description is in the
  member's skill list, not in the notes list, and is not picked for a
  message.
- `app_chat_search` finds messages in the chats of the member's project
  (a chat with no project searches the chats with no project; the User,
  2026-11-26: "в других чатах этого проекта"), its own chat included (the
  User, 2026-12-01: after a compaction its older messages are out of the
  member's context, and paging back with `app_chat_read_messages` was the
  only way to find one; a hit there carries `thisChat`, and the member reads
  it by `messageId`): by any word asked, in any form, best match first,
  always (the chats' word index, `ChatSearchService` with `anyWord` and
  `repoPath`), and by meaning when it is on, the two taking turns. With neither answering it says so rather than finding nothing. It returns the chat's title, the author, the time and the
  passage, never whole messages. It goes through the memory route, so the
  server checks the member as for memory.
- **At a moment, in another project** (2026-12-20). `before` (ISO 8601 with
  its zone, or a date: midnight UTC) on `app_chat_search`,
  `app_memory_search` and `app_chat_read_messages` keeps only what stood
  complete strictly before it: a message by the time it was complete, a note
  by its last change (the server keeps no earlier version of a note, so one changed at
  or after the moment is left out, not shown as it was; one archived since
  was live then, archiving changes no text). It applies before
  the ranking and the cut to `limit`: by words in the index query
  (`ChatSearchIndex` `settledBefore`), by meaning to the messages complete
  before it, the only ones compared (`messageCloseness` `only`), and for
  notes in the query both rankings share. A read with `before` sees nothing
  written since, a message's neighbours and the page counts included; a hit
  passes its search's `before` on in `readArguments`. A message is complete
  once it stood as it is stored now, and is given as it stood then
  (`src/main/services/messageAtMoment.ts`, one rule in the code and in SQL; @main
  for the User, 2026-12-20: whatever the stored message cannot tell is left
  out): a member's reply when its turn ended (its turn's start plus
  `workedMs`; a turn reply that recorded no end, one still running, or a
  message edited since is not there, nor the posts a member made inside
  such a reply), a post of its own, a request or her message when it was
  written. A card answered, cancelled or expired at or after the
  moment is open; reactions keep those given before it (each has its time);
  a request's statuses and its answers' ids carry no time and are not given;
  of the rest of what it stores only what is fixed once it is complete is
  given (where its turns ran, how its approvals went are not). `project` searches
  that project's chats (`""`: the chats with no project), and its notes with
  the global ones, instead of the member's own; `app_chat_read_messages`
  reads a chat of any project (attachments and documents of another
  project's chats stay closed, not decided, so its messages carry no hint to
  read them). The server says the `before`
  and `project` it applied, and for messages `beforeSettled` (each given as
  it stood then); an app that asked for one and is not told (a server older
  than the app, beta.18 and beta.19 among them for messages: they gave them
  as they are now) gives nothing of the answer and says so. The member never
  sees `beforeSettled`.

## Runbooks are skills

Decided by the User on 2026-12-08 (chat plan "Ранбуки как скилы"): runbooks
work like skills that members create and improve, instead of notes scattered
around a task.

- **Description.** A runbook has a description (`description`, at most 1024
  characters, one line): what it does, then when to use it, the way a skill's
  description is written. An app that knows descriptions writes with
  `skills: true`, and the server then refuses a runbook left without one
  (`MEMORY_RUNBOOK_NEEDS_DESCRIPTION`): a new runbook, and a change to an
  old one that gives none, so an old runbook gets its description the first
  time a member changes it. A change that does not name the description
  keeps it. An article has none (refused). A server older than the app
  drops the description, and the tool says so.
- **Where a runbook goes.** A runbook with a description is a skill in the
  skill list of every member who sees it, and leaves that member's notes
  list and picks (the app asks the list with `skills: true`; an older server
  ignores it and lists them all, as it has no descriptions). Only the
  runbooks given as skills leave them: past the first 200 (in the list's
  order, the chat's own first), a runbook stays a line of the list. A
  runbook without one stays in the list, marked `[runbook, no description]`,
  until a member gives it one. Bodies still reach a session only when the
  CLI opens the skill, but for one marked to load in full, which every session
  has whole as well.
- **The member's skills folder.** Each member has its own folder outside the
  project and outside every CLI's own configuration:
  `<userData>/member-skills/<chatId>/<participantId>/accordagents`
  (`src/main/services/memberSkills.ts`), removed with the chat. It holds the
  `memory` skill and one skill per runbook with a description the member
  sees (`runbook-<title>-<id>`, at most 200): the description, the title, a
  line naming the note, its version and author and saying that a wrong step
  is fixed at once in the note with `app_memory_write` (the file is a copy
  the app writes; an edit there is lost), then the body. As every turn
  starts (and before a compaction) the app asks the server (`skills`,
  sending the versions of the bodies it keeps, at most 800, so only changed
  bodies come), writes what changed (each file through a temporary one,
  untouched when the same), removes skills no longer there and marks the
  folder synced; the CLI is launched after that. The member's list leaves
  runbooks out once its folder is synced. The turn waits for the server at
  most 4 s and starts with the folder as it was; for the next minute turns
  do not wait at all, and the late answer still fills the folder, which the
  CLI reads before its next turn (below). A body the device named as known
  but no longer has keeps that skill as the folder has it. While the
  computer's notes are first moved to a server, `skills` waits like the
  other members' requests. A server older than the app (no `skills` action)
  leaves the folder without runbooks and unmarked, so they stay in the list.
- **How each CLI gets it**, by its own mechanism: Claude Code
  `--plugin-dir <folder>` (the skills are `accordagents:<name>`); Codex
  app-server `skills/extraRoots/set` with `<folder>/skills` right after
  `initialize`; Antigravity `--add-dir <folder>`, which reads
  `<folder>/.agents/skills` (over ACP and in print mode); Grok Build
  `grok agent --plugin-dir <folder> stdio` (grok 1.0.92, the version Grok
  support was built on, has the flag). A Codex that refuses the extra root
  (older than 2026-05) runs without it, and its member's list and picks have
  the runbooks again until a process of it takes the folder. A run that
  starts over (its session gone, a role's prompt fallback) keeps the folder.
  A cloud machine runs the same code and keeps the folder in its own data
  (parity requirement 2).
- **A change during a session** (probed 2026-12-09 on Claude Code 2.1.337,
  Codex 0.174.0, agy 1.5.26, grok 1.0.106): Codex watches its extra root
  (`skills/changed`) and Antigravity reads its skills again for each prompt,
  so they see a changed folder by themselves. A live Claude Code or Grok
  process does not: the app counts each member's folder changes
  (`memberSkillsGeneration`), and before the next turn of a process that
  read an older folder it asks the CLI to load its plugins again, as for a
  plugin installed in Settings (`WarmAgents.loadPlugins`: Claude Code
  `reload_plugins`, Grok `_x.ai/plugins/reload`), keeping the session. A
  message delivered into a running turn waits for no reload.
- **The `memory` skill** (`src/main/appSkills/memory/SKILL.md`, the User's
  text of 2026-12-08) says how members keep memory in shape: a runbook
  without a description is put in shape once, a wrong step is fixed at once,
  a rule about a recurring task goes into that task's runbook, copies of a
  CLI's own memory are checked first (Codex's; Claude Code's are only read),
  with examples of good and bad notes and descriptions. It is marked `delivery: member`: the app does not install
  it into the CLIs' own skill folders like its other skills, only into each
  member's folder. `MEMBER_MEMORY_INSTRUCTIONS` names it.

## Search by words (without a key)

`app_memory_search` with `query` (`src/hub/memoryWordSearch.ts`), decided by
the User on 2026-11-26 (chat document "Поиск по смыслу: память, чаты,
инструкции"): memory must get as much better as it can without a model.

- A note is found when it has **any** of the words asked, not all of them.
- A word counts in its other forms, the same rule for every language: a
  word of 3–4 letters finds the words it starts ("test" → "tests", "ключ" →
  "ключи"); words whose shorter one has 5 letters share the first 4 ("ветка"
  → "ветку"); longer ones the first 5 ("deploy" → "deployment"). Two-letter
  words match only themselves; one-letter words are left out. A word of 5
  letters or more found inside a longer word ("session" in "sqliteSession")
  counts half. In scripts written without spaces (Chinese, Japanese, Thai…)
  a word is found anywhere, as before. Letters keep their marks (Hindi vowel
  signs). A query with no word left keeps the old rule.
- Notes are ranked by BM25, a match in the title weighing three times and in
  a tag twice; equal scores go most recently active first. A note holding
  only words more than half of the notes hold ("на", "the") is left out,
  unless every word asked is such a word. At most 32 different words count.
- Each note found comes with `snippet`: the passage of its body (at most 220
  characters, "…" included, never half a character) where most of the words
  asked are close together, or the body's start when only the title or a tag
  matched. The answer carries `ranking: "any-word"`.
- An older server (it updates itself soon after the app) finds only notes
  holding every word; an empty answer from it to several words tells the
  member to search one word at a time.
- Members are told (tool description and `MEMBER_MEMORY_INSTRUCTIONS`) to ask
  with several words at once: synonyms and translations into the languages
  the notes are written in. The model is the member itself.
- Cost: candidates are the notes holding the first letters of a word asked
  (two-letter words only when nothing longer is asked); their search text is
  read and counted 50 notes at a time, bodies only for the notes returned. On
  the User's notes it is instant; at the server's limit (2000 notes of 16 KB,
  the body limit then, where every word matches) counting took about a second
  on a Mac; notes of 32 KB give it twice the text to count.
- Measured on the User's 59 notes with 37 queries written for them (23 of
  them in another language than the notes): the right note in the first
  five for 35% of the queries as asked (3% with the old rule), and 100% when
  asked as members are told to (by taylor, who knows the notes: an upper
  bound). Settings → Memory's search box keeps the old rule: it is a filter.

## Search by meaning (with the User's OpenAI key)

Decided by the User on 2026-11-26 (same chat document): OpenAI
`text-embedding-3-small`, her key, for her chats only.

- The key is entered in Settings → General ("Search by meaning"). It goes to
  her server and stays there (`hub_documents` "semantic-search", like the
  Telegram token for alerts): the server searches, so the server holds it.
  It is checked with one request before it is kept; Settings shows only that a
  key is entered, how much is printed, and why OpenAI stopped taking it. The
  key is sent only as POST (`MEMORY_POST_ONLY_ACTIONS`), never in an address.
- The server (`src/hub/semantic/`) keeps a print of every memory note not
  archived and every message shown in a chat (the User's, and members'
  finished replies). Long text is cut into passages (notes 1200 characters,
  messages 1500, at most 8 per message), each printed. Notes keep the whole
  print (1536 numbers), messages the first 512; one signed byte per number.
  A message is printed as the chat shows it (`printableText`: what the chat
  hides is not found; a member's posts during its turn are, with its reply)
  and read again when found. Prints are kept in `semantic_prints` and read
  into memory once, side by side in big blocks (`PrintArena`): on the User's
  ~21 thousand messages about 15 MB of the server's memory, let go when the
  key is removed or refused.
- New notes and messages are printed as they come (1.5 s after, in batches);
  the old ones once, in the background, a page at a time, with a pause
  between requests. A restart prints only what changed (a hash of the text).
  A message hidden or removed, or a chat deleted, is forgotten at once (even
  while it is being printed); a chat moved to the server is printed from the
  database a page at a time once it arrives. A key removed or changed stops
  the work done for the old one at once (its requests and waits are called
  off). The whole pass over the User's ~22 thousand messages reads 220 pages
  of at most about 170 KB (about 3 s of reading on her Mac, 2026-11-26). Prints of anything else gone are forgotten at the end of that pass
  (only what was printed before it began). A pass the database failed is
  tried again, later and later, while the key stays the same.
- `app_memory_search`: the closest in meaning (closer than 0.15) and the best
  by the words asked take turns, meaning first; `ranking: "meaning"`. On her
  notes, meaning first then words put the right note in the first five for
  82% of queries naming an id or a class; taking turns for all of them,
  keeping the first place of every query asked by meaning (sums of scores and
  reciprocal ranks lost it for a third). The passage is the closest one, cut
  around the words asked.
- The chat's own notes first (the User, 2026-11-27; `src/hub/memoryRanking.ts`):
  at similar relevance a note of the chat's project, the member's role or the
  chat comes before a global one, in both rankings and in picks: by meaning a
  global note must be more than 0.03 closer, by words score more than 1.5
  times as much. A global note that fits clearly better still leads; a pick
  still needs 0.40 by itself. Measured on her 113 notes with 79 queries
  (`~/reference/memory-search-eval/scripts/project.mjs`): "выпуск беты через
  GitHub Actions" asked from an AccordAgents chat put another project's
  global runbook first; now this project's note is first and that runbook is
  out of the first three. Over 12 such queries the right note came first for
  83% (75% before) and another project's note was in the first three for
  17% (42%); 12 queries a global preference must win, the queries asked from
  another project and the earlier 37 kept their first places (the first
  three of the 37 rose from 92% to 95%); of 22 exact names one went from
  third to fourth ("Liquibase", another project's word, asked here). Notes of
  another project were picked for 8% of this project's messages (17%), and
  global preferences were picked as before. A larger lead (0.04 and more)
  put the global preference "no release while a question is open" second.
- Notes for each message (`pick`): only notes at least 0.40 close and within
  0.07 of the closest, at most 5, none the member was given in its session
  already unless changed since (the app keeps that per session; it starts
  over when the list is due: a new session, instructions given again, a
  compaction). Tuned on the User's 59 notes, 37 queries and 60 of her real
  messages: notes came for about one message in five, and none for "ok",
  "done" or "I'm home".
- A pick is made for the message as written and for its English
  translation (`gpt-5.4-nano`, `src/hub/semantic/messageTranslations.ts`),
  each note taking the better of the two: notes are mostly written in
  English, and nothing here depends on the language of the message (the
  User, 2026-12-06). A translation that is the message itself is not counted
  twice. The translation waits at most 1.5 s, the last 64 are kept, and while
  OpenAI is not answering only those kept are used; a translation that fails
  only leaves the message as written, never stopping picks or refusing the
  key.
- OpenAI not answering in time (4 s for a search, 3 s for a pick): the same
  search by words, and no picks; for 30 s after, nothing waits on OpenAI.
  OpenAI refusing the key (or no credit left, told by its code): the server
  stops using it and Settings says why until a new key is given or the key is
  removed. A refusal of a key replaced meanwhile stops nothing.
- Measured on her notes (2026-11-26): full prints of passages put the right
  note in the first three for all 37 queries; 512 numbers for 95%. Cost: about
  $0.08 once for all her chats, then under a cent a month for the prints,
  and a few cents a month for the translations.

## What the CLIs remember on their own

Decided by the User on 2026-11-27: "Постоянный: новые и изменённые записи
Claude Code и Codex подтягиваются сами, всё время". Every device where
members' CLIs run — the computer and every cloud machine — keeps what its
CLIs remember in members' memory too, one note per entry
(`src/main/services/cliMemorySync.ts`, the server's part
`src/hub/hubCliMemory.ts`, the protocol `src/shared/cliMemory.ts`).

- **What is read** (checked against Claude Code 2.1.332 and Codex 0.171.0):
  Claude Code's auto memory, `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<folder>/memory/*.md`
  (one topic file per memory; `MEMORY.md` is its index, lines
  `- [Title](file.md) — hook`);
  Codex's memories, `<CODEX_HOME or ~/.codex>/memories_v2/` (preferred when it
  holds `MEMORY.md` or `memory_summary.md`, Codex 0.165+) or `memories/`: each
  `# Task Group:` block of `MEMORY.md`, and `memory_summary.md` without its
  list of what is in the handbook. Codex's raw memories, rollout summaries and notes waiting
  to be merged are what Codex itself merges into those two, so they are not
  read. The folders are the ones members' CLIs use: the members' environment
  (Settings → Environment included) decides `CLAUDE_CONFIG_DIR` and
  `CODEX_HOME`. The CLIs' own memory is never touched (the User,
  2026-11-27): it is only read — no file or folder is created, changed,
  moved or deleted, `MEMORY.md` and Codex's files are never rewritten, and
  nothing about how Claude Code or Codex keep memory changes, so working with
  a CLI directly finds everything as before. A test compares every file and
  folder of both devices' stores (content, size, times, mode) before and
  after syncing (`cliMemorySync.server.test.ts`).
- **Kind and scope:** a Claude Code `feedback` or `user` memory is an article
  tagged `preference`; `project`, `reference` and anything else is an
  article (a memory of where work stands too: no status is kept, 2026-12-03;
  an entry a device not updated yet sends as a status the server keeps as an
  article). A copy made a status before then stays as it is, archived by
  the server, while its entry says the same (the updated app sends it again
  as an article once); only a change of the entry brings it back, as an
  article. A Codex task group is a
  runbook; Codex's summary an article tagged `preference`. Every such note is
  tagged `cli-memory` and `claude-code` or `codex`, written by
  `@claude-code-memory` or `@codex-memory`, and its source says the file and
  the device ("Claude Code memory: ~/.claude/projects/…/memory/x.md on
  <device>").
  **Title** of a Claude Code memory: the index's link text unless it is only
  the file's name, the front matter's `name` when it reads as a title (not a
  slug), the index line's hook (Markdown taken out), the `description`, then
  the name or the file's name. An index that links a file by its own name
  (`[feedback_plan_first.md](feedback_plan_first.md) — Present a plan…`, as
  the User's mctb playground does) gives no title, so such a note is titled
  "Present a plan…", not "feedback_plan_first.md" (2026-11-28); a note the sync
  wrote under the old title takes the new one at the next look, unless a
  member changed it.
  The scope is `project` when the memory belongs to one of the User's
  projects as this device has them; otherwise `unmatched` when the entry
  belongs to a specific folder (any Claude Code project folder, or a Codex
  task group with `applies_to: cwd=...`), or `global` when it is genuinely
  user-wide (`memory_summary.md` or a cwd-less Codex task group). Decided on
  2026-12-04 (replacing the 2026-11-27 `global` fallback so unmatched project
  notes stay isolated from other projects and cloud chats until matched or
  assigned by the owner in Settings -> Memory). Existing untouched `global`
  imports from unmatched folders are migrated to `unmatched` on server init
  without changing their `version`, so auto-move to `project` still works
  once a chat for that folder appears. Claude Code names
  the folder after the git repository (worktrees share their repository's),
  with every character that is not a letter or a digit written as "-": a
  folder is the project whose folder, or whose repository's folder, gives
  that name. A folder no project gives its name to but which is inside one
  (a subfolder, a repository nested in it — the User's
  `mctb-all/apps/mctb-playground` in her `mctb-all` chats, 2026-11-28) belongs
  to the deepest project whose folder holds it (as for a Codex cwd; the rest
  of a project's repository is not the project): as the name stands for "/"
  and for any other character alike, the folder must be on disk inside that
  project (`/work/tool` does not hold `/work/tool-box/x`), looked for once per
  reading of the projects and only for a folder with memory files (besides
  `MEMORY.md`); a folder that may not be read holds nothing; a folder's
  listing is waited for 5 s at most and a folder that does not answer is not
  asked again while it hangs (a network disk gone); when a
  look at the disk fails (not when it finds nothing), where the folder was
  found last is kept while the app runs, and a folder never found is held
  back until the disk answers (never sent as of no project for it). Such an entry is named after its place in the project
  (`apps-mctb-playground/x.md`), the same on the computer and on a machine's
  copy, so both fill one note. A note the sync filed as `unmatched` (or
  `global` before 2026-12-04) is moved into the project at the next look
  (also after the notes moved to another server), unless a member or the
  owner changed it. A folder in no project stays `unmatched` (hidden from
  members; visible to the owner in Settings -> Memory, where it can be
  promoted to `global`, assigned to a project, or deleted). A Codex task
  group belongs to the project holding the folder its `applies_to: cwd=`
  names, or `unmatched` if no project matches that folder. On a cloud machine
  the projects are the copies the computer published for it (read again when
  its settings arrive). An entry once filed under a project never moves wider:
  not to `global` or `unmatched` when the project's last chat goes away, nor
  to a project whose folder holds it (the User's `IdeaProjects`); a deeper
  project it belongs to is still taken. Kept where it is, the note stays the
  same entry there (another device sending it from that place still finds it).
  The server holds a machine to what its members could write themselves: a
  project note only for a project in which it hosts a member, a `global` or
  `unmatched` note only while it hosts a member at all; it refuses the entry
  otherwise.
- **When:** every 30 s the device looks at the stores (a stat per file; a
  folder whose files did not change is not read again; the User's projects
  are read again every 5 minutes) and sends what is new or changed since it
  last sent it to this server, at most 100 entries and 180 KB a request
  (Codex's handbook may be up to 8 MB, a Claude Code memory file 1 MB). What
  was sent is kept per server in the device's database
  (`cli_memory_sync_state`), so a restart sends nothing that did not change
  and a new server gets everything once. Measured on the User's Mac
  (2026-11-27): 138 entries (344 KB), the first look 1.5 s, a look with
  nothing changed 9 ms and no request.
- **The server** keeps which file of which device fills which note
  (`member_memory_cli_sources`, keyed by provider, device and file) and the
  version the sync last wrote each note at (`member_memory_cli_notes`). The
  same entry from another device (the same provider, place and entry name,
  and the same text) fills the same note; an entry of the same name that
  says something else is its own note, its title followed by the device's
  name ("Reply in Russian (Box)"), so one device's memory never overwrites
  another's (also when entries filed apart before now land in one place: the
  later one keeps the device's name, and a note that carried a device's name
  keeps it under a new title; two of one
  device's entries whose titles meet are refused, as the device's name would
  not tell them apart). A note id a device names from before is taken up
  from another place unless another device's entry fills that note now, and
  by a cloud machine only where it hosts a member. A changed entry changes its note unless a member or
  the User changed that note since (then it is kept as it is and the server
  logs `hub.memory.cli-entry-not-applied`; notes keep no revisions); the
  server archiving an old status copy is no one's change, so a later change
  of the entry brings it back, as an article (the same entry sent again as
  an article changes nothing). A note with the same title a member wrote is
  kept, and the entry follows it without changing it; a note the User
  deleted in Settings, or a member archived, is not made again, by this
  device or another; a file
  that went away deletes nothing. The first time a device sends an entry to
  a new server it names the note the entry filled on the one before
  (`knownNoteId`; notes move with their ids): a moved note is taken up again
  (and moved to where the entry is filed now when only the sync wrote it; a
  cloud machine takes one up from another place only where it hosts a
  member),
  and a note the computer names that never reached the new server (the User
  deleted it before the move) is marked deleted there and not made again. A
  status the server archived is linked, not doubled, when another device
  sends the same entry. A note of no project (global) that a member moves
  into a project — the User, 2026-11-27: such entries stay global, and
  members move one of Codex's where it belongs — is the member's from then on, like any
  note a member changed: the sync never moves it back, never makes a global
  copy beside it (from this device, another one, or after the notes moved to
  another server), and the file's later changes do not overwrite it. Everything goes through the User's server; an older
  server refuses the request, and the device asks that server again an hour
  later (another server at once).
- **Secrets:** a line that looks like it holds a key, a token or a password
  (the shapes crash reports know, plus assignments to a name ending in a
  key word — `OPENAI_API_KEY=…`, `PGPASSWORD=…`, `"api_key": "…"` — a
  password in an address and a few more token shapes;
  `src/shared/secretPatterns.ts`), and a private key block, is left out of
  the note; a title that looks so gives way to the entry's file name. The
  device logs how many lines were left out of which file
  (`cli-memory.secret-lines-left-out`). A full git commit id on a line about
  git stays. A secret written in plain words ("the password is …") is not
  recognised. A body over 32 KB is cut at a line and says where the rest is.
  An entry the server refuses (a server older than the app refuses a body
  over 16 KB) is sent again once it changes, after the app restarts, or an
  hour later.
  A link (symlink) in a memory folder is never followed, so an agent cannot
  point one at a file it may not read itself; skipped symlinks are logged once
  per run (`cli-memory.symlink-skipped`). The one exception is Claude Code's
  `memory` folder that is a link itself: the User allows it on her computer in
  Settings → Memory, which lists such folders (2026-12-24). An approval
  is the link's path together with the real folder it led to then
  (`cli_memory_allowed_links` in the computer's own database), and the notes
  are read from that real folder, so a link pointed elsewhere is not read
  until she allows it again. A note keeps the link's path as its file. Turned
  off, nothing more is read; the notes already on the server stay. A cloud
  machine has no such setting: its linked folders stay skipped.
- **QA:** `ACCORDAGENTS_CLI_MEMORY_HOME=<folder>` makes the desktop or machine
  read `<folder>/.claude` and `<folder>/.codex` instead, so a test instance
  reads a copy and not the User's own memory.
- **Known limits:** a machine that syncs before the computer has moved the
  notes to a new server can make a note the move then brings a second copy
  of; so can a device that never sent an entry before the move, for a note a
  member had moved or changed. A Claude Code folder name over 200 characters (the CLI
  shortens it with a hash of its own) and an `autoMemoryDirectory` the User
  set in Claude Code's settings are not followed; their memories are not
  read. A folder inside a project that is gone from disk is not found there,
  so its memory is sent as of no project (a note already in the project
  stays there, as the same entry). A chat whose project is a folder of projects
  (the User's `IdeaProjects`, one chat) takes the memory of every folder under
  it that no deeper project holds. A project the app knows under two folder names that both have
  memory files with the same file name gives the second its own note named
  after the device. A folder inside a project found on one device but gone
  from disk on another (sent as of no project there) is two names for one
  entry: when the notes have moved to another server, the second device can
  make a second note of it named after the device; so can a device that
  links to a new server before it knows the project of a note another
  device's entry fills there. A folder reached through a link (symlink) inside
  a project is not followed when looking for it. Two devices' notes of one
  entry filed apart before (the second named after its device) stay two
  notes when they come to say the same. A note imported once stays in the session-start list of
  members without search by meaning like any recently written note. A
  renamed entry is a new note; the old one stays until a member archives it.
  With search by meaning on, these notes are printed by OpenAI like every
  other note.

## Keeping it tidy without the User

- A write with the same title in the same kind and place is refused with the
  existing note, so members update instead of adding duplicates.
- A change names the version it is based on; a stale one is refused with the
  current version. A retried request (same `requestId`) changes nothing twice;
  a `requestId` belongs to one member in one chat on one device, and reusing it
  for a different change is refused.
- Kind, scope and field types are checked on every change, not only on create
  (tool schemas are not enforced before the server).
- Whoever merges or releases work says so on the board tasks it ships,
  whoever their assignee: merged or released with the version, lasting
  knowledge kept as an article first (the User, 2026-11-27: a release is
  usually done later by someone else; since 2026-12-03 on tasks, not status
  notes). The `release-beta` skill makes it a step of every release; its
  report names shipped work it could not find a task for.
- A note filed under another project with the same title as one there is
  refused without pointing at that note (the member cannot read or change
  it): it is told to give a more specific title or leave the change to a
  chat of that project.
- A write or archive whose answer did not come says which `requestId` to send
  again: a change that reached the server is then answered as done, not made
  twice (a moved note is no longer found by reading it).
- A status note still live (from before 2026-12-03, or moved in from another
  server) is archived by the server (swept at most every 10 minutes); a
  device not updated yet cannot write one (the server refuses the kind).
- A server keeps at most 2000 unarchived notes; past that a write is refused
  with a request to archive or merge.

## Known limits of v1

- A project is its folder path as the chat names it: a moved or renamed folder
  is another project. A role note follows the role id. A project a member
  files a note under must have a chat on the server.
- After a compaction (`/compact`, or a live CLI's own: Claude Code, Codex,
  Antigravity, Grok) the list goes in the next message only where the
  session got it in a message (the prompt fallback, `roleRuntime`
  `prompt-fallback`, an ACP session whose instructions were refused
  included): the launch instructions carry it past the CLI's compaction
  everywhere else. That mark is kept on the session (`memoryListDue`), so a
  restart or a move keeps it, and clears once a turn carrying the list reached
  the CLI with no compaction meanwhile. The list is not shown again in a fresh
  session the CLI starts silently when a resume fails; members are told to
  search memory when they start a task.
- Search reads the notes holding the first letters of any word asked,
  without an index; fine for hundreds of notes.
- `before` dates a member reply by when it started; a session's list and
  the notes picked for a message are not bound by it.

## Not in v1

Agreement between members on a note, any trace of memory in
the chat or on the phone, editing a note in Settings, notes of a deleted chat
being removed with it (they stay, shown under "deleted chat", until deleted in
Settings).
