# Comments, locked text and decisions: mockups

Mockups for [issue #49](https://github.com/juliakrivchikova/AccordAgents-desktop-app/issues/49) and for artifacts attached to tasks, which the User asked for in the chat (2026-12-30): «к таске должно быть можно приаттачить артефакт, тогда десиженс из артефакта отображаются в задаче». Approved by the User on 2026-12-30.

No separate notes; an earlier text of the issue had them: «думаю не нужны никакие отдельные заметки» (the User, 2026-12-30).

## Screens

| Picture | Shows |
| --- | --- |
| `01-file-comment` | A comment on lines 23-26 of an open file: who gets it, Send now or Add comment |
| `02-diff-comments` | A comment under a removed line, "+" on the hovered line, the batch above the composer |
| `03-artifact-decisions` | Decision cards under their text, a picture in the text, the mark on the timeline entry |
| `04-batch` | A comment on a phrase, picked answers, the open batch grouped by who gets what |
| `05-after-sending` | Her message, the new version, made decisions as lines in the artifact |
| `06-locks` | The menu of selected text; a locked phrase, a locked section, a sent comment. Lock is called "Approve & lock" now |
| `07-unlock-finger` | Removing a lock, after the question whether to: macOS asks for Touch ID |
| `08-what-changed` | The next version with its changes marked in the text; locked text is as it was |
| `09-lock-ask` | The agent asks to change locked text |
| `10-lock-restored` | Locked text changed around the app: put back, with the undone change shown |
| `11-attachments` | A picture in the text and the artifact's files, read and edited |
| `12-task-attach` | Attaching an artifact, beside the task's own "Add link" |
| `13-task-board` | A task with an artifact attached: it waits in Blocked. Its open decisions are one row since, not the cards of the picture (see below) |
| `14-phone` | Decisions on the phone |
| `15-tooltips` | What Comment and Lock (now "Approve & lock") do, on hover |
| `16-first-hint` | The hint in the first artifact the User opens, shown once |

## Positions the mockups take (not in the issue)

- Above the composer a paper is one line, 32px high as a folded card (the User, 2026-12-31): its name with the amber icon, how long it waits and "3 decisions needed", and a press opens it. Its questions have no cards there: they stand in the paper. Once something of the batch is on it, the line says "1 of 3 answered" and the comments. Comments on files and on replies have a line of their own, with a gray icon. Counters are plain text, without a background. One "Send all", small, stands on the lowest line that has something to send, and sends everything; the arrow beside it opens the list. The phone has the same line with "Open": answers are sent by the button in the paper.
- Picking an option puts the answer into the batch at once (the User, 2026-12-30); Send now sends that one alone. The button is always on the card and off until something is picked, as on the chat's question cards, so the card never grows. The count of open decisions falls when answers are sent, not when they are picked.
- The comment box names the member who gets the comment, chosen by the issue's suggested rule, and lets the User change it.
- A sent comment stays on its text as "Sent to ..." until the agent has done it, then goes away.
- A comment is a card with its phrase highlighted. Locked text has a grey background and a lock. The background stands clear of the text around it, a heading over it too (the User, 2026-12-31). A lock is on text only: a decision card never stands inside it (the User found that unclear, 2026-12-30), and a made decision is changed by the User alone.
- A reply in the chat is commented on as a paper is (the plan agreed with the User, scenario 25): a selected piece of a member's reply shows the same Comment button over it, the comment stands under its words, waits in the line of the comments on files, and goes by Send now or Send all to the member who wrote the reply, or to another she picks. What a member wrote during its turn and its final text both take comments. A reply that is still written takes none, nor do the User's own messages, and there are none from the phone. The chat does not follow its end while she writes in a box that stands in it, nor runs to it afterwards when more came below meanwhile; a box that comes back as she scrolls takes no focus. In the classic view a comment on a reply in a thread goes to that thread, and so does the answer.
- A picture takes a comment whole, in a paper and in a member's reply (the same plan, scenario 23): under the pointer it shows the Comment button on itself. The member is told which picture it is and the call that opens it. In a paper the comment stands where the picture does in the text; under several pictures of a reply each comment says the name of its picture.
- Locking text is approving it: the button is "Approve & lock" (the User, 2026-12-31). The strip over the text says how much of it she approved, "41% approved" with a green ring, beside "3 decisions needed"; the phone says it too. All the text counts but pictures and questions; what she unlocks or an agent adds lowers it. Nothing is said at 0%, 100% is said only when everything is locked, and the percent has nothing to do with signatures. Where the panel is narrow, "2 changes since v1" goes to a second line.
- Comment and Approve & lock say in a tooltip what they do (the User, 2026-12-30: «здесь должны быть тултипы с пояснениями и еще нужна один раз подсказка»). The hint comes once per installation, in the first artifact opened, and goes with Got it or with the first selected text. It lies over the bottom of the panel, so the text does not move. Both approved by the User on 2026-12-30.
- A new version opens with its changes marked in the text. It is compared with the last version the User had on screen: one counts once it stood there for ten seconds in the window she works in, so versions that came while she was away are compared together. The line over the text says it ("21 changes since v1"), and the version in it is a select: she compares with any earlier one until the next version comes. The versions she signed are marked there, so at the end of the work she sees what changed since the one she signed. A switch hides the marks and shows them again (the User, 2026-12-31), and does nothing else: which version is compared, now or next, does not depend on it, and the next version comes with its marks on. The two arrows at the left of that strip go back and forward through changes and open decisions; they stay in place, disabled, when there is nothing to go through.
- Sign stands beside Revise and Copy in every paper, whether or not the User was asked to sign it (the User, 2026-12-31). Unasked, her signature counts for the version she signed: the next one waits only for the members who were asked.
- A member the User asks for a review reads, besides its usual review, the papers of the work's task that she signed, and checks that nothing done contradicts them (the User, 2026-12-31). It is a line of the members' instructions, not a skill; with no task or no signed paper it adds nothing.
- To change locked text the agent asks with a decision card that holds the new wording. Allowing it lets this one change through, and the lock stays.
- Setting a lock takes one press, no finger (the User, 2026-12-30: «убери палец при установке замка»). Pressing the lock asks "Unlock this text?" first (the User, 2026-12-31). Unlock in the menu of selected text asks the same and unlocks only what is selected: what stands before and after stays locked, and the text, the version and the signatures are as they were. Locked again, it is one lock with the text around it. A selection with both locked and open text has both buttons. Removing one and allowing a change are confirmed with Touch ID, or with the computer's password where there is none. From the phone a change is allowed with Face ID (the User, 2026-12-30): the same card, then the window of iOS. An answer that allows a change asks for the finger when it is sent. An agent with a terminal can still write to the database around the app. The app cannot prevent that, with or without a server of the User's own; it notices, puts the agreed text back and says so in the artifact and on its timeline entry. It cannot tell which program did it. When its own record of the agreed text was removed or replaced too, it takes the server's text for the agreed one and asks the User to check it; a program that wipes that record together with every trace of the lock is not noticed.
- On a task a paper that asks is one row, the same as above the composer in the chat: its name with the amber icon and "3 decisions needed" (issue #49; before it each open decision was a card there). It stands in the task's amber box, whose title says how long the task waits, so the row does not. Pressing it opens the chat with the paper beside it, also from the board's own window and when the paper is another chat's. Several papers are several rows. A request to change locked text is counted in the same row. Neither it nor a question of a paper has a card or a line of its own on the task, in the chat or on the phone, waiting or answered ("the questions are not repeated in the chat as cards", the User in issue #49, confirmed 2027-01-01): the paper, the task's history and her message with the answers keep them. That message stands in the paper's chat, so the chat of a task with a paper of another chat shows none of it; an answer given on the card itself (an app older than the row, or a phone that does not know the paper's chat) has no message. What she has sent leaves the row at once; when everything is answered and sent, the row goes, the task leaves Blocked, and the agent is started once, with all the answers. The task's card on the board says the same words: "Meeting plan: 3 decisions needed". Questions that stand in no paper stay cards. The paper itself is a row in the task's Links.
- The phone shows that row above the composer of the task's chat, and in its list of chats, and opens the paper in the chat it was written in. Where a phone does not know that chat (it is paired for a single one), the questions stay cards, answered there.

## What agents can do

Agents have tools for all of it (the User, 2026-12-30: «на все это агенты должны иметь инструменты»), the same for every CLI and on cloud machines. New names are proposals.

| For | Tool |
| --- | --- |
| Comments on files, diffs, artifacts, replies and pictures | They come in the User's message, each with its place and quoted text; a picture comes by name, with the call that opens it (`app_artifact_read_file`, `app_chat_read_attachment`). New `app_comment_list`: the ones still open for this member, also after a restart or a compaction. New `app_comment_done`: takes one off its text |
| Decision cards | `app_artifact_create` and `app_artifact_revise` place cards in the text, `app_artifact_read` returns each with its state and answer. A card no longer needed goes with a new version |
| Locked text | `app_artifact_read` marks it, `app_artifact_revise` refuses a version that touches it and names the text. New `app_artifact_request_change`: asks the User, with the new wording and the reason; asking again replaces the wording, `withdraw` takes back a request without an answer. When the User unlocks that text, or a part of it, the request goes with the lock and the server tells the agent at once, in its running turn where its CLI takes a message there: it edits the open text itself and asks anew for what is still locked. Allowed, exactly that wording goes through once. There is no tool that sets or removes a lock |
| Pictures and files | New `app_artifact_add_file` from a path, as `app_chat_send_message` takes them, and `app_artifact_read_file` |
| Artifact on a task | `app_tasks_create`, `app_tasks_update` and `app_chat_delegate_task` attach one, `app_tasks_update` takes it off, `app_tasks_read` lists it. Its open cards then block the task by themselves, without `app_tasks_block` |
| What changed | `app_artifact_diff`, as today |

The app's own instructions, which every user's agents get, say when to use one (the User, 2026-12-30: «если надо что-то согласовать с пользователем, зафиксировать решения, например план реализации задачи, hld, AC, то использовать papers, если пользователь явно не попросил иное, и подвязывать под задачу»): whatever has to be agreed with the User or kept as a decision, such as an implementation plan, an HLD or acceptance criteria, goes into a paper unless the User explicitly asked for something else, and the paper is attached to the task it belongs to. One short question stays an ordinary card in the chat.

## How they are drawn

`screens.cjs` drives a running isolated copy of the desktop app (see `docs/inspecting-the-desktop-app.md`) and adds only what is new, styled by `mock.css`; `phone.mjs` does the same over the built phone app (`node scripts/build-phone.mjs`). The copy needs a chat «Экспорт чата в файл» whose artifact holds `artifact.md`, and for `13` its task blocked with the two open questions (`HubTasks`, action `block`).

```
CDP=9471 OUT=<folder> ICON=<the app's icon.png> node docs/design/comments-and-decisions/screens.cjs [01 02 ...]
OUT=<folder> MENU=<folder>/menu.png node docs/design/comments-and-decisions/phone.mjs
```

The pictures themselves are not kept in the repository.
