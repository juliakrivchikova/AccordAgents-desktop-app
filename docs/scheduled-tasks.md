# Scheduled tasks

A scheduled task is a node or bash script the app runs on a schedule; it wakes
members by posting into existing chats. What a member can do with one is in
`src/main/appSkills/automations/SKILL.md`; the code is `ScriptService`
(`src/main/services/scripts.ts` and `scripts/`). Cards and the switch "Manage
scheduled tasks without asking" are in `docs/main-session.md`.

Decisions below are the User's of 2026-12-26 unless dated otherwise.

## Code

The member sends each file as text (`content`) or names a file it has
(`fromFile`), in the project folder or the temporary folder. The file is read
once, on the member's computer, as it proposes (`chat/tools/scriptFiles.ts`),
so the card shows, and the approval binds, exactly what was read.

## How often it may wake members

- The member that creates a task sets `maxWakeupsPerHour` for it. There is no
  default: without it nothing is created. Tasks from before keep theirs.
- A member at work takes a message into its running turn at once. What its CLI
  cannot take there waits, and goes out all together in one turn, from every
  task, in order and with the time of each (`docs/main-session.md`). So does
  what was posted while the member's computer or cloud machine was off.
- Messages over the limit wait for nobody. As soon as it allows, everything
  that waits for the same chat and members goes out as one message, in order,
  each with its time (`scripts/posts/heldMessages.ts`). A new message never
  overtakes them. Settings still offers Send now and Discard.

## Where it runs

- A task runs on the computer of the member that created it, and moves with
  that member. It runs in one place at a time.
- The desktop leads a move (`scriptMoves.ts`): it alone reaches every machine.
  Each step is written down first (`userData/script-moves.json`), so a restart
  goes on from there: the source stops the task and hands it over whole (code,
  keys, saved files up to 32 MB whose names the destination can keep, history,
  waiting messages), the destination
  keeps it switched aside, the chat gets one line, the destination starts it,
  the source deletes its copy. A step that fails is asked again; before the
  destination has all of it, a failure puts the task back to work at the source.
- Until both computers are connected the task goes on where it was, and
  Settings says where it moves. A run is never cut, and a change that waits for
  the User's answer is answered first.
- A machine's word is not the User's: a task that comes from a machine goes on
  running only with the code, chats, members and variables she approved on this
  computer (`noteApproved`), or when its member creates tasks without a card.
  Otherwise it arrives switched off, and the line in the chat says so; once the
  User switches it on in Settings, a second line lets it wake its members again.
- A machine with a switched-on task stays awake, a moved one too.

## Tasks on other computers

`app_scripts_list` shows a chat's tasks on all of the User's computers, and a
member switches one elsewhere off and on, runs it, deletes it and reads its
runs with the same tools and cards (`scriptHosts.ts`). Only a member on the
task's computer changes its code. A machine asks through the desktop
(`machine.chat-scripts.request`), sealed, through the User's server; the
desktop answers only about a chat that has a member on that machine, and only
about that chat's tasks. While the desktop is closed a machine's member sees
the tasks of its own machine, with a note saying so.

## Whom a task on a machine may wake

Any member of its chats, wherever it runs, as a task on the desktop does. The
server checks a machine's post that wakes a member elsewhere
(`machineTaskMayWake` in `src/hub/hubMachineScope/askRights.ts`): the task's
member must run on that machine, and may ask other members, or creates tasks
without a card, or the User approved the task's card naming whom it wakes, or
the desktop's own line about the move names them.
