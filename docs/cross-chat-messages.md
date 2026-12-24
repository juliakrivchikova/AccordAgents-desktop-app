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

Approved by the User on 2026-12-24. An agent that mentions another chat writes
`[title](#chat:<conversationId>)`; the User reads the title as plain words and
gets, under the reply, a card that opens that chat.

- Agents are told only that the reference exists and how it is written
  (`CHAT_REFERENCE_SYNTAX`, at the end of the descriptions of `app_chat_search`
  and `app_chat_create`, the tools that hand out a chat's id). No instruction
  tells them when to refer to a chat, to look for one, or to send the User
  there: the User asked for none.
- The card has the form of an artifact's note: the provider of the chat's main
  session, the chat's title as it is now, "Chat", and Open chat. One card per
  chat, in the order the reply names them, whether in its final text, in a post
  or in the words its turn wrote earlier; what is in code is no reference
  (`chatReferencesOf`). An id without a title (`#chat:<id>`) stays as written.
- No card, only the words, for the chat on screen, a chat this device does not
  have (deleted, or never there), a reply still being written, and what is not
  a member's reply: the User's own messages, a message from another chat or
  the first one of a chat an agent started, a scheduled task's post.
- The desktop lists archived chats too and opens them. The phone's list has no
  archived chats, so a reference to one is only words there.
