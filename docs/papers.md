# Papers: statuses, answers, signatures

A paper (an `artifact` in code, see `docs/code-structure.md`) is a text with
versions that members write and the User reads, answers and signs. What the
User decided about it on 2026-12-29 to 2027-01-01 stands here as rules; the
types with their meaning are in `src/shared/types/papers.ts`, the rules shared
by every device in `src/shared/paperStatus.ts` and `src/shared/paperSummary.ts`.

## Where a paper stands

- **Draft**, **Published** or **Signed**. Signed means every signer has signed
  the version in force.
- The Draft is the head version with a mark. It already has the number it will
  be published under, and people and members are never told that number: a
  Draft is called "Draft" (`versionName`). Editing it changes its
  `versionEventId`, never the number.
- The version in force holds beside a Draft, with its signatures, until the
  next one is published. Nobody signs a Draft; the version in force can be
  signed while a Draft stands beside it.
- Publishing is an act of its own (`PaperPublishing`). It is refused while the
  text asks something unanswered, a request to change locked text waits, a
  picture is missing, a change waits for the User, or, for a member, an answer
  of hers is picked and not sent (`publishBlockers`).
- With a version its answers and files freeze (`artifact_revision_marks`). The
  locked text is the paper's own and goes on with the Draft.
- A Draft that says nothing else than the version in force is dropped
  (`withoutIdleDraft`): she took her answer back, or refused the change it was
  started for.
- **Signable** says whether the paper is there to be signed. Off, its
  signatures are kept and shown nowhere. What the User set, a member changes
  only when she asks it to.
- How far she is with a paper is one number everywhere (`paperProgress`): the
  share of its text she locked, and 100% only once nothing in the paper waits
  either: nothing of `publishBlockers`, no comment of hers that is not sent or
  not taken off, no edit that is not saved. Comments that are not sent never
  leave her computer, so the phone counts only the ones that are
  (`HubArtifactResponse.openComments`).
- Brought to 100% while it is on her screen, a paper that waits for her
  signature asks at once whether she signs it, a Draft to be published with it
  (`sign-offer.tsx`). One that is there when she opens it does not ask, and of
  a text she said Not now to she is not asked again.

## The User's answers

- A row she picks on a card is no answer yet: it is on that device alone, as
  her unfinished words are (desktop: a comment draft, `pickId` in
  `use-comment-drafts.ts`; phone: a `Pick` without `saved`, `data/drafts.ts`).
  It counts only over the answer that stood as she picked it. What is in the
  paper counts before it.
- Add to batch puts it into the paper (`artifact.answer`) and wakes nobody;
  members read it as not sent. It becomes an answer with her message (Send
  all), which the server takes in the same commit
  (`hub/hubOps/paperAnswers.ts`). An app of before 2027-01-02 puts every pick
  there at once.
- "Send and sign" is one commit: her answers, the allowed changes of locked
  text, the version and her signature, or none of it.
- A request about locked text that she declined stays in the paper with her
  answer, until the next version is out, something else is asked about the same
  words, or they change or are unlocked. It is no part of what the paper says
  (`isDeclined` in `shared/lockedChange.ts`, `ofText` in
  `artifacts/paperMoves.ts`): it holds neither publishing nor signing, and a
  Draft that has nothing else in it goes.
- Her message taken out of the queue leaves everything as it was before she
  sent it. A request it declined may have gone with a version meanwhile, so the
  message keeps it (`metadata.declinedRequests`) and gives it back, declined
  and not sent (`hub/hubOps/declinedRequests.ts`). What it published, signed or
  changed in locked text is done: such a message has no cross (`canTakeBack`).
- Send all is of one paper, or of the comments on files and replies
  (`batchKey`): nothing sends all that waits in the chat. Pressed again while
  its message waits, it leaves one message with her last answers
  (`chat/comments/chatComments.ts`); what waits about another paper stays a
  message of its own, with its own cross.
- Apply now sends one answer alone, to a question or to a request about locked
  text: that message has nothing but answers and no `sentAll`
  (`isAnsweredAlone`). The next one sent so to the same member takes along those
  it has not read, of each question the last one, goes first, and only then do
  they leave the queue (`isSaidAgain`). What she has put into the batch to such
  a question since stays there. An answer that ended a request is done:
  it is not done again when the server takes the next message (`takenBefore`),
  and a message with one has no cross, a refusal neither. One with answers to
  questions alone has it.
- An answer she changed after it was sent gives the Draft another id, so a text
  written for the former answer is refused with what she says now.
- A question is never reworded. A member takes it out and asks a new one.

## She reads, a member writes

Her devices tell the server what she has open (`/v3/paper-view`, a lease in
memory, `hub/paperViews.ts`; each word carries the device's time, and one that
comes after a later word of that device says nothing). While she reads the
Draft, a member's change waits beside it (`PaperState.change`) until she accepts
or declines it; it is stored with the paper and outlives a restart. Her own text
takes its place, but a change of locked text she applies beside it leaves it
waiting, on top of the new text (`hub/hubOps/waitingChange.ts`). Other members
are refused meanwhile, and so is everyone while she edits the text; the server
writes to each of them once she is done.

What she is writing on words a member takes out goes on in the chat's composer,
under those words: once she accepts the change, or, when it went in while the
paper was not on her screen, once she is back at it
(`comments/use-gone-words.ts`). A comment stays in the paper when she took the
words out herself, or began it on an earlier text (`CommentDraft.isOnEarlier`).

## Asking for her signature

A member asks with `app_paper_request_signature`: only for a version that is
out, that it has signed itself if it is a signer, with no Draft beside it and
no comment of hers on it still open. The card goes away when she signs, says
Not now, comments, answers, or the text changes. On a task the same request is
a card of the task (`ChatTaskBlock.signs`).

## Proposals

Signers propose whole texts for the next version, one a member a version. They
stay with that version. While an Accord collects, its roster says who proposes
and who reads, and nobody reads the others' before proposing.

## The server and older programs

- The server decides everything, one operation at a time. A change is a
  `PaperMove` built from pure steps (`artifacts/paperMoves.ts`) and written
  only over the very state it was decided on (`paper_json.$.edit`).
- What the server tells members is written in `hub/paperNoticeTexts.ts` and
  sent by `hub/paperNotices.ts` from the feed entry of the change, so it is
  told once, also after a restart.
- A feed entry announces a new kind of act under an old one
  (`paperEffectKind`), so an older device reads the paper again; `did` has what
  it was.
- The word of a change brings the change: a device that asks the feed for
  `papers=1` gets what each paper it names is now, as the difference from the
  paper it was last told (`HubPaperUpdate`, `hub/hubOps/paperUpdates.ts`,
  `shared/jsonDelta.ts`). A device that holds another copy, or has an older
  server, reads the paper whole, as all did before (`ArtifactClient.refresh`).
  Her own action is answered `brief`, without the paper: her windows read it in
  this computer's copy.
- Her press that changes a paper goes before everything else this computer does
  for the same message (`PapersFirst`): getting a member's turn ready copies the
  whole chat, which holds the app for half a second in a long one.
- A program of before Drafts (no `draft: true` in its request) publishes with
  each change, unless the paper asks something.
- Papers of before statuses got one once (`ADOPT_STATUSES_SQL`): one with an
  open question is a Draft, any other is Published, and it is signable when
  somebody was asked to sign it.
