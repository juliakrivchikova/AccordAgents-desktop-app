# Main session and the sessions view

Decided by the User on 2026-11-20 in chat (design artifact "Главная сессия
вместо Ассистента: предложение по образцу T3 Code", v8, answers recorded
verbatim there). Modelled on T3 Code (`~/reference/t3code`,
`docs/orchestration-v2/orchestrator-mcp-server.md`).

## What the User gets

- **Every new chat has one main session** instead of the Chat Assistant: an
  ordinary member on the User's CLI (Claude Code, Codex or Antigravity) with
  ordinary rights. It does ordinary work itself, as the CLI would. Every
  message without an @addressee on the main timeline goes to it.
- **It does the User's work itself and starts members the way Claude Desktop
  starts other sessions** (the User, 2026-12-03: "правила как в клоде"; the
  source is Claude Desktop's system prompt, "Starting other sessions", and its
  `start_session` / `hand_off_to_session` tools). Quick things stay in the main
  session. A member is a task of its own: it outlives the turn, starts from a
  short brief, may be followed or reviewed apart, and ends in its own result (a
  branch, a PR, a report); pieces of the task at hand (a wide search, parts of
  one change, tests, review, a demo) run in the main session or in its CLI's own
  subagents. Who decides:
  - the User asked in words for a member, a provider or model, a review by
    another member, or to start that piece now: it starts at once;
  - after a task of its own was finished, she named a new one that does not
    continue it: a question card asks "a new member, or do it here"
    (Desktop's "offer"); her first task in the chat, a correction, a
    follow-up, the next iteration and anything unclear are done here without
    asking;
  - work the main session noticed itself: proposed on a question card (at most
    three per turn, none twice), started only on her yes (Desktop's
    "own_initiative").
  There is no card of its own for this (the User, 2026-12-03: "отдельную
  карточку не нужно"): it is the question card she already answers (the CLI's
  own question tool, or `app_chat_ask_user`); one thing it suggests doing next
  is that tool's proposal card, with buttons (the User, 2026-12-26). As in
  Desktop, the fix for what
  the main session just diagnosed stays with it; a new message about something
  else mid-task hands the task off to a member first (a fork or clean by the
  same rule as any task; its brief carries what was found so far, and nothing
  is committed she did not ask for) — the one member started without her
  asking; after an accepted plan with
  independent steps one card asks which go to members; `fork` or `clean` is the
  main session's call; two writers never share files; follow-ups go to the
  member with the context; a member's report is not proof. Desktop's rule that
  a session merges other sessions' branches only on the user's word is left
  out of the role (the User, 2026-12-03). What a member can use (a browser,
  a tool, an MCP server): `tools` in `app_chat_get_participant_activity`,
  asked with the member named, lists what its CLI reported, with each server's `status` (connected/ready
  means available, failed/needs-auth is not ready); what it does
  not list proves nothing (a Codex member reaches Chrome through its
  `node_repl` server, whose tool is named `js`, only where ChatGPT.app set
  that server up; Antigravity and Grok report nothing).
  The main session never tells her or writes in a brief that a member cannot
  do something unless the member itself said so when asked, and says "not
  checked" instead (the User, 2026-12-04: a main session briefed a Codex
  member that it could not open her browser, which its CLI could). Text:
  `DEFAULT_MAIN_SESSION_INSTRUCTIONS`.
- **This chat's agreements come first in it** (the User, 2026-12-03: "любые
  договоренности с пользователем фиксируются в runbook со скоупом этого
  конкретного чата и имеют приоритет"). How a chat works (who does its work,
  when members come in, how the main session reports) is agreed in that chat
  and saved at once as a runbook with scope `chat` (an agreement is a rule
  she sets for the chat from now on; an instruction for the moment is carried
  out and saved nowhere, the User, 2026-12-06); in that chat it takes
  priority over any other instructions, the role's rules and other notes
  included. An agreement about
  another chat is not a rule in this one, while her general preferences
  (project and global notes) hold in every chat unless this chat's agreement
  says otherwise. Nothing new carries them: they are in the members' list of
  notes like any note, and a member opens one with `app_memory_read`; runbook
  bodies are never added to a prompt automatically (the User, 2026-12-03).
- **It creates members itself, without a card** (once the User asked for a
  member or agreed to one in that chat, or for the hand-off when she changes
  the subject mid-task; another place, or her Manage members "ask", is her
  card's, below), and gives them a task in the
  same call (`app_chat_delegate_task`): a clean session that gets only the
  task, or a **fork** of the main session's own CLI session (Claude
  `--resume <id> --fork-session`, Codex app-server `thread/fork`,
  Antigravity ACP `session/fork`). Grok and Antigravity on a Gemini API key
  (print mode) have no fork, and a fork cannot cross providers or devices:
  the tool refuses it and the main session starts a clean member with a full
  brief instead.
  The answer says what the member runs on, by the launch's own rules: its
  CLI, the model and effort it is launched with (none: the CLI's own; Codex's
  Plan mode takes Codex's own effort, Grok is not sent an effort its model
  does not offer, and when Grok's own model list does not say which efforts
  the model takes, or the member runs on a machine whose Grok this device
  does not see, the answer marks the effort unverified; a member on an
  added provider runs the vendor's default model), what was saved for it
  (`requested`), and its mode.
- **It adds a member without a task when the User asks for one with no work
  named** (the User, 2026-12-18: "я хочу чтобы агент просто без разговоров
  добавлял их по моей просьбе", replacing "a new member comes in with a task"
  of 2026-12-06, after a main session refused "добавь астру" until she named
  a task). `app_chat_delegate_task` without `task`: the member is added the
  same way (same rights, provider, model and machine rules), nothing is sent
  to it, nothing runs and nothing goes on the board; it waits until she writes
  to it in its session or the main session gives it work. Anything that
  belongs to a task (`assignee`, `taskId`, `type`, `priority`, `description`,
  `checklist`) without `task` is refused as a task left out by mistake, and so
  is a fork, which copies the conversation only for a task given now.
- **A main session starts new chats** with `app_chat_create` (2026-12-23), under
  the same Manage members setting and the same card as a new member, and any
  member writes to members of the project's other chats:
  `docs/cross-chat-messages.md`.
- **A new member runs where the main session runs** (the User, 2026-12-20:
  «инструкции должны говорить, что надо выбирать свою же unless нет веской
  причины делать по другому, если все же решение создать на другой - это
  всегда через аппрув пользователя»). `app_chat_delegate_task` takes an
  optional `place`: `"computer"` (her computer) or one of her machines by its
  name in Settings → Machines (its id works too); an unknown name is refused
  with the places it knows (`namedOtherPlace`). Left out, or naming the main
  session's own place, nothing changes. Another place is never added
  silently: the call answers `pending_user_approval` and raises the card every
  member addition shows ("Asks to add a member" on the computer: the new
  member's composer chips, model with its effort, permission mode and where it
  runs, changed on the card with the same menus, nothing else, no role and no
  form, the User's mockup of 2026-12-22, `ChatAppToolMemberAddition`; on the
  phone its summary), whose summary says where the member would run and whose
  line under the chips says it is not where the main session runs, from the
  card's own Runs on choice (`Delegation.askForMember`); the task
  waits with the card (`ChatParticipantChangeRequest.delegation`). Approved,
  the member is added there, its task goes on the board and to it as to a
  member already in the chat (`Delegation.giveApprovedTask`), and its reply
  comes back to the main session; declined, nothing is added or put on the
  board, the chat says so in a line, and the main session is not woken (as a
  CLI stops after a denial and waits for the user). The same card holds every
  new member while the main session's Manage members is "ask" (before, the
  tool refused and pointed at a tool that cannot add members in this chat). A
  member that waits for the card starts clean, under a name no other waiting
  card has. Once she approved it, a member that cannot be added, or a task
  that cannot be given, is told to the main session in the thread that asked
  (`Delegation.tellMain`), so it does not wait for a reply. The place is the
  app's own or hers: the card's place as raised, or the one she chose on it,
  and her card's mode stands too, Full Access included (`withHerCardChoices`);
  no member's tool input places a member (`rosterRequests.ts` drops it). The
  chat's line on her approval says where it runs, so the main session knows
  when she moved it.
  The place's CLIs are checked before any card, wherever the main session
  runs: the computer publishes its places, each with its ready CLIs (its own,
  and those each machine reported), in the settings document of every machine
  whose owner chose what it gets, through her server (`MemberPlace`, `places`,
  `Delegation.memberPlaces`), as stale as a machine's own report.
  A main session on an added provider keeps its CLI's members on that
  provider, which runs on her computer only: such a member is refused for a
  machine at once (`provider_unavailable`), before any card, with the agents
  ready there. With a model of its own (Settings or the chat) the CLI runs on
  the machine's own sign-in, so the card is raised as for any other. A card for
  a member on a machine offers no added provider in its form. No member is
  created with both (`ChatCreation.validateParticipants`), a saved member's
  preset does not bring the provider to one that is on a machine, and a member
  that has both from before is not forked to a new chat.
  Her server holds a machine to it: in a chat with a main session a member a
  machine adds without a card runs on that machine (`additionAllowed` in
  `src/hub/hubMachineScope/memberChanges.ts`); one elsewhere needs her
  approval of that very addition, at the place she approved.
- Work with another provider goes through AccordAgents. The main session
  delegates one task to each reviewer the User asked for so the User can follow each
  review in the right panel. A review skill supplies the brief and criteria.
  The provider runs as a chat member, including when the skill describes a
  standalone CLI invocation. An unavailable reviewer is reported in the chat.
- **It gives tasks only to the chat's agents** (the User, 2026-11-26;
  `src/shared/subagentProviders.ts`). The side panel's Agents list the CLIs it
  may use, each with a model and an effort: every CLI that is ready (installed,
  signed in, on in Settings) is there from the start, with no Add step, on its
  model and effort from Settings → General → Agents (the CLI's own when none is
  set there). A chat may take a CLI out, bring it back (the
  panel's + shows only then) or give it a model and effort of its own, for that
  chat only; a value set in the chat wins over Settings', which wins over the
  CLI's own. There is no project scope: the projects' lists of the first
  version (`subagentProvidersByProject`) are no longer read. Ready is counted
  where the main session's members run (`src/shared/subagentReadiness.ts`): for
  a main session here, the CLIs ready here, its own CLI included when it runs
  through an added provider with a key and neither Settings nor the chat names
  a model for it (a named model runs on the CLI's own sign-in, which then has
  to be ready: until it is, the panel keeps the row, marked "Needs sign-in",
  so its model can be reset there, and nothing gives it a task: not a
  delegation, the main session's roster, the row's + or an Accord; a model from
  Settings is taken off in Settings); for one on a machine, on that machine
  when it gives a task, and the CLIs the machine said it has installed for the
  panel and an Accord started here; a Cloud run main session's list leaves out
  Antigravity. An agent's model and effort come, in this order (the User,
  2026-11-27, through the main session): (1) the chat's own change in its
  panel; (2) Settings → General → Agents for that CLI; (3) when General has
  nothing for it and it is the main session's own CLI, the main session's
  model and effort; (4) otherwise the CLI's own. So while General is empty
  nothing changes, and a value set in General wins over the main session's.
  An effort set alone (in the panel or General) goes with the CLI's own model,
  which it was chosen for; the main session's effort goes only with its own
  model (`Delegation.newMemberInput`, the panel's `SubagentValues`).
  Each listed CLI's row has its own + ("New … member", the User,
  2026-12-18): it adds a member on that CLI at once, on the model and effort
  the main session's task would give it, with no task and nothing asked; the
  row opens on it and it waits for the User or the main session
  (`Delegation.addAgentMemberByUser`, `addChatParticipant` with `agent`).
  A task without a provider goes to the
  main session's own CLI when it is in the list, else to the first one; a CLI
  the chat took out is refused (`provider_not_in_chat`), one that is not ready
  `provider_unavailable`. A change applies to new tasks; members already at
  work keep their own model and effort.
- **The main session is woken only by its own tasks** (the User,
  2026-11-21): when the tasks it gave end. A member's turn that is not its
  task (the User's message in that member's session, a scheduled task's
  wake-up) does not wake it; it reads those messages on its next turn.
- **The tasks of one turn come back as one turn.** The main session is
  resumed once for all the tasks it gave in one turn: when that turn is over
  and every one of them has ended (answered, failed or stopped), with every
  answer in that one resume (the User saw it resumed once per member and
  said so). A task given after its turn ended comes back on its own.
- **One reply wakes a requester once** (the User, 2026-12-26), whoever asks.
  When one reply answers several requests of the same member (they went out
  together, or one was delivered into the turn an earlier one started), the
  requester is resumed once, with the reply and the list of the requests it
  ends (`RequesterResumes`, `requests/sharedReplies.ts`): the resume waits up
  to 5 seconds for the others that end with that reply, and while the turn
  that asked still runs. A request answered by another reply resumes it on
  its own.
- **A wake-up with nothing new for the User ends without a message** (the
  User, 2026-12-26). When only the app or a scheduled task woke the main
  session (a member's answer, follow-up, waiting card, cards that block its
  task or board event, a post from another chat), its prompt says how to end
  silently: write exactly `[[nothing new]]` (`src/shared/nothingNew.ts`),
  after checking the result.
  A result, a failure or a decision the User is needed for is always written;
  a question that already stands as a card is not repeated in the chat. The
  marker works on every provider: the app takes the words out of the reply,
  while it streams too, and marks the reply `nothingNew`. A turn that answers
  the User's own words (a running one that such a wake-up joins included) or a
  member's request is not told the marker (`answerOwedTo`,
  `turns/nothingNewTurns.ts`). Ended with the marker alone, a member's request
  fails and comes back to the requester unanswered. The turn that goes on
  after the main session's own compaction and a reply its CLI starts itself are
  not told the marker, but may end with it.
- **A turn on the User's own message that ends without a word is no failure**
  (the User, 2026-12-29), whichever member she wrote to: with the marker alone
  or an empty answer, its reply is marked `nothingNew` and shows only "Worked
  for …", with no text, warning or push, as Claude Code's terminal shows only
  the turn's time. A turn whose CLI failed is still a failure, and one that
  posted something while it ran keeps its posts as news. A chat without a main
  session keeps its unread rule (below). Replies saved before this keep the
  failure text they were saved with.
- **What is news** (`isReplyNews`): in a chat with a main session a member's
  request to another and the answer to it are none, since the requester reports
  them, and neither is a reply marked `nothingNew`. What is no news sends no push and turns no
  chat unread, on the desktop or the phone; a silent reply does not move the
  chat up the list either. A waiting card is news, as before. Chats without a
  main session keep their rule.
- **A member never gets broader rights than the main session** (repo, edits,
  web, shell and its rules, mode, member requests, member management).
- **No limit** on how many members run at once; every member is listed in
  the side panel and each is stopped from its own row (no Stop all, as in
  T3 Code; the User, 2026-11-22).
- **Members ask the main session, not the User.** It answers from what it
  knows of the User's intent and asks the User only when it cannot.
  Approvals of members' commands still reach the User on the main timeline.
- **Only the main session can start an Accord** (`app_chat_start_accord`); a
  member that needs one asks the main session. The User still can, as today.
  Its subject is the Accord's matter: the User's question in her own words,
  verbatim and untranslated, when she asked one; when her message is an
  instruction to the main session ("update the plan and make a new accord"),
  what is being agreed, named plainly ("the plan"), never the instruction
  itself. At most one line may say where the context is (this chat, an
  artifact link): no retelling, requirements or instructions of its own (the
  User, 2026-12-19, 2026-12-22). The Accord's document holds the thing agreed
  itself, whole (a plan: the whole plan), never that another document or
  another Accord's version is right; to update a document an Accord already
  produced, the main session revises it and collects new signatures, or starts
  a new Accord whose new document holds the whole updated text (the User,
  2026-12-22).
  Settings → General → New chats → **Any agent can start an Accord** (off
  unless she turns it on; the User, 2026-11-26: one switch, as for
  compaction) gives every member of every chat the tool, whatever its role
  (`appToolCapabilitiesForRolePolicy`), read when each turn starts and again
  when the tool is called (`ChatAccord.accordFromAnySession`), on this
  computer and on a cloud machine alike (the setting travels with the
  settings the computer publishes for its machines). Its launch is written as
  its message, as the main session's is, and its facilitator's leave to ask
  the members is never more than its own as it runs now (a member the main
  session added: held to the main session's); the launch tells the
  facilitator which leave it has. The switch goes to the User's server with
  her member rules (`HubMemberRules.accordFromAnySession`): the server
  accepts that leave from such a launch on the same terms (`accordNaming`),
  and a machine's request for the facilitator's turn on a launch its member
  wrote with the tool runs it as the app runs it, at once
  (`launchesFacilitator`; the main session's launch too, whatever its own
  right to ask). With it on, any member that has the tool is refused an ad
  hoc draft collection as the main session is, below. Turning it on or off
  changes members' tools, so each member's CLI process starts afresh on its
  next turn, as for any change of its tools.
  When she does, each CLI of the Agents list with no member here yet counts
  as a candidate (the User, 2026-11-26; `src/shared/accordCandidates.ts`):
  Start Accord lists it as "New agent", and starting the Accord makes its
  member first, as the main session's member for a task that names only that
  CLI (its model and effort from the list, held to the main session,
  `Delegation.addAccordMembers`), then the Accord runs as with any member.
  With fewer than two candidates, the sessions view's Accord button opens the
  side panel on its Agents list with Add open and the line "Accord needs at
  least one more agent. Add one here." when the chat took a ready CLI out, else
  the line "Accord needs at least one more agent. Set up another CLI in
  Settings." with Set up; the classic view keeps its disabled button and "Add
  at least two members to start Accord."
  **An Accord looks the same whoever starts it** (the User, 2026-11-26): the
  main session never runs the accord skill ad hoc, which would leave no card
  and every step as a note of its own. A draft collection is filed under the
  launch its turn runs for, else under the chat's newest launch when the
  member leads it, it is open (not folded) and has no document yet (her
  message joined the running step and took the turn's tools along; the
  launch's turn was stopped and she said to go on). With no such launch the
  main session's collection is refused (`accord_not_launched`,
  `ChatAccord.accordCollectionOrigin`, on this computer and on a cloud
  machine alike) and it is pointed at `app_chat_start_accord`; when it leads
  the Accord itself, the tool's answer tells it to end the turn, and its
  Accord turn starts from the launch, as from the User's Accord button.
- **In the sessions view an @handle in a member's reply starts nobody**
  (the User, 2026-11-22), as a mention in text wakes nobody in Claude Code:
  no turn, no task row, whoever wrote it (the main session included) and
  wherever it runs (`InferredRequests.createImplicitParticipantRequestApproval`,
  the same code on this computer and on a cloud machine). Its posts
  (`app_chat_send_message`) are the same; a main session's "@x /accord"
  starts no Accord and no warning. Members are asked with
  `app_chat_request_participants` or `app_chat_delegate_task` (a member's
  answer to such a task goes back to the main session), an Accord with
  `app_chat_start_accord`; what the User writes to a member (its session's
  composer) still reaches it. The member prompt says so instead of "an
  @handle is a request". The User's server holds to it too: it refuses a new
  turn for a request inferred from a reply in a sessions-view chat (a cloud
  machine on an older program), and gives a facilitator leave to ask only
  from the main session's `app_chat_start_accord` launch, not from an
  "@x /accord" in its reply. The classic view of the same chat keeps reading
  such a mention as a request, as before.
- **Several requests in one turn** (2026-11-29): a turn may call
  `app_chat_request_participants` again while its earlier requests are still
  waiting, as Claude Code's main agent starts several agents in one turn. Each
  call is a request of its own: its own runner, approval card and resume of
  the requester with its own replies (one resume per request, never one for
  all, never two for one). Only the per-turn count (4 calls) and the chat's
  rate limit hold (`participantRequestLimitError`). After a restart, the
  requester's resume with the answers to another request of the same asking
  turn (and what that resume asked in turn), and another request message of
  that turn, do not count as it going on (`RequestRecovery.siblingResumeTurns`):
  a request a restart left unanswered still resumes it. The same code runs on
  this computer and on a cloud machine.
- **A request can reach a busy member now** (the User, 2026-11-27):
  `app_chat_request_participants` with `deliver: "now"` (for every target,
  or on one request: members put it there) gives it to the member at once, the way its CLI takes a message typed mid-turn, and the
  reply still goes back to the requester. It joins the member's running work
  and nothing is cut, as the User's own Send now does (the User, 2026-12-02;
  `docs/parity-requirements.md`, "A plain send waits for the turn; Send now
  joins it"). A Claude Code member gets it in its live CLI (TurnQueue
  `live`), whose queue hands it to the running step at its next tool result
  (not the CLI's `interrupt` with `send_now`, which may end the step). A Codex member's
  running turn is steered with it (`turn/steer`, Enter mid-turn in its CLI):
  the reply so far ends as a turn that goes on and the rest of the turn is the
  request's reply, split as Claude's is (`AppServerTurns.steer`, handed over
  as Codex's answer is read); while the turn waits on an approval card it is
  not steered: the card is answered Cancel ("No, and tell Codex what to do
  differently", which ends its turn) and the request runs right after (the
  Cancel of an MCP tool's call leaves the turn running, and the request is
  steered into it then: `WarmAgentEntry.turnFreed`); when
  Codex cannot take it (it refuses, or the turn runs on a process with other
  settings) its running turn is cut and the request runs at once (the User,
  2026-12-02: Send now always takes effect). A Codex member's messages go to
  it in the order sent (`PromptContext.openMessageWriteGate`): one joins a
  turn only once that turn's prompt is in Codex, and a start that hangs is
  cut after the Send now deadline (`RunCancel.cutIfPromptStalls`); the same
  holds for Antigravity over ACP and Grok.
  An Antigravity member over ACP (agy's own sign-in) takes it into its running
  turn the way agy's own send-now does (alt+m, Send Now, the Send Immediately
  setting: "your message joins the current turn and the agent reads it after
  its current step"): the request goes to its live `agy acp` as a second
  `session/prompt`, agy ends the running prompt at once (`end_turn`) while a
  running command goes on, and the new prompt reads its result and goes on
  with the work. The reply so far ends as a turn that goes on and the rest is
  the request's reply (`AcpAgentProcess.steer`, probed on agy 1.5.22,
  2026-12-02). agy refuses a message while its turn waits on a card ("the
  running prompt is waiting for a permission or question answer"): the card is
  answered Deny for the request (agy's Deny ends that turn) and the request runs
  right after it; so does a second message while the first is still on its way
  into the turn, and one agy holds and refuses later. A Stop of the turn the
  request was joining ends the request with it (a stop: the process stays); a
  Stop of the request while agy still holds it ends it at once, and agy's work
  on it is cancelled as it goes on to it. A process that must be replaced (its
  turn found the app's tools missing, or it became unusable) is closed only once
  a reply taken into its turn has ended, for Codex too
  (`WarmAgents.retireWarmAgent`). A Grok Build member takes it into its running turn the way Send now in Grok's
  agents window does ("delivered at the next tool call", the turn not cut):
  `_x.ai/interject` with the request's text and pictures, which Grok answers
  `queued` at once and reads at the turn's next tool result, or after the reply
  it is writing, in the same turn (`GrokAcpProcess.sendIntoTurn`, probed on
  grok 1.0.98, 2026-12-02). The reply so far ends there as a turn that goes on
  and the rest is the request's reply, handed over as Grok's answer is read;
  a turn that ended just as it was sent has Grok run the request as a prompt
  of its own (`interject-fallback-…`), which ends with its
  `_x.ai/session/prompt_complete`. While the turn waits on a card the request
  runs right after it, as for agy.
  Whatever the CLI, a card of its running turn is answered first with the
  CLI's "No, and tell it what to do differently" for the request
  (`MainApprovals.declineCardsForDeliverNow`, by the member's device through
  the User's server, where the first answer counts, so her answer given
  first stands; the server takes this No from the device that raised the
  card, only as No and only for a request; a card not on her server yet is
  answered on the device; Claude Code is told its own "STOP what you are
  doing and wait for the user", and the request is the next thing it reads):
  nothing a member does waits on the
  User by design (the User, 2026-11-30, who rejected the earlier "waits for
  her answer", decided without her on 2026-11-27). The card says it was
  declined by the main session for its request. Only a request the
  main session wrote delivers now (the server vouches for who wrote it). A
  member whose CLI cannot take the message into its running turn (it refuses
  it, or the turn runs on a process with other settings; always Antigravity
  on a Gemini API key, which runs a process per turn) has its running turn
  cut as Send now cuts it there (it keeps what it wrote and its run settles)
  and goes on with the request at once in the same session (`next`): Send now
  always takes effect (the User, 2026-12-02). Either way nothing is stopped
  for the User or for a request the earlier turn answered, as in the CLI,
  where a message typed mid-turn stops nothing (the User, 2026-12-02): the
  reply of a message delivered now names the runs it went on from
  (`ChatMessageMetadata.continuesRunIds`), a request whose reply ended as a
  turn that goes on waits for the reply that ends that turn and is answered
  with it (`requests/joinedTurns.ts`), and the sessions view shows the
  earlier part as done, not stopped. Only when nothing goes on from it does
  the request end interrupted. A turn whose prompt
  has not reached its CLI yet (still preparing, or its CLI still starting) is
  cut as the prompt goes, never before (`RunCancel.cutForMessageTakenNow`,
  told by each CLI's runner through `onPromptSent`): an interrupt in the
  member's own CLI never takes back a message it was not given, and a cut
  before it left the member without it. A start that hangs is cut after 30 s
  all the same, so the request is not held behind it. A one-shot CLI has its
  prompt from its first output (Claude Code) or its transcript's first step
  (agy print mode); a retry of the turn sends it again. The same holds for
  Send now. Either way the
  request goes before the work already waiting for the member, which runs
  after it; a compaction, restart or move of the member runs first (its own
  compaction asked after the request too, when the request has not begun). A
  request delivered while the member compacts its own context runs right after
  the compaction, before the turn the member goes on in; once that turn runs,
  it takes a request as any running turn does. While the compaction still
  waits for the turn that asked for it (a member that works on although it was
  told to end), a member whose CLI takes a message mid-turn (Claude Code,
  Codex, Antigravity over ACP, Grok) takes the request into that turn as into any running turn, and the
  User's own message to a Claude Code member goes there too: the compaction
  begins once nothing of the member runs, and the member shows as working,
  not compacting, until then. A member
  on a machine gets the same there (its device orders its turns). The tool's
  result says per target which way it went (`delivery`: `started`,
  `into-running-turn`, `interrupted-and-restarted`, `after-operation`).
- **A request still waiting can be withdrawn or delivered now instead**
  (`app_chat_change_request`, 2026-12-02: a request queued behind a busy
  member could not be taken back or made urgent, so the main session asked it
  again and the member got it twice). Only its requester changes it, and only
  while nothing took it: waiting for the User's approval (its card closes once
  nothing of the request waits for it), waiting for the member's turn on the
  requester's device (its run is stopped before it begins, checked and
  stopped in one step), or asked of the member's own device through the
  User's server (`turn.withdraw`: a turn nobody took ends at once, `outcome:
  "withdrawn"`, and nobody ever takes it; a taken one is withdrawn by that
  device only while it still waits for the member's turn there
  (`ServerTurns.withdrawTakenTurn`), otherwise it goes on and its reply comes
  back as usual). A withdrawal is never a Stop: no "stopped" line, the
  member's going on after its own compaction is not cancelled, and its
  waiting bubble goes. The item ends interrupted, saying it was withdrawn; a
  requester that withdrew all of a request is not woken for it
  (`RequesterResumes` "all-items-withdrawn"); one that serves another request
  still goes on to that one's answer. `deliver_now` (the main session only)
  withdraws it and asks the same prompt again with `deliver: "now"`, as a new
  request. A server older than this refuses `turn.withdraw` (unknown kind):
  the requester is told, and the request waits as before. A member that
  started on it is not taken back: the tool says to deliver what changes now
  or to stop it.
- **It answers members' approval cards and stops members** (the User,
  2026-11-30: «я вообще с этими сессиями не собираюсь взаимодействовать», «она
  должна иметь возможность их решать, все остальное - предмет договоренности
  пользователя с ней», «главная сессия должна иметь возможность остановить
  любого участника ... just kill»). Only the main session has these tools
  (capability `participants.control`):
  - `app_chat_answer_approval` answers a card a member's CLI raised (Claude
    Code's permission prompt and plan approval, Codex's and Grok's approvals;
    `src/shared/memberApprovalChoices.ts`) with one of the choices the card
    offers the User, in the CLI's words. The answer goes to the User's server
    as hers does, with `answeredBy`; the server takes it only from the device
    the main session runs on, as itself, and only for such a card
    (`src/hub/hubOps/cards.ts`); the first answer counts. The used card says
    "… by the main session" on the desktop (a Claude Code permission it
    answered keeps that line, where one she answered leaves none), and the
    phone's card says it while the answer is being applied (the phone keeps
    no used approval cards).
    When and what it approves is between the User and it: the app adds no
    rule. The app's own cards (rights, members, scheduled tasks, sign-ins)
    stay the User's. A member's site or dev server command in the chat's
    browser asks by a permission card like its CLI's (`MemberAccess`), so
    the main session answers those too.
  - It is woken, once per card, when a member doing its task (asked by it, or
    by a member doing one of its tasks) waits on such a card: a line in the
    task's thread with the card's choices (`MainApprovals.chatSaved`, on the
    main session's own device). `app_chat_get_participant_activity` lists
    every waiting card with its id and choices.
  - `app_chat_stop_participant` stops a member as the User's Stop does and
    more: its turns, the tasks it waits in and its background work (its CLI
    process closes with what it started), then says whether nothing of it
    runs any more. With `force` the member's own process tree is killed
    (`WarmAgentClose.killWarmAgent`): its root and every process under it, by
    pid and start time read from the process table, SIGTERM then SIGKILL,
    never by a name. A member on another device is stopped there through the
    User's server, as a restart turn that carries `stop` (a runtime without
    `memberStopSupported` restarts it instead); a main session on a machine
    may ask it of any member (`machineMayStop`). The chat shows a line that
    the main session stopped or killed the member (`metadata.memberStop`), on
    the desktop and the phone. Its instructions: Stop first, force only when
    Stop did not stop it.
- **Requests that piled up for a busy member go out in one turn** (the User,
  2026-11-27), as each dedicated CLI sends what was queued while it worked:
  Claude Code hands every queued message to the next step together, Codex
  merges the messages it could not steer in into one next turn, Antigravity
  holds follow-ups until the turn ends and sends them together. When the
  member frees up, the request whose turn begins takes the requests from
  other members waiting right behind it (`TurnQueue.takeCombinableTurns`):
  each is its own REQUEST block, in the order they were made, with one note
  that they came together and that the reply goes back to each requester.
  The reply (in the first request's thread) is every one's answer: each item
  is linked to the first one (`answeredWith`) and ends as it does, with the
  same reply, wherever that one ends (its turn, an approval's resume, a
  compaction of the member's own, a Stop, a quit: `updateParticipantRequestBatch`),
  and each requester is resumed with it, reading it even outside its own
  thread (and the reply of the turn it went out in, when an approval or a
  compaction gave the first one a later reply). Not taken: the User's own
  message (a request behind it waits for the turn after it; a Claude Code
  member's CLI takes her messages itself), a request delivered now, an
  inline request (its requester's Stop stops it), a resume or an operation;
  at most 8 requests, and only while their text stays within one request's
  limit. What the turn asks of other members counts from the deepest of
  the requests it answers, and within every one's chain limit
  (`combinedChainRootIds` on its grant); each request keeps its own depth and
  chain. A request stopped before its member started ends interrupted, here
  and on a machine alike, never answered without a reply; a turn that failed
  before its reply existed leaves the requests that went out with it to run
  on their own, so none waits forever. A member on a machine
  gets them in one turn too: the asking device names them in the turn's
  request (`combined`), the server lets through only requests to that member
  the asking device may ask (from a machine: its own members' requests that
  need no approval of hers), and the machine's reply lists the ones it
  answered (`combinedRequestMessageIds`); one it did not answer (left out,
  an older machine program) runs on its own after it, so nothing is lost. A
  Stop of one request that went out with others ends only that request (not
  the member going on after a compaction it asked for in that turn); a Stop
  of the reply ends all of them, before the member started too.
  An urgent request (`deliver: "now"`) takes along everything the same
  requester asked of that member before it and still waits, all of it and in
  any place of the queue, as the User's Send now takes every message of hers
  that waits (the User, 2026-12-26: an earlier request that came after its own
  correction undid it). They come in the order sent, the urgent one last, and
  its reply answers them all; what the User or anyone else sent keeps its
  place. It is done where the member runs (`sentTogether.ts`
  `earlierRequests`, `TurnQueue.takeRuns`), so also for requests
  that wait on the member's machine: that machine's reply names the ones it
  took, the asking device ends their turns with it, and a machine that comes
  back takes the turns that waited there in the server's order first
  (`ServerTurns.turnsPlaced`).
- **A member's final result is never lost** (the User, 2026-11-28; design
  artifact "Итог участника и архив — схема"). Every chat, both views, every
  request (a task of the main session, a member's request), local and cloud
  members alike. Three records, one writer each (`requests/requestAnswers.ts`,
  `requests/requestSettling.ts`):
  - The member's device marks each reply that answers a request
    (`requestAnswer`): `interim` while requests it made answering it with
    `app_chat_request_participants` (a resume of its own) will resume it,
    `final`, `ended` (stopped, failed, interrupted) or `follow-up`. A reply
    that asked to compact its own context is marked once nobody goes on
    from it (it said its work is done, the compaction failed or was
    stopped, a quit or a restart cut it) and the turn it was to go on in
    wrote nothing (`requestAnswerNotContinued`, as a first turn's answer is
    by `settleSelfCompactedItem`); the turn it goes on in is marked as any.
    A request it makes notes the request it serves (`servesRequestId`) and
    the run that asked (`requesterRunId`). A reply with no mark (an older
    machine runtime) is its answer, as before. A turn the User's quit cut
    is marked `ended` with reason `interrupted`, never as her Stop. A
    record without `resumeRequester` waits, as the timeline reads it.
  - Only the device that wrote the request ends its item, by those marks,
    after every save of the chat there and at its first read since the app
    started: an item whose reply is `interim` stays running with no run held
    for it; the member's later `final` reply ends it, its interim lines kept
    (`earlierReplyMessageIds`) and read too, and the requester is woken once
    with it. When that later turn goes on in the reply of a message the
    member took meanwhile, which is marked for that message, the item ends as
    that turn did (`unmarkedAnswer`); an `interim` mark naming another
    request holds only that one. An answer over a day old ends its item
    without waking the requester. Its own requests all ending without resuming it
    (`requesterResumeEnded`) end the task with that reason: a resume that
    is never made (the chat archived, the requester gone, a restart that
    will not make it) is written so by the device that wrote the request,
    so the task it serves never waits for ever. That device
    resumes the requester wherever it runs now: one that moved to another
    device after it asked (a cloud machine, say) has that turn asked of its
    device through her server (`runParticipantTurnSerialized`), as every turn
    of it is (local/cloud parity, @main 2026-11-29); a request another device
    wrote is that device's to resume, unless its requester runs here.
  - Only the member's device closes its own requests: once the task they
    serve ended without an answer, the run that asked was stopped by the
    User, or the chat was archived, their open cards close (denied, with the
    stop's or the archive's text), targets not started end, running targets
    stop (as Esc stops subagents), and nobody is resumed with them; a
    request whose items had all ended keeps its status. The archive closes
    only requests still open (an item not ended, with the main session's
    other tasks of that turn): settled history is left as it is, and a
    resume still to come sees the archive and writes itself not made.
  Settling after a save reads the chat once (`requestView`: its requests,
  their marked replies and wake lines, looked up by id): on a chat of 3,500
  messages and 300 requests a save's look takes about 0.26 ms (0.71 ms
  before), on 7,000 and 600 about 0.5 ms; a chat without requests stops at
  that pass.
  The member's line in the side panel (desktop and phone; the classic view's
  members list on the phone, the composer's waiting list on the desktop) says "Waiting for
  @y" or "Waiting for your decision" meanwhile (on the desktop's side-panel
  row by its dot, in its hover card and name, as the User's row rule has
  it; in its open session under its composer, beside its Stop, as Claude
  Code says what it waits on under its prompt; in the classic view where its
  state is said, its messages' header and the roster, not "Idle"). Its ended
  run stays ended there: a flow's older copy of the chat (the asked member's
  turn, saving its CLI session id half a minute in) does not bring a run of
  this process back when it merges with the saved chat, nor drop one still
  running here (`ActiveRuns.liveRunStateOfMerge`); before, the member read
  "Running" until the next run-owner heartbeat. A member
  waiting in several tasks names whom it waits for in the oldest, and its
  Stop ends every task it waits in, as the Stop of a running member stops
  all its runs, each on the device that wrote it (`request.stop` through
  her server from another device); Stop all ends every such task. After her
  Stop the member says "Stopping…" with no Stop until it waits in none (on
  the desktop and the phone alike, the phone's classic members list too: a
  Stop sent to another device ends once that device takes it); a
  Stop that cannot reach the device that wrote the task says why, and Stop
  all stops every one it can, then names those it could not
  (`useWaitingTaskStops`, `RequestSettling.stopWaitingTasks`). The
  composer's pill counts both: "2 active runs, 1 waiting". A request denied in full
  still resumes a member that made it answering a task, which then answers
  it. No time limit: it waits until answered, stopped or its member removed.
  A cloud machine that wrote a waiting task stays awake for it, as for a
  running request; its restart for an update does not wait for it, and the
  new program reads the chats of such tasks as it starts. An inline request (no resume of its own) whose member
  waits returns running in its call; its status tool shows the end.
- **A background command's result reaches the requester** (the User,
  2026-11-28, as Claude Code notifies a parent again when a background task
  ends). A member's reply its CLI writes on its own after answering a
  request (`SelfResumedTurns`) is marked `follow-up` (`followUpAnswerFor`).
  The CLI names the reply that started the work as the origin, never a
  reply it wrote on its own, so work started again in a follow-up's turn is
  a follow-up of the same request. Work started in an `interim` reply (a
  watch the member left running before it asked someone and ended its turn
  to wait) is a follow-up once the member's `final` answer to that request
  came; while that answer is still to come it is none, since the answer that
  comes is (the User's report of 2026-12-01, Pythia #166: such a result
  woke nobody). A scheduled task is background work too (the User,
  2026-12-01): one a member creates while it works for a request (the turn
  answers it, or adds to its answer) keeps that request on its record
  (`ScriptRecord.createdForRequestMessageId`) for as long as the task exists;
  its messages that wake that member carry it (`scriptFollowUpOf`), and
  every reply of a turn such a message wakes is a `follow-up` of the request
  (`addedAnswerFor`), whatever the member works on by then, once its answer
  to that request came (before, the answer that comes is; a request that
  ended without one, stopped or failed, gets no follow-ups, as with a
  background command). A turn adds to an
  answer when its start leads there (`requestAddedTo`: through resume lines
  and the member's own requests to such a task's message, or to its reply
  whose background work its CLI went on with). What it asks in such a turn
  serves no request (its end closes nothing); the line it ended to wait with
  adds nothing, and the turn those answers resume it in adds to the answer
  instead; work it starts there follows the request up too. A task
  made on the User's own ask, or outside any request, keeps none; a disabled
  task posts nothing, a deleted one is gone. A cloud member's task runs on
  its machine, as its turns do; the task's message goes through her server
  with its metadata like any message, so the member's device marks the
  reply wherever the member runs, and the requester's device wakes it as
  for any follow-up. The device that wrote
  the request records it on the item (`followUpReplyMessageIds`) and wakes
  the requester once with it, whether it had waited in its tool call or not.
  The line that wakes it carries `followUpWake`, and says `ran` once that
  turn ran to its end here, written together with its replies (a turn the
  User stopped or that failed ran too; one whose replies could not be
  written is marked alone, so its member is not woken with it twice). A
  follow-up recorded with no line, or whose line says neither `ran` nor
  `notRun`, wakes the requester at the next start (`followUpsNotWoken`): a
  quit or a crash cut it (even while it waited behind the requester's turn,
  whatever stopped or half-written reply it left), or its CLI did not start,
  which fails as any run does. A Stop before that turn began, or the chat
  archived or the requester removed meanwhile, writes `notRun`, and nobody
  is woken again. A requester on another device (moved there after it
  asked) is woken there: its turn is asked of that device through her
  server, as its first answer is; its line says `ran` once that device
  answered. A follow-up nobody can be woken with (the chat archived, its
  requester gone) gets no line at all: its request item keeps it
  (`unwokenFollowUpIds`), the chat keeps its time, and no later start wakes
  it. The turn a
  follow-up wakes answers no request: its requester answered its own task
  already, so what it writes then (and the requests it makes in that turn)
  serves nothing, and the follow-up does not climb to the requester above
  it and on up the chain (`requestBehind` stops at a `followUpWake` line).
  The task's row keeps its first answer and shows "Follow-up: …" under it.
- **Nothing blocks archiving a chat** (the User, 2026-11-28, after Claude
  Code desktop, whose archive stops the session at once). The archived state
  is saved first; then every device stops its own runs in the chat as Stop
  all does (`RequestSettling.chatArchived`, here and from `ServerChat` on the
  others), and its members' processes close once those runs ended (tried
  again a few times; a failure never undoes the archive). Waiting tasks and
  the members' own requests close with the archive's text. An interrupted
  reply says it ("@member was interrupted: the chat was archived.", or that
  line after a reply it had delivered; Claude Code has no such line, she
  wants it); nothing starts in the archived chat (`beginChatRun`, a member's
  request). Each device closes its own idle members' waiting cards too (a
  choice, closed as expired with `archivedAt` whatever the server holds,
  and their mention approvals, rejected), as the archive closes their
  request cards (`ChoiceExpiry.chatArchived`); they stay closed once the
  chat is taken back. Delete and member removal still wait for running
  members. The phone has no Archive of its own; a chat archived while the
  phone has it open stays open there, its header saying "Archived", its
  title and members kept, and its replies show what the archive stopped
  ("Interrupted: the chat was archived."): the server still serves an
  archived chat's page (with `archived: true`), only its list leaves it out.
  That is her own phone (paired for all her chats) reading by id the pages
  of a chat that is hers, as a pairing made for that one chat always could;
  nothing else is opened to it.
- **The Chat Assistant and the Workflow Manager role are not in new chats.**
  Chats made before stay exactly as they are (with their Assistant).

## Posts during a turn (every chat)

Decided by the User (2026-11-20, in her own classic, Assistant-era chat):
what a member posts with `app_chat_send_message` during its own turn, in its
turn's own place, lives inside that turn's reply (`metadata.interimPosts`,
`shared/interimPosts.ts`), shown in order above its final answer, like the
text a CLI writes between its tool calls. This holds in **every chat**, with
or without a main session, in both views. Posts stay messages of their own
when they are an Accord resolution (`accordResolution`), go to another thread
or parent, or arrive after the turn ended (or once the reply's posts are
full).

A turn that answers a member's request writes its reply for the requester
only: the main timeline shows the main session's such reply as a "Replied"
row. Something the member has for User in that turn goes to her as a message
of its own, posted into her thread (`threadId` and `parentMessageId`: her
latest message's id), which the main timeline shows as the member's message
(the User, 2026-12-13, checked live in her chat: «нахера в ответ участнику
писать что-то для меня?»). Every member's instructions say so (the response
rules in `memberSessions.ts`, the `app_chat_send_message` description and the
`app-chat-reply` skill).

- The tool returns the reply's `messageId` with the post's own `postId`
  (`postedInto: "running-reply"`) and says that `app_chat_react` with that
  id reacts to the whole reply.
- A member whose turn starts while the poster still runs reads the posts
  made since the newest post it already read (`postsReadThrough` on its
  context pointer), as one finished message under the poster's handle
  (`pendingReplyPostsForPromptContext`). The posts never move its context
  pointer to the reply, but the finished reply stays where the poster's
  turn began: a later turn of the reader reads it only if the reader's
  pointer is still before that place. When the pointer has already moved
  past it (the reader read a finished message written after the poster's
  turn began, such as the question it was asked), the finished reply is not
  read automatically; the reader saw only the posts, and reads the reply
  with `app_chat_read_messages`.

## The two views (one per chat)

A chat has one view, never switched (the User, 2026-11-29: the switch is
gone from the computer and the phone): a chat with a main session is shown
as `sessions`, a chat made before the main session as `classic`
(`chatViewFor`). A `metadata.chatView` saved by an earlier switch is not
read: such a chat opens as `sessions`, its members with rights from the
classic view moved into their CLI's own mode once. The chat works the same in
both views but for one rule: in `sessions` an @handle in a member's reply
starts nobody (see the rule above), in `classic` it asks that member as
before.

A chat with a main session uses no roles and no saved members (the User,
2026-11-29): the main session gives tasks with `app_chat_delegate_task`,
which takes no role (every such member is a generic member, its task says
the rest); `app_roles_*`, `app_roster_request_change` and additions through
`app_participants_request_change` are refused there, and
`app_participants_describe_options` lists the chat's agents, providers,
models and members only. Roles, rules and saved members are kept for the
chats made before; Settings no longer shows them.

Its members are not told of roles at all (the User, 2026-12-06): no member
gets `app_roles_*` or `app_roster_*` (capability `roles.manage`, given only
with `participants.manage` in a chat without a main session); the session's
instructions start with the member's own text, without "Role:" or its front
matter, and so do a fork's notes; the member tools, the memory tools and
`app_chat_get_participants` are described and answer without roles, role
scope or saved members (`AppMcpToolContract.withoutRoles`, chosen by the
grant's `mainSessionChat`); `app_participants_request_change` there offers
only `remove_participant_from_chat`. The main session and its members still
get different texts. Only the main session names such a chat
(`app_chat_set_title`, capability `chat.title`; in a chat without a main
session every member has it), and only a Claude Code member gets
`app_tool_permission` (capability `permissions.prompt`), whatever the chat.
A rule the main session's text and the chat's instructions both said is said
once, in the main session's text, which every CLI's main session gets.

- `classic`: today's timeline: avatars, every member's reply on it.
- `sessions` (like T3 Code / Claude desktop):
  - no avatars, author names or handles anywhere: a member is its
    provider's bare glyph (Claude's orange asterisk, Codex's glyph,
    Antigravity's "A", sized to the text line, no tile; `ProviderIcon`
    `bare`, the phone's `ProviderMark`; Settings → Local CLI setup and
    the classic New chat keep the tile) and the short title of the task it
    is named by, as T3 Code titles a thread once: the 2–6 word `title` the
    main session gave the task in `app_chat_delegate_task`, kept with the
    member when it is added (`ChatParticipant.taskTitle`: it names the
    member however much of the chat a device has loaded, on the desktop,
    the phone, her server's alerts and Activity; a machine cannot change
    it, Fork to new chat does not carry it; members made before get it once
    when the desktop opens the chat, from its whole stored history: their
    delegation's title, else their first task's first line,
    `backfillSessionsTaskTitles`, `metadata.sessionsTaskTitlesBackfilled`);
    for a member without one the newest titled task among the loaded
    messages, else its first task's first sentence cut at a word to 40
    characters, else "Agent", never its handle; a later task without a title of its own ("Two additions to
    your task …") never renames it, while its state follows its latest task
    (`titleTaskByMember`, `sessionsTaskTitle`, `sessionsMemberTitle`; tasks
    travel to the phone saying whether the main session gave their title,
    `MobileTaskItem.titled`). The sessions view makes no task from a
    mention in a reply (see the rule above); one made in the classic view
    or before that rule (an inferred request) is titled by the reply's
    first sentence that mentions the member, its words as written (inline
    code as its text) with no @-names and nothing they leave empty, "Agent"
    when no words remain (`sessionsMentionSentenceTitle`, the User,
    2026-11-22). That title is the app's, not the main session's: it names
    the member only as a first task would. One made before such tasks were titled is read from the reply's words its
    text quotes, which may start inside a sentence, so its title can differ
    a little. The phone never receives such tasks (their carrier is
    hidden). With its
    CLI, its model by its name in the CLI's list ("Opus 5.5", never the id
    "opus"; `useMemberModelSummary`, as its composer chip), the effort its
    CLI runs at ("Default effort" when that is the CLI's own: none chosen
    on a model that takes one, Codex's Plan mode, an effort its model does
    not offer; `src/shared/memberEffectiveRuntime.ts`), its access mode as
    it runs now, and a non-generic role in its hover card and its session's
    header (`sessionsMemberDetail`). The phone draws the same line from
    what the computer names (`memberRuntimeLine`: the models and efforts
    its New chat offers, else their ids); in a message, in prose and in code
    alike, only an exact `@handle` of a member or a former member (at most
    32 characters, not part of a longer word, an e-mail address, a path or
    a package name such as `@types/node`) is a chip (logo + task) that
    opens its session, one rule on the desktop and the phone
    (`sessionsMentionPieces`); everything else, the main session's handle
    and handles of nobody included, stays as written, and a leading
    mention of the main session is left out of the User's bubble
    (`withoutLeadingMention`);
  - one reading column (`--chat-reading-width`, 768px) holds the main
    timeline and the composer; the User's messages are right-aligned
    bubbles, the main session's replies full width;
  - the main composer always writes to the main session
    (`targetParticipantIds=[main]`, `deliveryTargets=[main]` on the phone),
    except `@handle /compact` with nothing attached, which compacts that
    member from any composer, the desktop's and the phone's alike
    (`compactCommandText`);
    offers no members to mention (`/` and `#` stay), and carries the main
    session's settings as quiet controls; a member's composer the
    same for that member. They are laid out as Claude's desktop app,
    Codex and T3 Code lay theirs out (the User, 2026-11-21: "please make a
    normal UI, look at how Claude Code, Codex and T3 do it"): one unified
    model and effort control (with the provider's glyph and a muted effort
    label beside the model name; on New chat, its menu starts with a vertical
    Provider section), the permission mode, Codex's Plan mode (a toggle beside
    the permissions) and, once a machine exists, where it runs ("Local", the
    machine's name, "Cloud run"). The model control opens a Radix
    `DropdownMenu` with cascading flyout submenus (`ChatModelDropdown`,
    `chat-model-menu.tsx`): flat parenthesized CLI variants (such as
    Antigravity's `agy models`) fold into base models with sorted
    "Thinking effort" or "Variant" submenus; providers with a separate effort
    dimension (Claude Code, Codex, Grok) open per-model "Thinking effort" or
    "Reasoning effort" submenus with a Default reset row; clicking a model row
    directly picks it with its displayed default or compatible effort, while
    hover and keyboard navigation open its submenu. Permission modes and Runs
    on open small `ComposerMenu` popovers (`composer-menu.tsx`) with muted
    vendor headings ("Permission mode", "Permissions", "Agent Mode") and
    descriptions wrapped under each choice. Menus portal over the window,
    never inside the composer or the side panel, keeping within the viewport.
    A long model list is split as Claude's desktop app splits it: the CLI's
    default first, the newest model of each family, the rest under a cascading
    "More models" submenu (`buildModelMenuEntries`).
    The model control names the model that runs: for a member without a
    model of its own, the one the User's own CLI config starts the CLI on
    where it runs (Codex's `config.toml` `model`, the model Claude Code
    says it applies, `agy models`' first), never the one the CLI's list
    marks default (the chip read "GPT-6-Luna", model/list's default, while
    turns ran her config's gpt-5.6-luna, 2026-11-22). The main process
    marks that model `recommended` in the CLI's list
    (`withCliStartModel`); a member on a machine is named by that
    machine's own config (its hello's `cliStartDefaults`). With no effort
    chosen and no model of its own, the model chip shows the effort her
    config sets beside the model name ("Low"; the default model's effort
    submenu lists it beside "Default").
    The effort a model lacks reads as Default; nothing is saved until a
    choice is made; Default sends the explicit reset; only the chosen
    setting is sent. Codex's Default collaboration mode said on a turn
    carries the member's effort, else her config's, else the thread's
    (`codexCollaborationMode`): a null there resets Codex to the model's
    own effort (seen 2026-11-22: turns went at no effort while her terminal
    ran `low`).
    In a narrow composer (the main column or the side panel at the smallest
    window, both panels open) the controls step down one by one, as
    T3 Code's composer footer does: where it runs, Codex's Plan mode, the
    mode (a lock for asking before changes, a pen for edits without asking,
    a list for planning, a checked shield for the CLI deciding, a crossed
    one for Full Access, an eye for Read Only), then the muted effort label
    inside the model chip hides, then the model loses its glyph and last its
    name shortens, never under six
    letters (`useComposerDensity`, measured before paint only when the
    row's width or what the controls say changes, from the fullest form,
    and when their own box narrows because something beside them took
    width (a running turn's chip, the hint under a reply, a long folder
    name), from where they are: never on a render that changes none of
    these, such as one per streamed token; reading the controls' size
    forces a layout of the whole window. Measured 2026-11-22 in the app
    during a Sonnet 5.5 turn: 133 such reads before, none after). An
    icon's value is its tooltip, its accessible name and its
    menu; no control is ever a one-letter stub. Checked 2026-11-22 in the
    app with both panels open: at 1280×820 "Sonnet 5.5 · Medium · Manual"
    in both composers and "GPT-5.6-Luna · Low" with the mode and Plan mode
    as icons; at 1080×720 "Sonnet 5.5" with the effort and mode as icons
    in the main composer, "Sonnet 5.5 · Medium" and the mode's icon in the
    member's, and "GPT-5.6-Luna" without its glyph and three icons in a
    Codex main composer; every control inside its row, Send beside it. Its own turn running, the controls wait (disabled),
    but for the permission mode where its CLI takes one while it works
    (the User, 2026-11-22; checked in the CLIs that day): Claude Code
    2.1.330's Shift+Tab switches the mode mid-turn and it holds for the rest
    of that turn, which the app does with the CLI's own stream-json control
    request `set_permission_mode` to the member's live process (a control
    run refused a Write in default mode; switched mid-turn, the same Write
    ran). Codex refuses it while a task runs (0.171.0's own words: "Cannot
    change: a task is running."; 0.155.1 had "Wait for the current turn to
    finish before changing permissions.", and its Plan mode, Shift+Tab, did
    not change mid-turn), and Antigravity takes its mode when its process
    starts (`agy acp`, or each print-mode run on a Gemini API key): their menus wait (`modeChangesWhileTurnRuns`). The
    access is the CLI's own mode, run as the CLI runs it
    (`src/shared/chatAccessModes.ts`, the permissions' `cliApprovals`: what
    is not granted the CLI asks about instead of the app taking it away;
    the classic controls keep refusing it). Each table is the set the CLI
    offers by default, in its own order, in the vendor's words (verified
    2026-11-22, evidence below):
    - Claude Code 2.1.330 (`--permission-mode`): Manual ("Always ask before
      making changes"; `--permission-mode default`, which 2.1.330 still
      takes beside `manual`; every ask an approval card through
      `--permission-prompt-tool`, deny rules stay hard stops), Accept edits
      ("Automatically accept all file edits"), Plan ("Create a plan before
      making changes"), Auto ("Claude handles permission decisions",
      Claude's classifier), Bypass permissions ("Accepts all permissions",
      the Claude desktop app's words; `--permission-mode bypassPermissions`).
      Choosing Bypass permissions first shows Claude Code's own warning
      ("WARNING: Claude Code running in Bypass Permissions mode", its text,
      "No" listed first, "Yes, I accept"; its "No, exit" quits the CLI, here
      it goes back). Claude Code 2.1.329 takes `set_permission_mode
      bypassPermissions` only in a process started in it (`error_code:
      bypass_not_launched`), and a process started so lets Plan run without
      asking ("plan-mode-bypass-notice"), so entering or leaving it starts the
      member's next turn in a new process on the same session (`--resume`),
      as the Claude desktop app starts its Code session anew. Entering it
      while a reply runs: that reply goes on in the mode it runs, and the chat
      says Bypass permissions starts with the next message. Leaving it
      switches the live process at once and stops a reply it is writing (and
      one it starts on its own later), since that process lets Plan run
      without asking. A CLI-reported move into Bypass permissions is never
      followed: only the User's menu sets it, or a main session in its
      never-asking mode (any CLI) handing its mode to a member it makes: every
      CLI's member then runs its own never-asking mode, one rule for all (the
      User, 2026-12-02). Without the CLI's own mode
      (classic controls) full-access still runs as Auto, as Codex's Full
      Access does. A machine runs Bypass permissions (and agy's Skip
      permissions) only when its program's hello lists the CLI in
      `neverAskingModes`; elsewhere the option is withheld with "runs an
      older program: Upgrade runtime" and a turn there is refused (on the
      desktop and, through `machineNeverAsking`, on the User's server). The
      member's process is the same in the other four
      (only `--permission-mode` differs), so its stored rules are Claude
      Code's own rules in every mode, as if they were in her own Claude
      settings: shell allow rules and provider-native allow rules in
      `--allowedTools`, ask rules in `--settings permissions.ask`, deny rules
      in `--disallowedTools` (both on Windows for its PowerShell too); Claude Code applies its parsing, deny > ask >
      allow, what its Auto strips from allow rules, and its Plan mode. In
      Plan a command a stored allow rule covers is treated as Claude Code
      treats a settings allow rule in plan mode (2.1.330 matches a
      `Bash(...)` rule inside the Bash tool's own check, ahead of its
      plan-mode ask; edits stay refused in Plan whatever the rules say). The
      app answers none of them itself. Of the app's own tools only those
      its Auto pre-authorizes are allowed; the rest are asked by card.
    - Codex 0.155.1 (its `/permissions` picker): Ask for approval ("Codex
      can read and edit files in the current workspace, and run commands.
      Approval is required to access the internet or edit other files.";
      workspace-write, `on-request`, reviewer the User), Approve for me
      ("Only ask for actions detected as potentially unsafe."; reviewer
      `auto_review`), Full Access ("Codex can edit files outside this
      workspace and access the internet without asking for approval.
      Exercise caution when using."; `danger-full-access`, `never`). Plan
      mode is Codex's collaboration mode on top of any of them: the app
      says the collaboration mode on every turn (`turn/start`
      `collaborationMode`, plan or default, with the thread's model; a
      thread keeps the last one it was given), Plan with Codex's own effort
      for it, Default with the member's. Read Only is still one of Codex's
      presets but not in its picker: it shows only while a member is in it.
      Ask for approval and Read Only name the User as reviewer explicitly,
      so `approvals_reviewer` in the User's own Codex config does not turn
      the mode her menu shows into another one. In these two Codex also asks
      before a tool of an MCP server that its hints do not call harmless
      (read-only, or neither destructive nor open-world); the others never
      ask. It asks with `mcpServer/elicitation/request` marked
      `codex_approval_kind: mcp_tool_call`, shown as an approval card with
      its CLI's choices: Allow, Allow for this session, Always allow (Codex
      writes `approval_mode = "approve"` for the tool into its config.toml)
      and Cancel, which cancels only the call. The app's own tools have no
      Always allow: their server is not in config.toml, so Codex cannot save
      it. What a server itself asks with that method (a form, a link, a
      confirmation) is refused (`codexApprovals/mcpToolApproval.ts`; Codex
      0.177.4, 2026-12-31).
    - Antigravity 1.5.14 (`agy --mode`; its Default is `agentMode: ""`,
      which `--mode` does not take): Default ("Standard behavior."),
      Accept-edits mode ("Auto-approve file edits, prompt for commands."),
      Auto mode ("Auto-approve edits and safe commands, prompt on
      irreversible actions."), Plan mode ("Research and plan without making
      changes."). Print mode cannot ask, so what a mode would ask about is
      refused (agy 1.5.14, 2026-11-21: Default refuses edits and commands,
      Accept-edits mode refuses commands); the menu says so under the list
      ("Antigravity cannot ask for approval here, …"). After them Skip
      permissions ("Auto-approve all tool permission requests without
      prompting.", agy 1.5.22's `--help` words): agy's launch flag
      `--dangerously-skip-permissions`, not in its Shift+Tab cycle, so the
      member's `agy acp` starts anew with it (same session, `session/resume`)
      in agy's Default mode; chosen without Codex's Full Access question,
      since agy asks nothing for the flag (the User, 2026-12-02: agy's Auto
      still asks before each MCP tool without an "Always allow" rule).
    A new main session starts in the mode its CLI starts in with the
    User's own config on the device that runs it (the User, 2026-11-22:
    "a new session must start in the mode, model and effort its CLI would
    start in with her config"; `CliStartDefaults`,
    `src/shared/cliStartDefaults.ts`, `startChatAccessOption`), read from
    the CLI itself with its model list: Codex's `config/read` (the preset
    its `/permissions` marks current: sandbox, approval policy and reviewer,
    `guardian_subagent` being `auto_review`; her config starts it in
    Approve for me), Claude Code's `initialize` answer
    (`current_permission_mode`, from `permissions.defaultMode`;
    `claude_code_version`; `account.subscriptionType`) and its
    `get_settings` answer (`applied.model`, `applied.effort`, and the
    `effective` settings' `permissions.defaultMode` and `disableAutoMode`),
    agy's
    settings.json `agentMode` (`""`: Default; none saved: agy starts in Auto
    only where the account has Auto mode, which the app cannot read, so
    Default). A machine reads its own and says them in its hello
    (`cliStartDefaults`, re-sent when a read changes them; a hello without
    them keeps what the machine said before); the
    phone gets this computer's with each provider
    (`NewChatProviderOffer.start`) and each machine's
    (`HubNewChatOptions.cliStart`). The mode follows where it runs until
    one is chosen; a mode chosen stays. The chat is made in the mode the
    screen showed (`newChatMainSessionStartAccess`), never one read again at
    send. A changed config file (Codex's config.toml, Claude Code's
    settings.json, agy's settings.json) is read again the next time a
    composer shows these (`cliConfigStamp`). A config the CLI's own picker
    has no entry for never starts the session wider than the CLI would run:
    it starts in the closest mode that runs nothing without her yes that her
    config would not run without it (asking her is never wider; a wider
    sandbox, or Codex's own reviewer deciding for her, is). A read-only
    sandbox always starts in Read Only, whoever reviews its asks (her config
    with `sandbox_mode = "read-only"` added: `config/read` answers
    `approvals_reviewer: auto_review` beside it, and the session started in
    Ask for approval before, 2026-11-22). Codex's "Custom permissions":
    `never` starts in Ask for approval (it asks her for what `never`
    refuses); `on-failure` like `on-request` (Approve for me under Codex's
    reviewer, else Ask for approval); Full Access's sandbox that asks starts
    in the workspace sandbox the same way; `untrusted` (it asks before
    commands Ask for approval runs), a granular policy, or a sandbox or
    reviewer the app cannot read start in Read Only, Codex's narrowest
    preset (`codexStartAccess`);
    Claude Code starts as its terminal does (its docs, "Which mode a session
    starts in"; the User, 2026-12-08: «пусть по умолчанию будет auto mode, а
    не manual»): the `defaultMode` her settings name; with none, its
    built-in default, Auto from Claude Code 2.1.283 (from 2.1.228, 2.1.233
    on native Windows, on Pro, Max, Ultra and Team plans; Manual before),
    and Manual where a settings file sets `disableAutoMode` to "disable".
    `claude -p` and the Agent SDK, through which the app reads it, start in
    Manual instead, so their `default` alone does not say which (Claude
    Code 2.1.337 answers `default` for both). Its settings not read (an
    older Claude Code without `get_settings`, no answer in time): what the
    SDK session starts in. Where Auto is not available to the session (its
    model, its provider, Anthropic turning it off), Claude Code starts it
    in Manual by itself (a `system/status` naming `default` right after it
    starts, nothing else said) and the member's mode follows it, as its
    terminal shows Manual then (`ClaudeModes.followClaudeCliMode`). On an
    added provider whose models are not Claude's (Z.ai, Moonshot, MiniMax,
    DeepSeek) Auto is never available, so the main session starts there in
    Manual (`startAccessOnProvider`);
    Claude Code's Bypass Permissions, Don't Ask or a mode the app does not
    know start in Manual, which asks before anything her settings do not
    allow (Claude Code 2.1.330's `initialize` says `bypassPermissions` and
    `dontAsk` as they are, an unknown `defaultMode` as `default`;
    `claudeStartAccess`); agy's unknown `agentMode` starts in Default. When
    the config cannot be read, or a machine's program predates start
    defaults, the CLI's built-in default applies: Ask for approval, agy's
    Default, Grok's Auto-review, and for Claude Code Manual, since its
    built-in Auto is known only once her settings are read (settings that
    name Manual or turn Auto off must not start wider unread;
    `defaultChatAccessOption`). A config in the project folder (Claude
    Code's `.claude/settings.json`, Codex's project `.codex/config.toml`) is
    not read for this (docs/parity-requirements.md, known divergences).
    Starting in Full Access from her own config asks nothing, as Codex does
    not; choosing it in the menu asks Codex's own question first, in place
    of the list (`FULL_ACCESS_CONFIRMATION`, Codex 0.155.1's `/permissions`
    in a terminal, 2026-11-22): "Enable full access?" "When Codex runs with
    full access, it can edit any file on your computer and run commands
    with network, without your approval. Exercise caution when enabling
    full access. This significantly increases the risk of data loss, leaks,
    or unexpected behavior." with "Yes, continue anyway" ("Apply full
    access for this session") and "Cancel" ("Go back without enabling full
    access"), which goes back to the list; the phone's sheet asks the same,
    drawn as its question before a pairing code is used: the question, then
    "Yes, continue anyway" as its filled button and "Cancel" as its
    outlined one, each with Codex's line under it.
    Codex 0.155.1 asks it even with `notice.hide_full_access_warning` set.
    Stored choices keep working: a member saved
    with Claude Code's old Default is Manual (same mode), a phone sending
    the old id `default` gets Manual, and a Codex member saved in the old
    Plan entry (Plan as a permission) is Read Only with Plan mode on.
    `full-access` is each CLI's never-asking mode (Codex's Full Access, Claude
    Code's Bypass permissions, Antigravity's Skip permissions, Grok's
    Always-approve): a member handed it (a main session in it, of any CLI,
    for a member it makes) runs its own CLI's one (`chatAgentModeForKind`;
    one rule for all, the User, 2026-12-02), and only the User chooses it: a mode a member
    or a machine names (a tool's input, a member it adds) is Auto at most
    (`chatAgentModeFromAgent`); her server adds a member in Full Access
    without a card only for a main session in it, which hands its mode to
    the members it makes; and it runs only in the CLI's own mode
    (`cliApprovals`), else as Auto. Codex's Plan mode exists only in the
    CLI's own mode (normalising drops it otherwise), stays as it is when a
    preset is chosen (a member saved in Plan from before too), is not handed
    to a member the main session makes, and fails a turn rather than running
    without it on a Codex that refuses the collaboration mode (Default then
    goes without it). A machine runs both only when its program says so in
    its hello (`cliModesSupported`): on an older one Full Access and turning
    Plan mode on are disabled with "<machine> runs an older program:
    Settings → Machines → Upgrade runtime." (`codexModesUnavailableReason`;
    a Cloud run member by the machine on the AWS instance it names, none
    while that machine is still to be set up with this computer's program),
    and the phone's New chat offers them only from a computer that runs them
    and for a machine whose program does (`HubNewChatOptions.cliModes`). A
    Codex member already in one of them there (moved to that machine, or a
    Cloud run member whose machine turned out older), judged as it runs (one
    held to its main session's mode by that mode, `memberAsItRunsNow`), is
    never run as something else: its turn is refused, as Fork to new chat,
    Restart and compaction refuse an older program, with "<machine> runs an
    older program that cannot run Full Access: Settings → Machines → Upgrade
    runtime, or choose another mode." (or Plan mode; `cliModesTurnRefusal`)
    on its bubble (a member's request to it fails with the line in its card;
    no bubble is left waiting), and its menu and Plan mode's tooltip say the
    reason. The computer never asks the server for that turn (the member is
    left out of the message's `deliveryTargets`, `machineCliModesRefusal`;
    a turn the server already held for it is stopped there); a phone's
    message naming it is refused whole by the server with the same line
    (the phone shows it under the message; the computer posts the message
    and refuses that member alone), and a phone or machine asking it any
    turn but a compaction, a restart or a move is refused too
    (`MemberRules.cliModesRefusal`), by each machine's program as the computer
    last said it with her member rules (`HubMemberRules.machineCliModes`,
    published again when a hello changes it; an entry in another shape is
    left out). A machine that never greeted the computer is not held back:
    its program is the one the computer set it up with. Not held back,
    because the older program cannot be changed and nothing asks the server
    for them: turns that machine starts itself (an answered card of its own
    member, a request between its own members, auto-watch, its scheduled
    scripts) and turns queued for it before the computer first said its
    program; and Codex's Ask for approval and Read Only there take the
    machine's own `approvals_reviewer` (the app names the User from this
    version on), which the app's setup leaves unset. Fork to new chat, a
    member the main session adds and a new chat's main session always run
    in their CLI's own mode (`inCliOwnMode`: the mode they were running in,
    their other rights kept; the User, 2026-11-22: "нахера там вообще этот
    кастом?"). A chat switched to the sessions view moves its members with
    rights from the classic view into the CLI mode each was running in, for
    good (back in the classic view they stay in it); a switch made on the
    phone is written by the computer when it reaches it
    (`membersInCliOwnMode`, `convertMembersForSessionsView`; the User,
    2026-11-22: what was refused silently, the CLI now asks about). Settings
    from the classic controls are no
    mode: the mode control says "Custom", its menu says so, and a classic
    toggle (Read Files, Edit Files, Run Shell, Access Web) ends a mode
    chosen in its menu and Codex's Plan mode with it
    (`withClassicChatPermissions`), so what it turns off is refused, not
    asked about. A member the main session made is held to the main
    session's mode: a mode above it is shown disabled with "Not above the
    chat's mode (<its mode>)." (the main composer's mode; the view names no
    main session) (`accessHeldReason`, by the same
    rule its turns run by, `memberAsItRunsNow`), never granted. A member held
    to a main session without the CLI's own mode loses its own mode too; an
    Antigravity member then runs Default with no edits (`--sandbox`), never
    with its confirmations skipped (`clampChatAgentAccess`). Its … actions
    (Restart: picks up changed connectors, idle only, naming background
    work it stops, not Antigravity; Fork to new chat; and, for a member,
    Remove from chat) are in the … menu of its session's header; the main
    session's (Restart, Fork to new chat) are in the chat title's menu under
    the view switch, after a hairline and with no label (no label names the
    main session); Fork's line there and in a member's … menu reads "A new
    chat that starts from a copy of this session", as it does in the classic
    view (no words in either view name a main session, the User,
    2026-11-22). Its provider stays the one it was made with. No name,
    status, member rights or auto-watch: the main session's chat behaviour
    is fixed (it creates and asks members, request and manage are allowed
    as its role gives them, and it is told when its tasks end). The model
    control names the member's own model, else the one its CLI runs on by
    default (the CLI's model list: Claude Code's initialize answer, Codex's
    model/list, `agy models`; an added provider's vendor default), else the
    CLI ("Claude Code") (`memberModelName`; desktop only, the phone has
    no controls in a chat). The main composer has no "N active runs" pill (the Waiting
    line and the side panel name and stop the members); while the main
    session itself runs and nothing is typed, its send button is Stop for
    the main session's run, as in T3 Code and Claude; with something typed
    a secondary Stop stands next to Send (a CLI interrupts whatever is in
    its prompt), and Send still sends the message to it. While the main
    session has background tasks running, a line under the composer says
    only "2 background tasks", as Claude Code says it under its prompt; its
    hover card lists each task with how long it runs ("running 14m"), and
    the names stay out of the line (the User, 2026-11-26;
    `ChatBackgroundTasksLine`). The start is the time the CLI first named
    the task (its events carry none), taken where the CLI runs and sent with
    the task from a machine; a machine on an older runtime sends names only,
    and its tasks say only "running". A member's session in the side panel
    has the same line under its own composer, for that member's background
    tasks (the User, 2026-11-26: as each session in Claude Code has it).
    In the chat list a chat where any member's background tasks run shows
    the spinner of a running turn, whichever chat is open; a waiting
    question or something new shows first, since such a task can run for
    hours (the User, 2026-11-30; `sidebarSessionMark`);
  - the main timeline holds the User's messages to the main session, the
    main session's messages, system lines and the cards the User must
    answer; the member-added cards of its delegations are not shown
    (`isMainSessionDelegationRosterCard`). Every card a member asks stands
    in both places, on the main timeline and in that member's session,
    waiting and answered, as its urgent alert does (the User, 2026-12-18:
    «Всё в обоих»): its questions, permission and plan cards, its choices
    and the answered lines of its requests ("Timer: … Created"). Waiting,
    it is pinned above the main composer and above the member's own
    composer; an answer in either place closes it in both, since both draw
    the chat's one card. Of several that wait there the first is open and the
    others are rows, and a card that blocks a task folds to its row when the
    User writes without answering it (the User, 2026-12-26;
    `docs/tasks-and-board.md`, "A blocked task has a card"). Answered, it stands in the member's session inside
    the reply whose turn asked it, and on the main timeline as a row of its
    own where it was asked (a member's choice as "… asked" with its answer
    and the files its turn changed), never inside the member's turn there,
    which is at most its card or its changed files (`memberCardMessages`,
    `useMemberSessionCards`, `mainTimelineCardHolders`). The main session's answer to a
    member's request is there too, not as its text but as a "Replied" row
    (the User, 2026-11-27: an answer that also told her something reached
    only the member's session and she never saw it; the full text on the
    main timeline was noise, so it is a row like a turn's tasks). The
    answer's turn has its "Worked for …" like any reply, and in place of
    its text a muted line with a reply icon (Phosphor ArrowBendUpLeft) and
    the word "Replied" (her word: no count), then one row in the task rows'
    style: the member's logo with a dot for the answer's state, the
    member's task title in bold (never a handle), the answer's first line
    muted, how long its turn worked, a chevron. While the answer is being
    written it is a running row from its first token ("Working for …" over
    it, its line what has streamed so far). The row opens the member's
    session at the answer, where its whole text stays; Search, Activity and
    links reach the answer there too. A task its turn gave is inside its
    "Worked for …" as in any reply (`sessionsAnsweredMemberOf`,
    `isMainTimelineMessage`, `sessionsReplyEntry`, `ChatRepliedRows`; the
    phone's `sessions/session-item.tsx`). The main session's reply to the User
    is never such a row, even when it closes a member's request too (her
    message joined the turn that was answering it, and the turn ends with one
    answer for both): it stays whole on the main timeline as it streamed, and
    the member's session shows it as well (the User, 2026-12-22: the reply
    she was reading left the timeline as it ended). So the row is told by the
    message a reply answers, known from its first token, never by the reply a
    request names, which is set as the turn ends. A turn that goes on after a
    compaction of its own answers what it was answering before it
    (`answeredMessageIdOf`; the phone, which is not sent the app's line
    between them, gets `answersMessageId`). A part of a turn that another
    message joined before it wrote a word answered no one: its steps and
    cards stay, with no "Replied" row. The classic view is unchanged;
  - a finished compaction leaves a muted line in the compacted session, as
    Claude Code leaves "Conversation compacted" in its transcript after
    `/compact` and after a compaction of its own: the main session's on the
    main timeline, a member's in its session in the side panel
    (`sessionsCompactionLineOf`, `ChatCompactionLine`; the User, 2026-11-26).
    Its words are those of the CLI that compacted, recorded with the line
    (`metadata.compaction.cli`; Codex: "Context compacted"); a failed one is
    a warning, one with nothing to compact shows nothing, the classic view
    shows none. The phone's sessions view shows the same line in the same
    places: it travels with the member and the CLI and no words of its own
    (`MobileTimelineEvent.compaction`), so a phone app from before drops it,
    and both apps word it by `sessionsCompactionLineWords`. The composer's `/compact` and `/goal` hints say
    what the command does for the session it goes to, naming no member;
  - the main session's tasks are not cards: each is a row inside the
    "Worked for …" fold of the reply of the turn that gave it
    (`sessionsTaskPlacement`, by the message both answer; under the reply
    while it is being written): logo with a state dot, task title, one line
    of result, time; a row opens the member's session at its reply (else
    the task), marked for a moment. A task whose reply is not loaded is one
    such row of its own. What the main session only wrote to a member
    (`app_chat_request_participants`) is a row of another look (the User,
    2027-01-01: a message to a working member was drawn as one more task,
    with nothing to say it was a message or to whom, and the time was that of
    the member's whole turn): the logo without a dot, "Message to" and the
    member's title, the beginning of the text on the same line (it gives way
    before the title does), no time. Under it the first line of the member's
    answer, and its follow-up's; a message that failed, was declined, was
    stopped or waits for the User's leave says so there in the words a task's
    row has. That its member waits for the User is the member's state and is
    not said on it. The saved request tells the two apart
    (`isPlainMemberMessage`): a task has its batch's `delegation`, or its
    item's `title` or `taskId`; a request the app made from a mention stays a
    task's row. The line over the rows counts them apart ("Delegated 1 task,
    sent 2 messages", "Sent 1 message"). The phone draws the same row, its
    text going on to a second line (a title over 40 characters has room to be
    read whole), with no Stop on it: that would end the
    member's own work (`sessionsTaskEntries.ts`, `ChatWorkRow`, the phone's
    `sessions/work-rows.tsx`). There is no "Waiting on …" line with Stop at the
    end of the main timeline (removed, the User 2026-11-22: each task is
    already a row of the reply and a member is stopped from its own session;
    a Stop of several members that moves as the timeline shifts is the
    likely way a click meant to open a task stopped two members);
  - a reply still being written reads as T3 Code's turn in progress (the
    User, 2026-11-21), on the desktop and the phone, on the main timeline
    and in a member's session: a quiet "Working for 4s" (live) over a
    hairline, then its words and steps in the order they came, as Claude
    Code shows a turn (the User, 2026-11-28; `liveReplyOrder.ts`
    `chatLiveReplyPieces`, `chat-live-steps.tsx`, the phone's `chat/steps.tsx`):
    each run of steps (no words between them) folds into one quiet line
    "N steps ›" where it was made, above the words that followed it, and
    opens to its steps; the newest run, when no words came after it, is the
    live line at the bottom under the latest words (the User, 2026-11-27;
    the phone's `chat/steps.tsx`): the step it is at, in the words that step's
    row has, shimmering (still for reduced motion), the newest step
    replacing it. Pressed, the line opens to every step of its run, which
    keeps growing while open; pressed again, it folds; once words follow
    it, the run is "N steps ›" in place and stays open if it was. While
    the member writes its words (after its newest step, also the end of the
    sentence a step was made in) there is no live line; once it begins the
    next call, that call is the live line, while its arguments are still
    being written (the User, 2027-01-01: «почему здесь идёт работа, а
    команды никакой внизу нет?», and her yes to showing an action as soon as
    the agent begins to prepare it, on the computer and the phone; until then
    the line came with the finished call, and a paper of 36,000 characters
    was 97 s of nothing under the words). Its words are the CLI's own for a
    call being written, or the row's without what is not known yet ("Write",
    then "Write(summary.md)"). It shows half a second after the call began
    and its words stay 0.7 s, so a short call never blinks between two texts.
    Pressed, the line lists it with the run's steps, but it is not one of the
    reply's steps until the call is made: a call cut off (Stop, an error and
    its retry) leaves nothing. A call that
    has no row (the task list, plan mode) has no such line. Claude Code and
    Grok say that a call began; Codex (0.177) and Antigravity (1.6) say
    nothing before it is whole, so there the line still comes with it
    (`begunCalls.ts` in `chat/turns/` and in `cliAgents/claude/`,
    `noteGrokBegunCalls`). Its posts and its
    notices about the run come where they were made (a post made after the
    step in progress is under the line; a notice ends a run). Opened, each step is one muted row with an outline icon by its
    kind and what it is about (`sessionsActivityRow`, from the activity
    events the run already reports): thinking (brain), web search (globe),
    shell (terminal), file read (file), edit (pencil), any other tool
    (wrench). The classic view does the same, with its "Thinking" status
    until the first words or step. A member on a machine that has not taken
    its turn yet has the wait as its live line, with the machine's icon:
    "Waiting for Mac mini", or "Waiting for Mac mini · updating to <version>"
    while the machine's program updates (the User, 2026-12-22;
    `chat-machine-wait.ts`); its first step, words or status take that
    line's place, and the wait never shows again for that reply. A Claude Code member's reads, searches, listings, shell
    commands and MCP calls in a row are folded into one row there, as its
    CLI folds them (the User, 2026-11-25; `claudeStepFold.ts`): how many of
    each ("Read 2 files, called accord_agents 4 times, ran 3 shell
    commands"); on the desktop it opens to their rows. Edits, new files,
    fetches, web searches and subagents stay rows of their own.
    A step says what
    the member's own CLI says for it (`cliToolActivity.ts`, 2026-11-22: "Using
    Bash" told the User nothing): Claude Code's "Running <description in its
    -ing form, or the command cut to 50 columns>", "Reading src/a.ts",
    "Searching for TODO", "Update(a.ts)", "<server> - <tool> (MCP)"; Codex's
    "Running …" then "Ran …", "Read a.ts", "Search TODO", "Edited a.ts (+1
    -1)", "Called server.tool({…})"; a stored step with only the app's old
    word shows its detail (the command, the query, the path). A step's
    label is one line of at most 200 characters, its detail at most 1,800,
    and one reply's details 24,000 together (the oldest lose theirs first);
    a row whose label only names the kind of step keeps the line it shows.
    Arguments are kept as compact JSON, and a step of the app's own tools
    keeps no further copy of a body the app stores itself (a post, a
    request, the messages read; a Codex row's label keeps its one line of
    the call), while a refusal keeps its reason. Claude's ExitPlanMode and
    EnterPlanMode get no row: the CLI draws nothing at the call, and the
    plan card is ExitPlanMode's dialog.
    A message the User sends while a Claude member works, or a request
    delivered to it now, waits until its CLI hands it to the running step at
    the next tool result. From then the reply so far says its own "Worked
    for" above its steps, and the message's reply is the turn's one
    "Working for", counted from when the member took it (the User,
    2026-12-26; an approved exception, `docs/parity-requirements.md`); the
    member's own row, and how long its task took, count the whole turn
    (`turnBeganAt`, `sessionsTaskDurationMs`). The member's words, its posts
    and its notices about the run itself (a stalled provider, a re-sign-in,
    a background task running or finished: `chatActivityStandsAlone`) stay
    in the reply in order, never folded into a run; its turn's tasks
    follow as their rows. No status label, no "Thinking" word, no grouped boxes, no
    Stop or copy on a running reply (the composer stops it, also with
    text typed; a member's session head stops the member). A reply that
    has not started has no row (the User, 2026-11-25: as Claude does, no
    "Queued"); the message it answers has "Send now" and a × that takes the
    message back (`waitingMessages.ts`, desktop and phone). What another
    member or the main session asks of a member stands in the member's
    session as a message from another chat does (the User, 2026-12-26): a
    card "Message from the main session", its words whole, with the same
    "Send now" and × while it waits; its first task is such a message too,
    never folded. A request that waits for
    its member's turn has no reply yet: its item says the run it waits as
    (`ChatParticipantRequestItem.waitsAsRunId`, `waitingRequests.ts`), which
    every device reads, so one the member has not taken is never a second
    "Working". Its × takes it back as a message of hers (`takenBackLine`):
    the member goes on, never gets it, and its requester is told the User
    took it back, not that the member was stopped
    (`PARTICIPANT_REQUEST_TAKEN_BACK`); a request taken back or withdrawn
    leaves the session (`requestsLeftQueue`). Send now is not a
    Stop (`RunCancel.sendNow`): the message goes into the member's running
    turn the same way a request the main session delivers now goes there
    (`TurnQueue.joinRunningTurn`: Claude Code's live CLI, Codex's steer,
    agy's second prompt, Grok's interject), read after the current step, and
    nothing is cut (the User, 2026-12-02); a Claude Code member's plain send
    already goes into its live CLI, so a message waits there only behind a
    turn of its own (another member's request). A reply is cut for the
    message only when its CLI cannot take it into the running turn (always
    for Antigravity on a Gemini API key): it keeps what it wrote and ends as
    a turn that goes on (`turnContinues`), never "stopped by user".
    A member on another device gets it as `turn.sendNow` through the server
    (a server of an older program, which does not know it, gets `turn.stop`
    with `sendNow`, which it also never took for a Stop); the server's feed
    carries it in the form every program reads (a `turn.stop` entry whose turn
    says `sendNowRequestedAt`), so a machine not upgraded yet hears it too.
    A scheduled task's post is sent now by itself (the User, 2026-12-14):
    it goes into a busy member's running turn at once, Claude Code's too,
    and never cuts a turn: a CLI that does not take it there runs it after
    that turn (always Antigravity on a Gemini API key), with Send now under
    it (`postJoinsRunningTurn`). Posts that wait (behind such a turn, one
    that waits on a card of hers, or a compaction) go out all at once (the
    User, 2026-12-26): the first whose turn begins takes every other along,
    from any scheduled task and past whatever stands between them, in the
    order sent, up to 100,000 characters, and one reply answers them all
    (`sentTogether.ts` `otherPosts`; that reply names them in
    `combinedRequestMessageIds`, and follows up the request any of them was
    made for). A Stop of a Claude Code member sends `spare_background_tasks`,
    so its background agents keep running, as with Esc in the CLI (since
    2.1.329 a plain interrupt from a client ends them). In the
    composer Enter sends and waits, Cmd or Ctrl with Enter sends now, and
    Enter with nothing typed sends what already waits. A long turn's
    opened line draws its newest 50 steps (a folded row is one) under a
    muted "N earlier steps", which opens them, as a finished fold does; a reply that waited in the queue counts its
    "Working for" from its own turn's start (`turnStartedAt`). A run on a
    machine shows where it stands ("Preparing the workspace") as its
    current step until its first own step. The phone gets a reply's newest 12 steps, each one
    line of at most 120 characters, with how many earlier ones there were
    (`phoneSessionsActivity`; the live copy marks text that is only where
    the run stands, `liveStatus`), for a running reply in either view and a
    finished one in this view. A running Claude Code reply's newest fold
    names the step it is at (a notice after it, such as a background task
    finishing, does not count), with what that fold came to so far beside
    it (`activityLiveSummary`) for the opened list; a finished part of a
    turn that folds into "N steps" gets how many steps its rows stand for
    (`activitySteps`). On her biggest chat in this view (576 messages) these
    add 2.3 KB to a 649 KB page; a chat in the classic view gets no rows for
    its finished replies. A running reply's copy also carries its pieces in
    order (`activityOrder`, `phoneLiveOrder`): its words as where they sit in
    the text the phone is sent (the newest 12,000 characters; steps and posts
    made before that come first), each run's step count and newest rows
    (12 a run, 36 in all, the newest runs first), its notices as rows, its
    posts by id; at most 100 pieces, the words of earlier ones kept as one.
    A phone holding other text than the pieces were made for, or a server
    from before them, draws the reply as before (line at the top);
  - every finished reply says how long it worked T3 Code's quiet way,
    on the main timeline and in a member's session: muted "Worked for 44s"
    and a chevron, no pill; the chevron opens, in place, the same rows its
    turn showed while it ran (and the words it wrote between them, which
    its final text does not repeat), then its tasks; a reply with neither
    is the muted text alone; the classic view keeps its pill;
  - a turn that a member's answer, follow-up or card started names that member
    under its head line (the User, 2026-12-26): "Working for 5s", then
    "Handling message from" with the member's chip as in a message's text,
    then the steps; once over, "Worked for 6s", "Handled message from" and
    the steps folded; what the main session has to say to the User stands
    below, and nothing does when it ended silently. Each turn has its own
    block, several in a row are never put together. The chip opens the
    member's session. The wake-up's line carries `fromMemberIds`, the reply
    `handledMemberIds`. A post from another chat or a scheduled task has its
    own row already, so its turn has only "Worked for". The same on the phone
    (`chat-handled-from.tsx`, the phone's `sessions/turn-head.tsx`);
  - one icon at the top right opens the side panel (a running count on it,
    a dot while an Accord is open); the view switch is in the chat title's
    menu and the roster's popover is not shown. The side panel has no title,
    only its close button, as Claude desktop's right panel (the User,
    2026-11-21), and follows the unified Variant A flat layout (the User,
    2026-11-22 and Accord v2 `docs/design/side-panel-v2/`;
    `chat-members-panel.tsx`, `chat-agent-row.tsx`, `side-panel/`): 28px
    headers and single-line rows divided by subtle hairlines, with no middle-dot
    separators; the chat's Accords, a row each; then Tasks (when present);
    then collapsible Agents (open by default without tasks, folded by default
    with tasks, remembering explicit per-chat choices) with quiet running and
    waiting counters in the header, listing the sessions the main session
    delegated (never the main session itself, whose settings stay in its
    composer), one 28px line each: the provider's bare glyph with a dot only
    while its state matters, its only mark of it in the row (no state words
    there; the User, 2026-11-22): Running, the accent, the dot fading in and
    out with the app's own pulse (`chat-rt-pulse`, still for reduced motion);
    Waiting for you, amber; a session that ended (done, failed, stopped) or
    never worked has no dot, in History and anywhere else, its hover card says
    it (only the states `SessionsWorkStatus` has; Waiting for you also while
    its run is live when the User holds its turn: its CLI's tool permission, a
    connector sign-in, a Codex approval naming its run, or a choice or mention
    question of its that no newer turn of its went past
    (`sessionsMembersWaitingForUser`, `approvalHoldsTurn`); a request that
    returns at once, such as a script, a role or a member, does not; its task
    rows and its session's header say the same, and the phone reads it from its
    permission cards' `requesterParticipantId` and `holdsTurn`), the title on
    one line, and muted at the end how long it runs ("8m", T3 Code's compact
    time) or worked (one waiting for the User: from its turn's start to when it
    began to wait), the same on every row; no model in a row (the User,
    2026-11-22): its model and effort are in its hover card, its state in words
    in its hover card and its accessible name. The phone's side panel draws the
    same rows, without Stop all. Hovering a row that runs shows a quiet square
    Stop in the time's place (only while it runs: one waiting for her is
    stopped from its session or answered); there is no Stop all. Hovering a row
    shows, to its left, T3 Code's card: the title, CLI, model, effort (or
    "Default effort"), access mode (and a non-generic role), the state, full
    time, "N background tasks", then what it does now (its newest step) or how
    its task ended (its reply's first line, or why it failed). While another
    delegated agent runs or waits for the User, ended agent sessions fold under
    a single "History" subfold inside Agents (keeping its count visible),
    alongside removed agent sessions (`sessionsFormerMembers`); when no
    delegated agent is active, finished sessions stay directly under their
    provider. Below Agents come Changes (latest reply with recorded file changes across the whole
    chat), Pull requests (chat and task links plus unambiguous local branch
    PRs, capped at 4 rows with Show all), Background tasks (chat-wide running
    background work across the main session and subagents), Papers (static
    28px header with `+` when empty), Attachments (collapsed by default, hidden
    when empty, fixed right hover slot), and MCP servers (CLI-reported runtime
    surface only, collapsed by default). A member opens its **whole session** in
    the same panel (Back to the list) with its … menu in its header and a
    composer that writes to it only; a removed member's session is read-only;
  - the word "members" is never shown (desktop and phone): "Side panel",
    "Back", "Close";
  - no threads UI: every message has one place (`sessionsViewLane`); the
    main session's answer to a member's question is in that member's
    session from its first token (told by the request it answers, before
    its reply id is set), and its "Replied" row on the main timeline;
  - a finished message shows no member state; its time is with its controls
    on hover. A reply still being written has its "Working for …" (above);
  - a task's state is not taken from the member's earlier stopped or failed
    turn while the task waits (queued, a machine preparing);
  - no turn-finished note ("<X> finished answering"), the main session's
    own included (`isSessionsHiddenTurnFinishedNote`); the classic view
    keeps them;
  - what the app itself writes names nobody by handle (the User,
    2026-11-21: "so that I never see this crap '@main' anywhere in the
    UI"): the notices, a failed or stopped reply's own lines, the cards
    (approvals, choices, removals, sign-ins, scheduled tasks), the status
    line, task rows, Accord and document notes, reactions, Activity rows and,
    on the phone, its cards, alerts, stream view and chat list name a member
    by its task's title (in quotes inside a sentence) and the main session by
    nothing: a sentence about it loses its subject ("Stopped before it
    returned a response.", "The copy may include what was done after you
    tapped Fork: …"), a "who" line shows no name, a list leaves it out. The
    words are stored as members read them and worded when shown, by one rule
    on the desktop and the phone (`sessionsViewText`, `sessionsViewReplyText`,
    `sessionsViewSummaryText` in `src/shared/sessionsViewText.ts`), so the
    classic view keeps every handle; what a member wrote, a tool's request
    (a command) and anything quoted stay as written. The same holds for search
    results (a member's message shows no author), Activity rows (no avatar:
    the member's provider logo), an add-member card (no handle field or
    avatar picker; the handle is still made underneath) and the urgent
    alert's Telegram message and call (her server names a member by its task
    and the main session by nothing). No label names the main session
    either: in a member's session its task is "Task" and its answers carry
    its provider's logo; Stop is "Stop"; the New chat note says which CLI
    runs the chat;
  - an urgent alert's card stands on the main timeline whichever member
    raised it, and stays in that member's session too; Got it (or the cross)
    in either place folds it in both, on the computer and the phone (the
    User, 2026-11-27: the card must reach her in any case, and what she has
    to see is on the main timeline; `isMainTimelineAlertCard`);
  - a member's finished reply that changed files stands on the main
    timeline as one row (the User, 2026-12-06, as Orca shows a finished
    agent): the member's logo, its task title, "Turn finished" (or "Turn
    failed"), how long it worked and a chevron that opens the member's
    session at that reply, with the reply's "N files changed" card under
    it (`isMainTimelineMemberChanges`, `ChatSessionsChangesRow`;
    `docs/file-changes.md`). Desktop only for now: the phone keeps
    `isMainTimelineMessage` and shows neither the row nor the card;
  - the Accord: above the composer one quiet line (Accord · its name ·
    where it stands) that opens the whole card in the side panel; the
    classic view keeps the pinned card. That line is the newest Accord's,
    once it has a document. The side panel, and the phone's Sessions sheet,
    list every Accord that is not over, the newest first, from its launch
    on (the User, 2026-12-30: two ran and neither was there;
    `listedAccordsOf`), her cross above the composer or not, and the chat's
    newest one also when it is finished (on the phone until she closes it).
    Before its document a row is its subject's first line and "Drafts 0/2".
    Such an Accord is listed only while it goes on (`accordLaunchGoesOn`):
    its facilitator's reply in the launch's thread (or in that of a message
    that joined the turn) runs or waits in the queue, or the facilitator is
    to be called on it again (answers to its request, a card for the User,
    its own compaction). With a document it is over once every signature is
    in or the document is archived;
  - pages: the main timeline stops loading older pages by itself after two
    pages that added nothing to it ("Load older messages" goes on); "Load
    older" in a member's session goes on until a message of that member
    arrives or the chat's start, six pages at most.

## New chat

A new chat opens in the sessions view (`newChatViewFor`).

**Settings → General → New chats** (the User, 2026-11-22: "для нового режима
— это просто должна быть секция в settings с дефолтными значениями
провайдера, модели и вещей типа этой"; mockup `general-new-chats`): a section
of the General page between Local CLI setup and General, one card. Its words
name no main session.

- **Provider**, "The CLI a new chat runs on." (`assistantProviderKind`, the
  setting the Chat Assistant used; the provider's glyph in the select).
- **Model**, "From <CLI>'s own model list.": the model the CLI runs by
  default first, named (the composer's model menu's list:
  `defaultModelOf`/`explicitModels`), then the others.
- **Effort**: "Default" (with the effort her config sets, when it sets one)
  and the model's efforts; a model without the chosen effort takes the CLI's
  own.
- **Mode**: exactly that CLI's own permission modes as the composer's mode
  control lists them (`chatAccessModes.ts`), its description naming them
  ("Claude Code's modes: Manual, Accept edits, Plan, Auto.", and
  Antigravity's note); none chosen, the one her config starts the CLI in
  where a new chat runs. Codex's Full Access asks Codex's own "Enable full
  access?" first. Codex's Plan mode stays a New chat toggle.
- **Runs on**: This Mac (This computer elsewhere) or one of her machines
  (Settings → Machines' list); a machine no longer set up is this computer,
  and so is any added provider chosen on New chat (its key is this
  computer's: members on one run here only). Codex's Full Access is not
  started on a machine whose program cannot run it (the mode its CLI starts
  in there instead, on the computer and the phone alike).
  The computer's New chat sets it as its Runs on control sets that machine
  when chosen there (`newChatDesktopStart`): a machine on her AWS instance
  as Cloud run on that instance (its first turn makes it ready and copies
  the project), another machine as its own; the phone puts the main session
  on the machine, as its Runs on does.
- **Compact without asking**, a switch, on by default: in every chat, old
  and new, at once (the User, 2026-12-03; until then it only seeded a new
  main session's `requestCompaction`), every member's right to compact its
  own context without a card (`CompactionRight`, `compactionRightNow`:
  on, `allow`; off, `ask`). Two of her answers about one member in one chat
  stand over it, as a CLI's allow and deny rules stand over its permission
  mode: `deny` (Not now with "Don't ask again in this chat", or Deny in its
  settings) always refuses, and Compact with "Don't ask again in this chat"
  on its own card (`compactsByHerAnswer`) lets it compact without a card with
  the switch off too. Every turn reads the switch, so a flip reaches running
  and resumed sessions as "Your access changed" with their tools; the tools
  read it again when called; a machine reads it as the computer published
  it, and the server gets it with her member rules (`compactWithoutAsking`).
  With the right a member is told when to compact on its own (before a new
  task, before the next stage of a big one); after its compaction the app
  calls it again (docs/chat-roles-and-participants.md). Asked on a card, it
  is told nothing about compacting: no section, no per-request line; the
  tool stays, and a call shows her card. The main session also compacts
  other members (`app_chat_compact_participant`, the User, 2026-11-26):
  with the right at once; asked on a card, it is told nothing about it, and
  a call (its own, or because she asked for it) shows her the same
  compaction card naming that member, "Compact @x's conversation?", on the
  desktop and the phone, and her Compact runs it (the User, 2026-12-03);
  denied, it does not get the tool. That card's "Don't ask again in this
  chat" means what it means on the main session's own card: its compaction
  requests in this chat, its own and other members' (Compact: without a
  card; Not now: turned down). A member's own "Request compaction" row
  (adding a member, a role's defaults) offers As in Settings and Deny; a
  stored Allow or Ask reads as As in Settings, and its value says what the
  member does now. A member's Mode in its hover card names her answer on
  its own card when it stands over the switch, so the right it runs with is
  never hidden (`chat-compaction-right.ts`; the User, 2026-12-03). With the
  right, before it gives
  more work to a member whose last turn ended over an hour ago and whose
  context is over 100,000 tokens, it compacts that member first with
  instructions naming what the work needs, because the member's prompt cache
  is gone and its next turn would re-read the whole context at full price.
  It looks the member up itself (`app_chat_get_participant_activity`) before
  giving it work; the app does not list such members with its messages (the
  User, 2026-12-01: she asked that the main session can check and decide).
  It is the User's `@x /compact <instructions>`, wherever the member runs;
  the line says "@main compacted @x context. Focus: …".
- **Manage scheduled tasks without asking**, a switch, off by default (the
  User, 2026-11-25; called "Create scheduled tasks without asking" until
  2026-12-01): while it is on, in every chat, old and new, the main
  session and every member in a mode that runs commands without asking her
  (Auto, Claude Code's Auto, Codex's Approve for me and Full Access, Grok's
  Auto-review and Always-approve, Antigravity's Auto mode) create, change,
  switch on or off and delete scheduled tasks without a card
  (`managesScheduledTasksItself`; the User, 2026-11-30, after the switch did
  nothing in chats made before it and for members: «Только если в auto,
  approve for me и тп»; and 2026-12-01: one rule for every action, «Почему
  создание и удаление должно идти без карточки, а изменение через
  карточку?»). Its `app_scripts_request_change` is applied at once (status
  `created` for a new task, `applied` for any other change); the chat shows
  the used card's line ("Created", "Updated", "Switched on", "Switched off",
  "Deleted"), from a machine too (its card is raised and answered by the
  machine itself, `taskCreatedAt`, so nobody is asked). A change made without
  a card cancels a card still waiting for a new version of the task, as a
  newer card does (a switch also an older switch), and a deletion every card
  still waiting for it.
  When the chat cannot record such a change, it is undone as far as it can
  be (a new task removed, a changed one switched off, a switch put back as
  it was; a deletion stays) and the member's tool error says where the task
  stands. A task that needs keys (a new
  one, a change that names a key not saved yet, or switching on one whose
  key is no longer saved) still waits on its card, where she enters them; every mode that asks before a command (Manual, Accept edits, Ask
  for approval, Default, Normal), Plan (Codex's too), Read Only and a member
  with a deny rule for commands (which the task would get around) ask.
  Turned off, every chat asks again, on every device. A member
  the main session made runs with rights capped by the main session's, so it
  changes one without a card only when it runs commands then; what the
  member is told is decided the same way (`withSchedulingWhileOn`). The stored
  right (`scheduleWithoutAsking`, given to a new chat's main session) is no
  longer what decides; no member, machine, card or saved member gives it
  (`chatAgentPermissionsFromAgent`, `hubMachineScope`).

Changing the provider takes model, effort and mode back to that CLI's own
(`newChatDefaultsForProvider`); where it runs, compaction and scheduled
tasks stay. Model,
effort and mode apply only while a new chat runs on the CLI they were
chosen for, on its own sign-in (`newChatMainSessionStart`); an added
provider or another CLI chosen on New chat starts from its own. The rights
to ask and add members are not settings: the main session's role always
gives them. Stored as `AppSettings.newChatDefaults`
(`src/shared/newChatDefaults.ts`, normalized on read: anything missing or
invalid is the CLI's own); existing chats keep their own settings.

New chat's controls start from these (`newChatMainSessionParticipantConfig`
with `newChatMainSessionStart`); a choice there is that chat's only and
never changes Settings. The computer's `createConversation` gives the main
session the compaction and scheduled-task rights Settings names (the screen
has no control for them). The phone's New chat offer carries the same main session
(`ensureMainSessionParticipant` with `newChatDefaults`): its model, effort,
mode, machine, compaction and scheduled-task rights; the phone's controls start from it
(`newChatLeadStart`) the way the computer's start from Settings, another
provider from its own, and a choice made there wins for that chat.

- **Sessions view** (the User, 2026-11-21: "как в T3, выбираешь просто
  провайдера и модель"): no members picker, no avatars, handles or
  "members" on the screen. Its composer has the main composer's controls
  (model with the provider's glyph, effort, permission mode, Codex's Plan
  mode, where it runs once a machine exists); the model's menu lists the
  providers first: every ready CLI and every added provider whose CLI is
  ready and which has its key (`mainSessionProviderOptions`). The default provider is Settings →
  General → New chats' Provider (`resolveMainSessionProvider`), or, with no
  CLI signed in, the first added provider in that list, so an API key alone
  starts a chat; the
  controls' choice is for that one chat and never changes the setting. It
  stays with the unsent New chat, as its text does, when the User opens
  another chat or Settings and comes back and when she quits the app, until
  a chat is made from it (the User, 2026-12-02;
  `src/renderer/app/new-chat-draft.ts`). What was set
  for one provider (model, effort, access, where it runs) is dropped when
  another is in effect, also between visits. An added provider runs on this
  computer only (`runsOnThisComputerOnly`): choosing one after a machine
  returns the chat here, and "Runs on" shows Cloud run and the machines
  dimmed with the reason, on the computer and the phone and in a member's
  settings alike. A chosen or shown provider
  that stops being ready is said on the screen and the send is refused,
  never made on another one silently; so is a chosen machine that is no
  longer set up. The
  chat is made with that main session alone; an @handle in the first
  message picks nobody. Folder and attach stay. The folder stays with the
  unsent draft too: New chat comes back in the folder chosen there (its
  menu, Browse, a branch switched there; without a folder too), else in
  the one it showed while it holds anything unsent; with nothing unsent it
  opens in the open chat's folder as before, and a project's New chat in
  that project.
- The classic New chat with its members picker is no longer reached
  (every new chat opens in the sessions view since 2026-11-22).
- **The phone** gets the same from the New chat offer
  (`HubNewChatOptions.mainSessionProviders`: each provider with its
  default model's name, its models, at most 24, and efforts;
  `newChatProviderOffer`), shows a chip and sheet with the same choices
  (the permission modes under the CLI's own title, with the same names and
  descriptions from the one shared table, Codex's Plan mode as a toggle
  row, Antigravity's note, and Runs on where a machine exists), and makes
  the chat with the offered main session on the chosen provider, model,
  effort, mode and Plan mode (`newChatMainSessionFor`). An offer from a computer from before has no
  list: the chip shows the offered main session's CLI. The offer never
  waits for a model list: each provider goes with the list it last had,
  read again in the background (a good one after 10 minutes, a failed one
  after a minute, a failure never replacing a good one), and a list that
  changed publishes the offer again. A provider the phone chose that is
  not ready on the computer when the chat's first turn runs says so in the
  reply ("@main cannot start on this computer: …").

The placement rules are in `src/shared/mainSession.ts` and are the same on
the desktop and on the phone.

## Fork to new chat

The User, 2026-11-21 ("форкнуть любого участника в качестве оркестратора
нового чата"): any member of any chat (a main session, a member it made, a
member of a chat from before with its Assistant) can be copied into a new
chat as that chat's main session, with everything it knew
(`src/shared/forkToNewChat.ts`).

- Offered as "Fork to new chat" in the sessions view in a member's … menu
  (its session's header) and, for the main session, in the chat title's
  menu, and as a fork button on its card in the classic roster. Disabled,
  with the reason, for Grok (no fork) or Antigravity on a Gemini API key
  (print mode), a member that never ran (no
  session), one waiting for a machine, one on an added provider Settings no
  longer has (its copy would run on another provider), one on a machine
  whose program is older (Upgrade runtime) or has never greeted this
  computer, and one on this computer whose CLI is not ready.
- On the computer it is also "Fork" in a chat's right-click menu in the
  sidebar (a chat that is not archived), for that chat's main session, open
  or not (`SidebarSessionContextMenu`, `useChatForks`): the open chat
  is judged as shown, any other by its newest messages as saved, read as the
  service reads its source (`FORK_SOURCE_MESSAGES`); the item stays disabled
  while that read runs, then shows the same reason as above. A chat from
  before without a main session shows it disabled ("This chat has no main
  session. Fork one of its members instead."). A refusal of a chat that is
  not open comes as a notice, never as the open chat's error. The phone's
  chat list has no such item.
- On the phone, in the sessions view it is in the title's menu: for the main
  session on the main timeline (under the chat's view), for a member on its
  own screen (the title opens that menu there; the side panel stays on its
  icon). In the classic view (a chat from before with its Assistant) it is a
  small fork action at the end of each member's row in the members sheet, as
  on the computer's roster card; a tap opens the same item under that member
  (what it makes, or why not; a phone has no tooltip) and a tap on the item
  makes the chat. Opening the menu or the item reads `GET /v1/phone/new-chat?forkOf=<chat>&
  participantId=<member>`: the server adds the member and the chat's main
  session as it holds them (never a session a move hands over) and whether
  the member has a finished reply there; the computer's New chat offer
  carries `fork` (why each of its CLIs cannot run a member now, each
  machine's program by its last hello, the main session's role's rights).
  The phone judges with the same `forkToNewChatUnavailableReason` and
  words, the member as it runs (`memberAsItRunsNow`), and makes the main
  session with `forkedMainSessionFor` (the computer's own result, checked by
  a test), then queues `conversation.create` and the intro line like its New
  chat and opens the chat at once (unless she left the chat while it was
  made: below). A server or computer from before says it
  must update. "Ran" for a member on a machine is one rule everywhere
  (`isFinishedMemberReply`: a finished reply, an error too; never one still
  being written nor a placeholder shown for a turn elsewhere), and the
  server reads its copy of the chat by it. One narrow difference: the phone
  cannot see a member's session record, so it applies that rule to a member
  on the computer too; one whose session was dropped since is offered, and
  its fork starts clean and says so (below).
- The new chat is made through the same path as every new chat
  (`createConversation` with `forkOf`, saved and so put on the User's server):
  titled "<chat> (fork)" until its first reply names it, in the member's
  project, in the sessions view, with one member: its main session on
  the member's provider, model, effort, access (its CLI's mode and what it
  may read, edit, run and reach, and whether it compacts without asking, as
  it runs now; never Settings → General → New chats: the User, 2026-11-22, a fork
  of a member allowed to compact is not asked) and place (this computer or
  the same machine: a fork never crosses devices), with the main session's
  role and its say over members, marked `ChatParticipant.forkOrigin`
  (written only by the computer; her server keeps a machine from writing
  it). The chat opens at once with its composer focused (unless she has gone
  elsewhere by then: below); the member and its
  chat are not touched. Making it checks only the CLI its main session runs
  on: a member on this computer has its own CLI checked (a check less than
  30 s old reused, otherwise that CLI alone, never every CLI); a member on a
  machine none (`forkReadiness`, `CliReadinessService.refreshKinds`). When
  the check still takes a moment (reading the computer's environment first),
  a "Forking to a new chat…" notice shows after 150 ms until the chat is made.
  When she has gone to another chat or screen by the time it is made (a
  chat opened from the sidebar, search, Activity or a notice; New chat;
  Activity; Settings), that stays on screen and keeps the keyboard: the new
  chat is listed and a notice says "Forked to a new chat: <title>" with Open
  (`stillHere` in `forkChatParticipantToNewChat`; told by what the latest
  open request was for, `openConversationTargetRef`, since Back from Activity
  and a click on the open chat count as requests too); a refusal is then a
  notice too, not the error banner of the chat she opened. Open takes the
  keyboard to the fork's composer (at once when it is already on screen);
  opening any other chat first drops that request, so it never fires on a
  later visit (`composer-focus-request.ts`). The fork frees New chat as soon
  as its chat is made or refused. On the phone,
  where the tap waits on her server for up to 4 s, the same: gone from the
  chat, she stays where she is and the new chat is in her list
  (`stillInForkedChat`; the phone has no notices).
- Its first turn (on the device it runs on) reads the member's session from
  the member's chat there (`startFromForkOrigin`; only that chat's session
  records) and forks it as a delegated fork does (`forkFrom` with the source
  chat's id). It is told it is the new chat's main session, not a member,
  with the main session's role instructions, once: later messages are her
  words alone (the note stays in the copy's context, and once the CLI
  compacts it renders the main session's own instructions). A
  main session that already answered never becomes a copy again. A member
  that moved to that device and whose session still waits on her server is
  taken first, as its own next turn would take it. When the member's session
  is not on that device, it starts clean and says so before its turn runs
  ("@main could not start from a copy of @x's session in the chat "T":
  that session is not on your computer / the cloud machine @main runs on,
  so it starts a clean session."; when its provider was changed since,
  "@main now runs on Codex, not Claude Code"); when the CLI cannot copy it,
  the turn starts clean as a delegated fork's does (below: her message
  still gets its reply), said the same way. Every notice of
  a fork (this one, a clean start, the "may
  include" line below; a delegated fork's too) is said by `postForkNotice`
  twice over: as a line in the chat (a system message on the "system"
  thread, id `fork-notice-<kind>-<member id>`), which goes to her server
  with the chat and so reaches every device, a fork run on a cloud machine
  or asked from the phone too; and, as before, as a chat warning on the
  device that ran it, which stays there. Open: the chat's timeline shows no
  system line on any device (`isChatMessageHiddenFromTimeline`, and the
  phone's timeline by the same rule), so today the User sees only that
  warning, on the device that ran the fork; showing the line on the
  computer and the phone needs a look of its own (and her server holding
  its writer to the member's device). Each is written once per member and
  kind (her server refuses a second line with that id), so a turn run again
  after a restart or handed over again says nothing more. The member's chat
  is read without its messages (its metadata and newest messages).
- The copy is what she saw when she tapped Fork. The User, 2026-11-21, on
  her card "When should a fork copy the member?": "When you tap Fork — Like
  the CLI: the copy is exactly what you saw at that moment; beta.3 comes out
  a little later." So the copy ends with the turn of the member's last reply
  that ended a turn of its CLI, and whatever the member did after the tap is
  not in it:
  - Every reply that ends a turn records where its CLI session stood then
    (`ChatMessageMetadata.sessionCut` `{ sessionId, at }`, written by the
    device that ran the turn): Claude Code, the uuid of the turn's last
    assistant message on its stream (not a subagent's); Codex, the turn's
    id (a goal's last turn); Antigravity over ACP, the last `messageId`
    (`step-<step_index>`) on `agent_message_chunk` / `agent_thought_chunk`.
  - At the tap the device making the chat records that reply in
    `forkOrigin.seen` (`{ messageId, sessionCut?, finishedAt? }`,
    `forkSeenReplyOf`): the member's newest reply that ended a turn
    (`isMemberTurnEnd`: a finished reply with `workedMs` or `sessionCut`,
    which only a turn's end sets; never a post, a request or an Accord
    launch written during a turn, nor a reply whose turn went on in the next
    message's reply (`turnContinues`: her message joined the running turn,
    or Send now; it records the point it stopped at, mid-turn), so a turn
    still running at the tap is left out with what it posted). The computer and her server read it by
    the same query (`StorageService.conversationLastTurnEnd`); the computer
    reads it first, before its checks. The phone takes her server's
    (`HubPhoneForkSource.seen`), read again when she taps (a reply that
    finished while the item was open counts; out of reach within 4 s, the
    read from when the item opened), and writes the same field through
    `forkedMainSessionFor`.
  - At the first turn the device that holds the session names the point
    (`forkCutFor`): the recorded one, in the session the reply was in (when
    the member's session changed after the reply, that earlier session is
    copied up to it, if it is still on that device); for a reply from
    before `sessionCut`, by time on the clock of
    the device that ran it (`finishedAt`, its turn's start plus `workedMs`):
    Claude Code, its last assistant message written by then; Codex, its last
    finished turn that started before then (Codex's turn ids are UUIDv7),
    or, for an id that does not say, completed by then to the second;
    Antigravity, the highest `PLANNER_RESPONSE` `step_index` written by then
    in `transcript.jsonl`.
  - Claude Code forks with `--resume <member's session> --fork-session
    --resume-session-at <uuid> --session-id <new>`, after reading the
    transcript a line at a time (`claudeForkCut`; her longest, 113 MB,
    reads in about 0.4 s with no pause of the app over 12 ms); a compaction
    after the point, no point (the CLI does not load a message before a
    later compaction and refuses it), unless nothing but `/compact`s came
    after it (their boundaries, summaries and the command's own lines) and
    the last of them kept it as it was (`compactMetadata.preservedMessages`,
    which holds the last message before a `/compact`): the CLI loads that
    message after the compaction's summary, so the point is given and the
    copy is what she saw, compacted, with no line; refused after all, the
    whole session and the line, which names the compaction. A compaction the
    CLI made itself (`trigger` "auto", or one naming the turn it ran in)
    never counts: it ran during a later turn, whose prompt it may sum up. Codex forks with `thread/fork`
    `lastTurnId` (inclusive; a later compaction does not stop it), reading
    the thread's turns newest first (`thread/turns/list`, no items) for a
    reply from before. The point is given even when nothing follows it yet:
    the copy is then all of it, as before this rule, and a turn the member
    starts while the copy is made stays out. A point on a tool call whose
    result never came (a stopped turn) is fine: Claude Code fills it in as
    missing (checked). Antigravity over ACP (`agy >= 1.5.28`, checked on
    1.6.1) forks with `session/fork` (`_meta.jetbrains.air.fork.messageId`
    for a per-turn cut; falls back to whole-session `session/fork` with a
    missed-cut notice if the step is refused or its earlier session is gone);
    Antigravity on a Gemini API key runs in print mode and cannot fork.
  - When no point can be named (no reply that ended a turn, it is not in
    the session on that device, the earlier session it was in is gone,
    Claude Code compacted the session after it, Codex could not list the
    turns, the CLI refused the point or does not know the flag), the whole of the
    member's session is copied, as before this rule, and a line in the chat
    says so before the turn's reply (Codex once its copy is made, Claude Code
    once it has read the transcript; the turn may last hours, and the app may
    stop during it): "@main's copy of @x's session
    may include what @x did after you tapped Fork: <why>." (`postForkNotice`,
    above: a line in the chat and a warning on the device that ran it).
    Never a clean start: the copy keeps what she saw, the line says what may
    be more. A `/compact` after her last reply that kept it (above) gives
    no line; a compaction the CLI made itself during a later turn does. A
    source that is gone gets no copy and no such line, only the clean
    start's (a Claude Code session whose transcript is on no folder of
    this device is not said to be copied whole; Codex's "could not list the
    turns" waits for `thread/fork` to answer).
  - Checked 2026-11-21 on throwaway sessions: Claude Code 2.1.329 forked at
    the first of two turns ("remember APPLE", "remember BANANA") answers
    APPLE only, in one-shot and in stream-json (warm) mode, the source
    untouched; an unknown uuid and a uuid before a later `/compact` are
    refused ("No message found with message.uuid of: …"). Codex 0.155.1
    `thread/fork` with `lastTurnId` of the first turn answers APPLE, also
    after a later compaction; an unknown turn is refused ("turn not found").
    Through the app's own runner (`CliAgentRunner.run` with `forkCut`) on
    the same sessions: the recorded point and the reply's finish both give
    APPLE for Claude Code and Codex; an unknown point gives "APPLE and
    BANANA" and the reason. A Claude Code fork at a tool call with no
    result answers that the result is missing. Claude Code 2.1.329 forked
    at the last assistant message before a `/compact` (which that
    compaction kept) answers both words from the compacted session: its
    copy is the compaction's summary, that message and the new prompt, the
    `/compact` lines after it dropped.
- Fork from here (agreed through the main session, 2026-12-18; the computer
  only, every CLI Fork to new chat copies: Claude Code, Codex and, since its
  session fork, Antigravity over ACP): Fork to new chat cut at one message instead
  of at the member's newest turn. A fork button beside Copy under her message
  sent to one member, and under a member's reply that ended its turn
  (`forkFromMessageMember`: never a post or a request written during a turn,
  a reply whose turn went on in the next one, a reply still being written, a
  line, a message to several members), copies
  that member: the main session on the main timeline, the member in its own
  session (`ChatMessageForkButton`, `ChatMessageForkContext`,
  `useChatForks`). Its hint says "Fork from here: a new chat with
  everything up to this reply." or "Fork from here: a new chat with
  everything before this message. The message waits in its composer.";
  disabled, "Fork from here. <reason>". It is made, said and opened as Fork
  to new chat is ("Forking to a new chat…", "Forked to a new chat: <title>"
  with Open), and the new chat opens empty.
  - Where it cuts (`forkFromMessagePoint`; the service reads the whole chat
    as saved by the same rule, `StorageService.conversationForkPoint`,
    checked by a test): under a reply, with its turn; under her message,
    with the member's last turn that ended before it (one that joined a
    running turn leaves that turn out, as Fork to new chat does a turn still
    running), and her message waits
    unsent in the new chat's composer as she wrote it
    (`leaveForkedMessageInComposer`): its text with the caret after it, the
    skills and project files she picked, and its pictures and files, read
    from the chat forked from (loading until read; one that cannot be read
    stays with "Could not copy this image from the message you forked
    from." and holds the send until she removes it); before the member's
    first turn, the new chat's main session is the same member
    with a clean session (no `forkOrigin`, so "has not run yet" does not
    apply).
  - Refused when known in advance: Fork to new chat's reasons (Grok and
    Antigravity on a Gemini API key keep theirs); for a member on a machine whose program does not
    say it keeps the cut (hello `exactForkCutSupported`), on every message
    of it, since it would copy past the message: "Its machine runs an older
    program that cannot fork from a message. Upgrade its runtime in Settings
    → Machines." (its Fork to new chat stays); for Claude Code, a compaction of its session after
    the point with a turn after it too (`forkFromMessageRefusal`): "Its
    session was compacted after this message, so it cannot be copied up to
    here." The button is judged by the messages on screen; the service judges
    again when it is chosen.
  - At the member's newest turn it is Fork to new chat exactly (a point the
    CLI cannot keep copies the whole session, with the "may include" line).
    Before it (`forkOrigin.exactCut`, `forkFrom.cut.exact`), a point the CLI
    cannot keep makes no copy, since a whole one would hold what came after
    (`forkCutRefused` for Claude Code; Codex's `missedCut` and Antigravity's
    `forkSession` throw): the turn
    starts clean in the same turn, as a copy that failed does, and the chat
    says "@main could not copy @x's session up to the message you forked
    from (<why>), so it starts a clean session." (the sessions view: "Could
    not copy the session up to the message you forked from (<why>), so it
    starts a clean session.").
  - The phone has no Fork from here yet (`forkOf.messageId` comes only from
    the computer).
- Claude Code 2.1.329 forks a session from another folder as well as from
  its own (checked 2026-11-21); the new chat keeps the member's project so
  the copy works in the folder it knew.
- A machine says it can do this in its hello (`forkToNewChatSupported`, and
  `antigravityForkSupported` for Antigravity ACP forks). Older machines that
  only send `forkToNewChatSupported` continue to fork Claude Code and Codex,
  and show Upgrade runtime for Antigravity members.

## The CLIs' modes: evidence (2026-11-22)

Verified in the installed CLIs, the way the User sees them:

- Claude Code 2.1.330: `claude --help` lists `--permission-mode` choices
  acceptEdits, auto, bypassPermissions, manual, dontAsk, plan; the binary's
  mode table titles them Manual, Plan, Accept edits, Bypass Permissions,
  Don't Ask, Auto, maps `manual` to its internal `default`, and its
  Shift+Tab cycle goes Manual → Accept edits → Plan → (Bypass, only when
  started with `--allow-dangerously-skip-permissions`) → (Auto, where the
  account has it) → Manual; Don't Ask is not in the cycle. `claude -p
  --permission-mode default` and `… manual` both run (Sonnet). The Claude
  desktop app (6.28899.6) lists Code sessions' modes as Manual ("Always ask
  before making changes"), Accept edits ("Automatically accept all file
  edits"), Plan ("Create a plan before making changes"), Auto ("Claude
  handles permission decisions"), and Don't ask / Bypass permissions only
  when switched on; its chats (her screenshot) word Manual and Auto
  differently ("Claude asks before using new tools or opening new sites.",
  "Claude runs on its own and pauses to ask if anything looks unsafe."). Its
  model menu shows the newest of each family first and the rest under
  "More models".
- Codex 0.155.1, its TUI in a pseudo-terminal: `/permissions` ("Update Model
  Permissions") lists 1. Ask for approval, 2. Approve for me, 3. Full Access,
  with the descriptions above, with or without `-s read-only` (Read Only
  stays in its binary's presets). `/plan` "switch to Plan mode"; Shift+Tab
  toggles "Plan mode (shift+tab to cycle)" and back ("Model changed to …
  medium for Plan mode"). Through `codex app-server`: `turn/start`
  `collaborationMode` plan produced a plan and no file, kept the thread's
  developer instructions, and stayed on for the next turn until Default
  was sent; `sandbox: danger-full-access`, `approvalPolicy: never` wrote a
  file outside the workspace without asking. The User's own config
  (`approvals_reviewer = "guardian_subagent"`) marks Approve for me current
  in her terminal.
- Antigravity 1.5.14, its TUI: Shift+Tab cycles Auto mode ("Auto mode:
  edits & safe commands auto-approved") → Plan mode ("Plan mode: research &
  plan only") → Default (no line) → Accept-edits mode ("Accept-edits mode:
  file edits auto-approved") → Auto mode; `/config` → Agent Mode describes
  them ("'default': standard behavior. 'accept-edits': auto-approve file
  edits, prompt for commands. 'auto': auto-approve edits and safe commands,
  prompt on irreversible actions. 'plan': research and plan without making
  changes"). Her config starts it in auto.

## Start defaults, Full Access and Plan members: evidence (2026-11-22)

- Codex 0.155.1 `codex app-server`: `model/list` marks `gpt-6-luna`
  (GPT-6-Luna) `isDefault`; `config/read` on her config answers
  `model: gpt-5.6-luna`, `model_reasoning_effort: low`,
  `approvals_reviewer: auto_review`, no approval policy or sandbox; her
  terminal (`codex`, update check off) shows "gpt-5.6-luna low" and its
  `/permissions` marks "2. Approve for me (current)". `config/read` takes
  a `cwd` for project layers; a `profile = …` key in config.toml is
  refused ("legacy `profile` config is no longer supported; use
  `--profile`"), so a profile applies only with `--profile`, which neither
  her plain `codex` nor the app passes. A turn's `turn_context` (its
  rollout) shows `model: gpt-5.6-luna`, `approvals_reviewer: auto_review`
  and, with a collaboration mode that carries `reasoning_effort: null`, no
  effort at all; with her config's `low` sent, `low`, as her terminal's
  turns show.
- Codex's terminal, `/permissions` → Full Access, shows "Enable full
  access?", the body above, "1. Yes, continue anyway  Apply full access for
  this session", "2. Cancel  Go back without enabling full access", "Press
  enter to confirm or esc to go back"; with `-c
  notice.hide_full_access_warning=true` it asks the same.
- Claude Code 2.1.330 in stream-json: `initialize` answers
  `current_permission_mode` (`acceptEdits` with `permissions.defaultMode:
  acceptEdits` in the settings it reads); `get_settings` answers
  `applied: { model: "claude-sonnet-5-5", effort: … }` for `model:
  "sonnet"` or `ANTHROPIC_MODEL=sonnet`, while `initialize`'s "Default
  (recommended)" row still resolves to Opus 5.5.
- agy 1.5.14's changelog: "Changed the default `Agent Mode` from Default to
  Auto: sessions with no saved mode, including headless `-p` runs, now
  start in Auto wherever Auto mode is available and in Default elsewhere
  … choose Default for `Agent Mode` in `/config`, which saves
  `"agentMode": ""` to `settings.json`." Auto mode is available on Linux
  and macOS.
- Subagents of a session in Plan, both CLIs' own: Claude Code's docs
  (code.claude.com/docs/en/sub-agents): "When the main conversation is in
  `plan` mode, the subagent stays in plan mode whichever `permissionMode`
  you set, unless it runs as an agent team teammate." Seen with `claude -p
  --model sonnet --permission-mode plan`: the Agent tool is offered, its
  general-purpose subagent's Write is refused "Cannot write to …/sub.txt
  while in plan mode" (`decision_reason_type: "mode"`), and a custom agent
  with `permissionMode: acceptEdits` is refused the same. Codex 0.155.1:
  `multi_agent` is on by default and `spawn_agent` is offered in Plan
  mode; the spawned child's rollout runs `collaboration_mode.mode:
  "default"` with the parent's sandbox and approvals ("Subagents inherit
  the parent turn's current sandbox and approval settings", its docs) and
  wrote a file while the parent was in Plan. So a member the main session
  makes runs as its main session's CLI runs a subagent: under a Claude
  Code (or agy) main session in Plan it is held to Plan whatever it asks
  for (`memberAsItRunsNow`, Plan ranks lowest); under a Codex main session
  with Plan mode on it runs Codex's Default with the main session's preset,
  Plan mode not handed down. Both checked in `chatAccessModes.test.ts`.

## Claude Code's plan approval (2026-11-22)

A Claude Code member in its CLI's own Plan mode that finishes its plan calls
ExitPlanMode, which reaches the app's permission prompt tool. The User decided
(2026-11-22) that it is answered on the CLI's own dialog, on the desktop and
the phone alike, and that the member's mode then follows the CLI.

- The card (`src/shared/claudePlanApproval.ts`) is Claude Code 2.1.330's
  dialog, read from its binary: "Ready to code?", "Here is Claude's plan:",
  the plan, "Claude has written up a plan and is ready to execute. Would you
  like to proceed?", then its rows: "Yes, auto-accept edits"
  (`yes-accept-edits-keep-context`, mode `acceptEdits`), or "Yes, and use
  auto mode" (`yes-resume-auto-mode`, `auto`) in its place where the account
  has auto mode; "Yes, manually approve edits" (`yes-default-keep-context`,
  `default`); "No, keep planning" (`no`) with its field "Tell Claude what to
  change". A plan over 200,000 characters is not shown ("(the plan is too
  large to be shown in full, so it can only be declined)") and only "No, keep
  planning" is offered; an empty one shows "No plan found. Please write your
  plan to the plan file first.". The app knows auto mode is on the account
  only once the member's live CLI reported auto mode itself; until then it
  offers "Yes, auto-accept edits" (an open divergence,
  docs/parity-requirements.md).
- A Yes answers the permission prompt tool with `{ behavior: "allow",
  updatedInput, updatedPermissions: [{ type: "setMode", mode, destination:
  "session" }] }`, as the CLI's own dialog applies it. "No, keep planning"
  denies with her words in the CLI's rejection ("The user doesn't want to
  proceed with this tool use. … To tell you how to proceed, the user
  said:" and her words; with nothing typed, its rejection that stops and
  waits for her). An answer that is not one of the card's rows (an older
  phone's Allow) is refused and the card asks again. No rule answers it, not
  even one "for this chat".
- Verified in the app with Claude Code 2.1.330 (Sonnet, an isolated
  instance): ExitPlanMode's input carries `plan` and `planFilePath`; after
  "Yes, auto-accept edits" the CLI said `system/status` `permissionMode:
  acceptEdits` 22 ms after the answer, wrote the file without a card, and the
  next message ran in Accept edits; after "Yes, manually approve edits" it
  said `default` and the next Write asked on a card; "No, keep planning" with
  words brought a revised plan that followed them.
- The member's mode follows the CLI: a `system/status` mode the app did not
  ask for (not its start, not a `set_permission_mode` waiting for its answer)
  is saved as the member's mode through the member settings' save
  (`applyChatAccessOptionById`, its other rights kept), so every device shows
  it and its next message runs in it; the process is not switched back to
  Plan by the turn-start alignment, and a save from before the switch does
  not switch it back. A mode the User picked meanwhile wins. On a cloud
  machine her server lets the machine write that mode once for the plan she
  approved (`hubMachineScope.ts`, `planModeGrants`).
- An answered card keeps only what it offered and the row she picked: the
  plan stays in the CLI's session, so answered plans do not pile up in the
  chat.

## Contract (src/shared)

- `MAIN_SESSION_ROLE_ID = "main-session"`, handle base `main`.
- `ConversationMetadata.mainSessionParticipantId`: set when the chat is made,
  never changed. `isMainSessionChat()` reads it (and checks the member is
  still there).
- `ConversationMetadata.chatView?: ChatViewMode` (`"classic" | "sessions"`),
  read through `chatViewFor(metadata)` (unset: `sessions`).
- `AppSettings.newChatDefaults?: NewChatDefaults` (`src/shared/newChatDefaults.ts`),
  changed with `setNewChatDefaults(NewChatDefaultsUpdate)`
  (`settings:set-new-chat-defaults`).
- `SendChatMessageRequest.targetParticipantIds?: string[]`: exactly these
  members, no @-parsing for addressees, no fallback.
- `ChatParticipantSession.forkFrom?: { participantId, sessionId, kind }`: the
  member's first turn forks that session; cleared once it has its own id.
  Fork to new chat adds `cut` (`{ at? | finishedBy? | unknown? }`, where
  the copy ends); a delegated fork has none and copies the session as it
  is.
  `ChatParticipantSession.forkedFromParticipantId` stays: both CLIs keep the
  source's system/developer instructions in a fork (verified on Claude Code
  2.1.329/2.1.330 and Codex 0.155.1), so the member is told who it is, with
  its access, on its first turn only; Claude Code renders the member's own
  appended instructions once the copy compacts. When the source session is gone (only
  the CLIs' own words: Claude Code "No conversation found", Codex "no
  rollout found for thread id", `isForkSourceMissingError`), the member
  starts a clean session in that same turn, from a prompt that still
  carries its identity note and its role's instructions (Claude Code's
  one-shot start does it itself), so the message that asked it (the User's,
  or the main session's task) gets its reply and never fails for the copy.
  Any other failure of the copy (the CLI exited before it took the message,
  `thread/fork` failed: `ParticipantRunResult.forkCopyFailed`) is tried once
  more in that turn, then the turn starts clean. A failure that is not the
  copy's (a Stop, a project folder gone, a turn that failed after the copy
  was made, a second message whose process already made the copy) never
  does. Either way the member is a clean member from then on (fork dropped)
  and the chat says so, once ("@x could not start from a copy of @main's
  session, so this turn started a clean session."; `postForkNotice`, above;
  said before the clean turn runs when the CLI said the source is gone).
  When the clean start fails too, its chat-context pointer is dropped as
  well, the id its session was given is not kept when the CLI never took
  the message, and the failed reply the main session reads says it (a
  forked main session's own failed reply does not: the User asked it, and
  the notice is hers). When the clean session cannot start either after an
  unknown failure, the copy was not the cause: the member stays a fork, its
  next turn makes the copy, and nothing says it started clean.
- `ChatParticipantRequestItem.title?`: the main session's short title for
  its task (`app_chat_delegate_task`'s `title`, at most 80 characters), or
  the app's for an inferred request (`sessionsMentionSentenceTitle`, at
  most 40); a member's MCP request cannot set one.
- `ChatParticipantRequestBatch.delegation.turnId?`: the main-session turn (its `turnSegmentId`) that gave the task while that
  turn ran on this device. `autoResumeParticipantRequest` resumes the tasks
  of one `turnId` once: not while the turn runs (`liveTurnSegments`; its end
  looks again), not while one of them runs, then with one trigger listing
  each task and how it ended (a lone task too, a stopped one as "stopped by
  User"; its row in the sessions view says "Stopped", muted), and the other tasks' replies read as untrusted
  context (`extraPromptContextMessageIds`), each its whole turn's text
  (`chatMessageTurnText`), cut from its start to 12,000 characters
  and all to 60,000, a cut one naming its message for
  `app_chat_read_messages` with `detail: "turn"` (`cappedTaskReplyRecords`;
  Antigravity takes its prompt on the command line); every batch gets the same
  `autoResumeMessageId`. A task a restart ended
  (`markOrphanedParticipantRequestInterrupted`) makes the app look at its
  turn's tasks again; when the restart ended all of them the main session is
  not woken, as a lone task never was, unless it gave them answering a
  request asked of it: it owes that one an answer, and is woken with the
  interruption. Members the restart cut short go on once the User says so
  (`docs/agents-after-restart.md`). A turn that a restart ended while
  its tasks were held, or whose resume a restart cut short, is looked at
  once on the first read of the chat (`recoverDelegationGroupsOfEndedTurns`):
  the main session is resumed with every answer; a resume that was made and
  failed is not made again. On a cloud machine the same runs on
  the machine that runs the main session.
- `ChatParticipantRequestBatch.delegation?: { start, turnId? }`: the main session's
  task to a member it made (`app_chat_delegate_task`); not held to (nor
  counted toward) the per-turn count of `app_chat_request_participants` calls. Delegations and a member's requests to the
  main session alone are not held to (nor counted toward) the per-message
  chain limit (`CHAT_PARTICIPANT_REQUEST_MAX_CHAIN_BATCHES`; the User: no
  limit on members); the depth and rate limits still hold.
- `ChatMessageMetadata.accordLaunchByMainSession`: an Accord launch the main
  session wrote (`app_chat_start_accord`), read as an Accord card like the
  User's (`accordLaunchCard.ts`).
- Rights: a member the main session makes gets
  `clampChatAgentPermissions(requested, main's effective rights)`
  (`agentPermissions.ts`). `app_chat_delegate_task` takes only roles offered
  for new members (`isRoleOfferedForNewMembers`: not the Workflow
  Manager's). In a main-session chat every addition without a card, by any
  member through any member tool, has nothing beyond the rights of the
  member adding it and of the main session (`additionsExceedMainSession`;
  a member with a shell keeps every deny rule of theirs,
  `chatAgentPermissionsWithin`); a broader one goes to a card. Such a member is marked
  `ChatParticipant.delegatedByParticipantId` (who added it; shared through
  the server with the member) and runs, asks, compacts and manages members
  no more broadly than the main session as it is at each turn
  (`participantForRun`, `requireParticipantManager`), so lowering the main
  session lowers it; its own settings stay. One exception: Compact with
  "Don't ask again in this chat" on its own compaction card lets it compact
  without asking whatever the main session's right (`participantForRun`
  finds her answer among the chat's approvals; the User, 2026-11-30: the card
  of a member the main session made came back after every answer, its
  "allow" held to the main session's "ask"). The box goes with Not now too
  (the User, 2026-12-02): Not now with it ticked sets the member's
  `requestCompaction` to `deny` in this chat, so its later requests are
  turned down without a card and its prompt no longer offers the tool, on
  the computer, the phone and a machine alike (a lower right always passes
  the server's check). On the main session's own card that `deny` also holds
  every member it starts, as any lowering of the main session does, but for
  one she let compact on its own card (the exception above): fewer
  compaction cards is what she asked for, while her "allow" there never
  widens theirs (decided 2026-12-02). The member's editor has no row for this
  right yet, so neither answer can be undone in the chat. Members the User
  added or approved herself are not marked.
- Her server (`hubMachineScope.ts`) holds a machine to the same: a
  machine's own member keeps the mode and rights the server has for it,
  raised only by a permission the User granted it for the chat on its card
  (once); a member a machine adds without a card, wherever it runs (the
  User's Mac, another machine), has nothing beyond the rights of a member
  there that may add it and of the main session as the server has them
  before the write, and says who added it; `delegatedByParticipantId` stays
  as the server has it, and a member so marked adds or removes members
  without a card no more freely than the main session's right as the server
  has it before the write; a member the User approved on a card is not
  marked, whatever the machine wrote; the main session's `/accord` gives its facilitator
  no more leave to ask than the main session's own. A new chat names as its
  main session only a member with the main session's role, and moving a
  chat to the server keeps the main session the server has.
- Routing (`chatDeliveryPolicy.ts`): in a main-session chat a top-level
  message without an @mention goes to the main session (not the last
  speaker); in a thread the old thread rule holds.

## Sentry

The weekly snapshot reports how many chats in each view had a User message
that week (`chats_sessions_view_active`, `chats_classic_view_active`), so the
User can see whether anyone still works in the classic view before it is
removed. The snapshot goes at the first chance in an ISO week, so "that week"
is the seven days before it is sent; the counts are bucketed like the
snapshot's other counts. Team devices are marked as for every signal.

## Rollout

The classic view is temporary. When Sentry shows nobody uses it, the classic
view, the Assistant and its code are removed.
