# Messages between chats, chats an agent starts, and references to a chat

Two tools of members (approved by the User on 2026-12-23): one writes to a
member of another chat of the same project, the other starts a new chat. The
case they were asked for: a dispatcher in a chat of its own, woken by a
scheduled task when a person writes somewhere, passes the message to the chat
that owns the topic, or starts one for a new topic. Contracts in
`src/shared/appMcpToolContracts/crossChatTools.ts`, the shared types and
limits in `src/shared/crossChat.ts`.

## `app_chat_message_member`

- Every member has it, and writes as far as it may ask members of its own chat
  (its Request members setting): Allow sends, off refuses, and so does Ask,
  since a message to another chat has no card (the main session is asked to
  write there). Input: `chatId`, `member` (its handle; left out, the
  chat's main session), `text` (at most 16,000 characters), `requestId`.
- The User's server writes the message (`HubCrossChat`, `POST /v3/cross-chat`)
  as a system message with `metadata.crossChat`, and asks the turn that wakes
  its member in the same write (`Operations.writeServerNotice`), as a task's
  comment is. So the sender and the reader may run on the computer or on any
  machine. Only the server writes `crossChat`; one a device wrote is dropped
  (`storedMessage`).
- The answer says at once whether it was delivered: the chat is archived or
  deleted, belongs to another project, or the member is not in it (its members
  are named). When the device the member runs on is not connected, the message
  waits in the chat for it, as the User's own would, and the answer says so
  (`waitsFor`). A call the server did not confirm answers `server_unavailable`
  with its `requestId`: sent again with it, nothing is written twice.
- A member at work takes it into its running turn as it takes a scheduled
  task's post (`postJoinsRunningTurn`): nothing is cut; a CLI that cannot take
  one there (Antigravity on a Gemini API key) runs it after the turn, with
  Send now and take back under it.
- It is given to the member once (the User, 2026-12-26): by the turn it wakes.
  No other turn gives it as chat the member has not seen, neither one that
  joins the member's work while it waits nor one after it
  (`messagesOfOwnTurns`); one whose turn ended before the member had it comes
  with the next turn (`leftIds`). What a member has read is marked in the
  server's order, not by the devices' clocks
  (`ChatPromptContextPointerEntry.serverSeq`).
  The same holds for the User's messages and a scheduled task's.
- What the member writes in its own chat wakes nobody in the sender's. It
  answers with the same tool, which the app's note with each message says
  (`crossChatPromptText`), and only when an answer is needed.
- The message is the other agent's words, never the User's: between `MESSAGE`
  markers in the member's prompt, on a card "Message from @x in “Chat”" with
  Open chat on the desktop, as such a line on the phone.

## `app_chat_create`

- A chat's main session only (capability `participants.delegate`). Input:
  `title`, `message` (the first message, for the new chat's main session),
  optionally `kind`, `model`, `reasoningEffort`, `place`, `reason`,
  `requestId`. It answers with the new chat's `chatId`.
- The chat is in the same project. Its main session runs where the asking one
  runs, on its CLI, model, effort and mode unless others are named, and never
  with rights beyond it (`CrossChat.newMainSession`; Settings' new-chat
  defaults do not widen them).
- It follows the Manage members setting, as adding a member does: Allow
  starts the chat at once, Ask raises the User's card, off refuses. Another
  place always needs the card, which shows the title, the first message and
  the new main session's chips, changed there as on a member's card. Approved,
  the chat is started and the asking main session is told its `chatId`; until
  the server confirms it the approval keeps it (`newChatQueued`), so it is
  started after a restart or an outage too, once. Declined, nothing is
  started and the main session is not woken.
- The server makes the chat (`ServerChats`) and then writes its first message.
  A cloud machine starts a chat by itself only on that machine, with nothing
  beyond its main session's rights as the server has them; anything else needs
  the User's approval of that very title, message and main session, used once
  (`newChatAllowed`).

## Limits

An answer of `limit` says which one was reached; no message is dropped in
silence.

- 10 messages between chats in a row, each sent in the turn the one before it
  woke, or in one its own chat's members' answers resumed from there. Anything
  else that wakes a member (the User, a scheduled task) starts
  the row anew.
- 60 messages an hour from one member to one member of another chat.
- 20 new chats an hour from one main session, and 3 chats in a row that
  started one another without the User or a scheduled task in between.

## A reference to another chat in a message

An agent that mentions another chat writes `[title](#chat:<conversationId>)`;
the User sees it in the text as a chip, as a member's mention is, and a click
opens that chat. (The User, 2026-12-24: first a card under the reply, which took
too much room, then this chip, her choice of three.)

- Agents are told only that the reference exists and how it is written
  (`CHAT_REFERENCE_SYNTAX`, at the end of the descriptions of `app_chat_search`
  and `app_chat_create`, the tools that hand out a chat's id). No instruction
  tells them when to refer to a chat, to look for one, or to send the User
  there: the User asked for none.
- The chip has a chat's icon and the chat's title as it is now, whatever words
  the message has for it (`ChatLink` on the desktop, `chat/chatLinks.js` on the
  phone). It is drawn wherever a message's text is, also while a reply is still
  being written, and in what is written on a task (`TaskTextLinks`, the User,
  2027-01-01); a document keeps the words.
- Only the words, for the chat on screen and for a chat this device does not
  have (deleted, or never there). What is in code is an example, and an id
  without a title (`#chat:<id>`) stays as written.
- The desktop lists archived chats too and opens them. The phone's list has no
  archived chats, so a reference to one is only words there.
- The window's Back returns to the chat such a link was pressed in (or a link
  to a paper of another chat, or "Open chat" on a card from one) at the place
  the User was reading, its side panel too (`chat-reading-place.ts`, the User,
  2027-01-01). Left in any other way, a chat still opens at its newest message.
- A line may break beside a chip, so the bracket, quote or full stop next to it
  is kept on its line (`chipEdges`), a member's mention included.
