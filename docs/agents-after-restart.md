# Agents after a restart

Members on this computer are child processes of the app: its end (the User
quits it, an update restarts it, it crashes) ends their turns. As the app
opens again it says who was at work and offers to have them go on (the User,
2026-12-27: "при открытии ему вылезает модалка, типа до рестарта работали вот
такие-то агенты, перезапустить? и возможность поставить галочку «запомнить
выбор»"; "мою модалку и это должна быть настройка в general settings").
Members that work through a restart, as Orca's do in its background process,
are a separate piece of work that is not started.

## What the User gets

- **A dialog, "Restart agents?"**: every member that was at work, by its
  provider's mark, its name (none for a chat's main session) and its chat.
  Restart has all of them go on; Don't restart leaves them stopped, and they
  are not offered again. Esc is Don't restart, this time only.
- **Remember my choice** saves the pressed button as Settings → General →
  Agents after a restart: Ask (default), Restart them, Leave them stopped.
- With Restart them nothing is asked. Work the app's end cut three times in a
  row is asked about all the same, so that work which crashes the app does not
  do so at every start.
- A quit the User cancels has already stopped the turns, so the same dialog
  (or her remembered choice) comes in the app that stayed open.

## Who is offered

What the app stored while it ran, not what a chat looks like afterwards
(`runs/workingMembers.ts`, the server's client state `chat.working-members`):
an update's restart and a crash run none of the quit's steps. Each member's
turns, running and waiting, are stored as they begin and end, with whether its
CLI took the message (`ActiveRuns.cliHas`), and so is background work that
outlives its turn. What the store holds at the start is what the last end cut;
it is kept there until it is decided on.

Not offered (`runs/cutTurns.ts`): a turn that ended by itself or by Stop; one
that waits for the User's answer to its question, which starts it; a request
that was answered another way or withdrawn; a follow-up the app wakes the
member for again by itself; work that was gone on with since; a member of an
archived chat; a member on a machine, which works while the app is closed.

## How a member goes on

`runs/cutMembers.ts`. The member keeps its CLI session.

- **It was at work**: one new turn for each request it was answering, so its
  requester gets the reply it waits for, and one for everything else. A hidden
  system line says its turn was cut and that it must check whether a change
  took effect before it makes it again (`goOnAfterRestartText`).
- **It had not been given a message yet**, one that waited in the queue or was
  written to a CLI that had not taken it: the message goes to it again as it
  was, so the User's show as waiting, with Send now and ×.
- **Only its background work ran**: a turn that says that work ended; the
  member decides whether it still needs it.

A member's turns start in the order the messages were sent, each once the one
before it is at work. A turn does not give the member, as chat it has not
seen, a message that comes to it next in a turn of its own (`givenNext`).

A requester resumed because the app's end cut its members' tasks is told that
they go on, or that the User is being asked, so that it does not redo their
work (`CutMembers.notesFor`). A task on the board that the app's end blocked
goes back to work as its member goes on (`hub/taskCards.ts`).
