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
| `06-locks` | The menu of selected text; a locked phrase, a locked section, a sent comment |
| `07-unlock-finger` | Removing a lock, after the question whether to: macOS asks for Touch ID |
| `08-what-changed` | The next version with its changes marked in the text; locked text is as it was |
| `09-lock-ask` | The agent asks to change locked text |
| `10-lock-restored` | Locked text changed around the app: put back, with the undone change shown |
| `11-attachments` | A picture in the text and the artifact's files, read and edited |
| `12-task-attach` | Attaching an artifact, beside the task's own "Add link" |
| `13-task-board` | A task with an artifact attached, exactly as a waiting task looks today: the artifact's open decisions are its cards |
| `14-phone` | Decisions on the phone |
| `15-tooltips` | What Comment and Lock do, on hover |
| `16-first-hint` | The hint in the first artifact the User opens, shown once |

## Positions the mockups take (not in the issue)

- Above the composer a paper is one line, 32px high as a folded card (the User, 2026-12-31): its name with the amber icon, how long it waits and "3 decisions needed", and a press opens it. Its questions have no cards there: they stand in the paper. Once something of the batch is on it, the line says "1 of 3 answered" and the comments. Comments on files have a line of their own, with a gray icon. Counters are plain text, without a background. One "Send all", small, stands on the lowest line that has something to send, and sends everything; the arrow beside it opens the list. The phone has the same line with "Open": answers are sent by the button in the paper.
- Picking an option puts the answer into the batch at once (the User, 2026-12-30); Send now sends that one alone. The button is always on the card and off until something is picked, as on the chat's question cards, so the card never grows. The count of open decisions falls when answers are sent, not when they are picked.
- The comment box names the member who gets the comment, chosen by the issue's suggested rule, and lets the User change it.
- A sent comment stays on its text as "Sent to ..." until the agent has done it, then goes away.
- A comment is a card with its phrase highlighted. Locked text has a grey background and a lock. The background stands clear of the text around it, a heading over it too (the User, 2026-12-31). A lock is on text only: a decision card never stands inside it (the User found that unclear, 2026-12-30), and a made decision is changed by the User alone.
- Comment and Lock say in a tooltip what they do (the User, 2026-12-30: «здесь должны быть тултипы с пояснениями и еще нужна один раз подсказка»). The hint comes once per installation, in the first artifact opened, and goes with Got it or with the first selected text. It lies over the bottom of the panel, so the text does not move. Both approved by the User on 2026-12-30.
- A new version opens with its changes marked in the text. It is compared with the last version the User had on screen: one counts once it stood there for ten seconds in the window she works in, so versions that came while she was away are compared together. The line over the text says it ("21 changes since v1"), and the version in it is a select: she compares with any earlier one until the next version comes. The versions she signed are marked there, so at the end of the work she sees what changed since the one she signed. A switch hides the marks and shows them again (the User, 2026-12-31). The two arrows at the left of that strip go back and forward through changes and open decisions; they stay in place, disabled, when there is nothing to go through.
- Sign stands beside Revise and Copy in every paper, whether or not the User was asked to sign it (the User, 2026-12-31). Unasked, her signature counts for the version she signed: the next one waits only for the members who were asked.
- A member the User asks for a review reads, besides its usual review, the papers of the work's task that she signed, and checks that nothing done contradicts them (the User, 2026-12-31). It is a line of the members' instructions, not a skill; with no task or no signed paper it adds nothing.
- To change locked text the agent asks about the words it wants to change, not about the whole locked text. The card stands right under the line (or the list item, or the table) that holds them and shows the old words and the new ones. Two places are two cards, each allowed or refused by itself (the User, 2026-12-31).
- Once the User allows a change, the app makes it: her server puts exactly the wording from the card in the place of the old one, in the same step that takes her answer. It is the paper's next version, by the member who asked; nothing else in the paper changes and the lock stays on the new text. The member is told the version and writes nothing (the User, 2027-01-01: «моё подтверждение этого действия должно автоматически приводить к тому, что оно выполняется»). It does not matter whether the member's computer or machine is on. Several changes allowed together are confirmed once and make one version, one per member who asked. Her yes is for the words on the card alone: when the member asked for other words before her answer came, or the change has no place any more, the paper stays as it is, the chat says so, and the member is told to ask again. A phone with an older version of the app, which cannot confirm such a card, is told to open the app again. A question to the User that stands beside locked text never goes with a piece of it.
- A version that touches locked text is refused with the exact words it touches, so the agent publishes the rest of its edit and asks only about those (the User, 2026-12-31).
- Setting a lock takes one press, no finger (the User, 2026-12-30: «убери палец при установке замка»). Pressing the lock asks "Unlock this text?" first (the User, 2026-12-31). Removing one and allowing a change are confirmed with Touch ID, or with the computer's password where there is none. From the phone a change is allowed with Face ID (the User, 2026-12-30): the same card, then the window of iOS. An answer that allows a change asks for the finger when it is sent. An agent with a terminal can still write to the database around the app. The app cannot prevent that, with or without a server of the User's own; it notices, puts the agreed text back and says so in the artifact and on its timeline entry. It cannot tell which program did it. When its own record of the agreed text was removed or replaced too, it takes the server's text for the agreed one and asks the User to check it; a program that wipes that record together with every trace of the lock is not noticed.
- Nothing new in a waiting task (the User, 2026-12-30: «карточки из артефакта просто попадают в задачу в существующий дизайн»): the open decisions of an attached artifact are the task's ordinary cards, and it stands in Blocked with "Waits for answer". The artifact itself is a row in the task's Links.

## What agents can do

Agents have tools for all of it (the User, 2026-12-30: «на все это агенты должны иметь инструменты»), the same for every CLI and on cloud machines. New names are proposals.

| For | Tool |
| --- | --- |
| Comments on files, diffs and artifacts | They come in the User's message, each with its place and quoted text. New `app_comment_list`: the ones still open for this member, also after a restart or a compaction. New `app_comment_done`: takes one off its text |
| Decision cards | `app_paper_create` and `app_paper_revise` place cards in the text, `app_paper_read` returns each with its state and answer. A card no longer needed goes with a new version |
| Locked text | `app_paper_read` marks it, `app_paper_revise` refuses a version that touches it and names the text. New `app_paper_request_change`: asks the User to change a piece of it, `oldText` to `newText`, with the reason; asking about the same piece again replaces the request, `withdraw` with its `requestId` takes it back while it has no answer. `app_paper_read` lists the requests with their state. Allowed, the app makes the change itself. There is no tool that sets or removes a lock |
| Pictures and files | New `app_paper_add_file` from a path, as `app_chat_send_message` takes them, and `app_paper_read_file` |
| Artifact on a task | `app_tasks_create`, `app_tasks_update` and `app_chat_delegate_task` attach one, `app_tasks_update` takes it off, `app_tasks_read` lists it. Its open cards then block the task by themselves, without `app_tasks_block` |
| A paper's text | `app_paper_revise` takes the pieces that change (`edits`, each an old piece and what comes in its place) or the whole new text. An old piece that is not there, or stands in several places, is refused with the reason. The answer does not repeat the text |
| What changed | `app_paper_diff`, as today |

The app's own instructions, which every user's agents get, say when to use one (the User, 2026-12-30: «если надо что-то согласовать с пользователем, зафиксировать решения, например план реализации задачи, hld, AC, то использовать papers, если пользователь явно не попросил иное, и подвязывать под задачу»): whatever has to be agreed with the User or kept as a decision, such as an implementation plan, an HLD or acceptance criteria, goes into a paper unless the User explicitly asked for something else, and the paper is attached to the task it belongs to. One short question stays an ordinary card in the chat.

## How they are drawn

`screens.cjs` drives a running isolated copy of the desktop app (see `docs/inspecting-the-desktop-app.md`) and adds only what is new, styled by `mock.css`; `phone.mjs` does the same over the built phone app (`node scripts/build-phone.mjs`). The copy needs a chat «Экспорт чата в файл» whose artifact holds `artifact.md`, and for `13` its task blocked with the two open questions (`HubTasks`, action `block`).

```
CDP=9471 OUT=<folder> ICON=<the app's icon.png> node docs/design/comments-and-decisions/screens.cjs [01 02 ...]
OUT=<folder> MENU=<folder>/menu.png node docs/design/comments-and-decisions/phone.mjs
```

The pictures themselves are not kept in the repository.
