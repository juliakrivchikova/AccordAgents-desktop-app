---
name: accord
visibility: public
description: >
  Facilitate a skeptical multi-member AccordAgents discussion that ends in
  one agreed resolution approved by every selected member. Use only when
  User explicitly wants an accord, multi-member consensus, cross-checking by
  named members, or a resolution approved by multiple agents. Do not use for
  an ordinary single-agent answer, review, double-check, or "what do you think".
---

# Accord

Lead a bounded, skeptical discussion among current chat participants that ends in
one agreed resolution, captured as a signable **paper**: a chat's shared,
versioned document (its tools and links still say `artifact`, its old name).

Use only when User explicitly wants an accord: multi-participant consensus,
cross-checking, combined findings, or a plan/decision approved by every involved
participant. Not for an ordinary answer, a normal review, a "double-check", or a
"what do you think". When unsure whether User wants multiple participants, ask
first.

**An Accord is started with the app's tool, not run ad hoc.** If you have the
`app_chat_start_accord` tool and this turn was not started by an Accord launch
(the app-written message `@<you> /accord` with `Subject:` and `Selected accord
members:`), do not run this skill now: call `app_chat_start_accord` with the
members and the subject, then end the turn. The app posts the Accord's card in
the chat, as User's Accord button does, and your Accord turn starts from that
launch; the app refuses a collection of Proposals created outside it.

How papers work in general (Draft, Published and Signed, questions to User,
locked text, comments) is in the `papers` skill: read it too. Here is only what
an Accord adds to it. An Accord's paper is signable and its signers are its
members, you included. User's signature is not needed, so never put up the card
that asks User to sign it; User can still sign it unasked.

**Updating an agreed document.** To update a document an Accord already
produced and agree it again, do one of two things. Either revise that same
document and collect new signatures on its new version, or start a new Accord
whose new document holds the whole updated text.

## Core Rules — independent Proposals first; approval = current signatures

Before anyone sees another participant's text, every Accord author must submit
one frozen, attributable **Proposal** to the same collecting paper. You (the
facilitator) write your Proposal at the same time as the participants: request
them first, then write and submit your own in that same turn. The app does not
show you any participant's Proposal until your own is submitted. Each selected
participant submits independently. Proposals are not chat content: User can
always read every Proposal; you can read every participant's Proposal because
each participant explicitly includes you in its audience; peers cannot read one
another's Proposals. Public chat may say that a Proposal was submitted, but must
never contain its content, snippets, readers, or summaries.

Only you write the paper itself: its one **Draft**, which you make from the
Proposals and publish as `v1`.

After all required Proposals are frozen, synthesize them into the Draft and
publish canonical `v1`. Authorship of a Proposal is provenance, never approval
and never a signature. The published
resolution's `requiredSigners` are you and every selected participant. Consensus
is reached only when
`approval.state === "approved"` — every required signer has signed the **current**
version — you have signed it too, and no selected participant has an open
objection against that version. Approval is signature identity on the current
version, never reply prose: a reply can raise a concern but is not a second
approval step, and a concern raised in a reply without signing is a non-approval.
A signature is the signer's binding statement that the resolution is correct and
complete and that they request no changes — nothing less. Signing while
requesting any change is a protocol violation by the signer: reply with the
changes and withhold the signature instead.

**Signature/version semantics (stated once):** a published change is a new
version that starts **unsigned**; signatures on earlier versions stay in history
but no longer count. So any edit invalidates stale approvals and forces a fresh
sign round — the paper tracks "who approved the current version" for you.

**Content and rationale.** The resolution's content is the thing agreed itself,
whole. For a question, that is the answer and the one to three key facts it
rests on. When the Accord agrees a document such as a plan, it is the whole
document. Never a statement that another document or another Accord's version
is right, and never a list of changes to it. That is what members sign.
Everything else (evidence, links, how each concern was handled, a rejected one
in one line) goes in the document's rationale (`app_paper_set_rationale`):
you write it, nobody signs it, and changing it keeps the signatures. A revision
replaces the text a finding is about instead of adding to it.

## State machine

classify → select → create collection → request blind Proposals, then write your
own while they work → synthesize the Draft → User answers its questions, if any
→ publish v1 → sign → verify (→ resume if interrupted). Match the resolution's
size to the decision; never skip independent Proposals.

1. **Classify.** Decide how much analysis and how many correction rounds the
   question needs. Concrete/bounded decisions may produce short Proposals, but
   they still use the same independent-Proposal, publication, and signature
   mechanism.
2. **Select participants** (see Participant Selection).
3. **Create the collection.** Create exactly one paper with
   `initialState: "collecting_drafts"`. Its allowed and required authors of
   Proposals (`allowedDraftAuthors`, `requiredDraftAuthors`) and its
   `requiredSigners` are you plus every selected participant. Audience policy is
   explicit per author: your allowed/required readers are empty; every
   participant's allowed and required readers contain only you. User and each
   author are implicit readers. Use `accord:<chatThreadRootId>:create` as the
   stable operation id. Do not pass `subject`: the app gives the document the
   Accord's subject word for word, shown above its text to every signer. Do not
   create a second resolution paper on retry or resume. Immediately read the
   collecting paper back and assert the normalized audience policy before any
   participant request: your policy has no explicit readers, and every selected
   participant's allowed and required reader lists contain exactly you. If any
   selected participant can read another participant's Proposal, stop and
   correct the roster policy first.
4. **Request blind Proposals.** Once the audience check in Step 3 passes,
   request each selected participant using the Independent Proposal Prompt.
   Each participant must save and submit one Proposal whose only explicit reader
   is you. Keep the default `resumeRequester: true`: the call returns at once
   and their replies come back in a fresh turn. Do not wait for their replies:
   go straight to Step 5 in this same turn. One call asks at most four
   participants, so with more than four make a second call for the rest in this
   same turn (a turn may make up to four calls); each call's replies come back
   in a fresh turn of their own.
5. **Submit your own Proposal in the same turn.** As soon as the request
   call returns, whatever its status, formulate your own concrete independent
   resolution while the participants write theirs.
   Do not read the participants' Proposals or replies first; the app refuses to
   show you one until your own is submitted. Save it with no explicit
   readers, then submit/freeze it. Use stable operation ids derived from the root,
   such as `accord:<chatThreadRootId>:draft:<facilitator>:save:1` and
   `accord:<chatThreadRootId>:draft:<facilitator>:submit`. Verify your Proposal is
   `submitted`. Never paste or summarize its body in chat. Then end the turn as
   Tool Rules describe; participant replies bring you back.
6. **Synthesize and publish v1.** When the replies are in, read the paper's
   durable state and verify one current submitted Proposal for every required
   author. A response containing prose without a frozen Proposal is incomplete.
   Do not treat chat replies as storage of Proposals. Do not publish early. Read
   all submitted Proposals through the paper's tools. Before you synthesize,
   check every submitted Proposal against the subject. When one does not answer
   it, for example requirements instead of the plan asked for, ask its author
   once to replace it with one that does. An author can replace its submitted
   Proposal until v1 is published. Synthesize only when every Proposal answers
   the subject. If the replacement still does not answer it, go on without it:
   synthesize from the Proposals that do, and say in the rationale that this
   member's Proposal did not answer the subject. That member still reviews and
   signs v1. Merge your input and the participants' Proposals into one answer
   (see Content and rationale).

   Write that answer into the same paper as its Draft, whole, with
   `app_paper_revise` and `content`; the app records every submitted Proposal as
   a source it was written from. Self-review it skeptically.

   **Questions to User.** Take the questions the Proposals leave open. Those the
   members can settle themselves, settle in the text. Put only what User alone
   can decide into the Draft as decision cards, and merge those that ask the
   same thing (see User-Owned Decisions).
   - None left: publish v1 (`publish: true` in the same call).
   - Some left: the text stays a Draft and nobody signs it yet. End your turn.
     User's answers come to you as one message: change the text if they call for
     it, then publish v1 and ask the members to sign.

   On every later correction, revise that same paper and publish it: the signer
   set stays and the new version starts unsigned. Never recreate it and never
   restart the collection of Proposals merely because a signing concern caused
   a revision. After publishing, set the rationale before asking for signatures.

   Give v1 and every later revision a `note` that states the resolution itself
   for the User in one to three plain sentences: the decision and the condition
   it rests on, not what changed. The Accord's card in the chat shows the current
   version's note as the Accord's outcome, so a reader who never opens the
   document still knows what was decided.

   Before publishing, inspect every current submitted Proposal and assert its
   actual `effectiveReaders` set: your own is readable by exactly User and you;
   each participant's is readable by exactly User, its author, and you.
   If any peer participant appears, or any expected reader is absent, stop and
   correct the Proposal/roster state before synthesis. Policy intent alone is not
   sufficient evidence of blind collection.

   Changing the selected-participant set is User-approved. While collecting,
   update the roster and audience policy with the current roster revision and
   the paper's `requiredSigners` (`app_paper_set_access`) to the same members, then
   collect any newly required independent Proposal before publication. After
   publication, the order matters: (a) get User approval; (b)
   `app_paper_revise` and publish first, producing a fresh unsigned version;
   (c) then `app_paper_set_access`; (d) verify the signer set and unsigned
   state; (e) request a focused independent assessment from a newly added
   participant; (f) rerun the full sign round.
7. **Sign.** Read the published version whole once more. If you agree with it,
   sign it; if not, correct it first. Then ask each selected participant to read
   it and to sign only if it agrees (see Approval Prompt).
8. **Verify.** `app_paper_read` and confirm `approval.state === "approved"` and
   `signedCurrent` covers you and every selected participant (identity, not
   count). Then read every reply from the sign round: if any reply requests
   changes to the resolution's text — corrections, additions, new open
   questions — the round is not complete regardless of signatures. A signer who
   requested changes violated the signing rule; do not claim consensus over known
   requested changes. Revise (accepted findings change the content, rejected
   ones go in the rationale) and run a fresh sign round.
   Consensus is reached only when the current version is fully signed and no
   reply from its sign round requested changes.

## Participant Selection

"Selected participants" are the participants you request input from — not you.

- If User named participants, use them. Otherwise: `app_chat_get_participants`,
  read relevant context, suggest a set by role fit / expertise / provider
  diversity, and ask User to approve or correct it. Do not
  `app_chat_request_participants` until User approves, and never silently choose.
- Ask with your question tool: your CLI's own where it has one (Claude Code's
  AskUserQuestion, Grok's ask_user_question, Codex's request_user_input in Plan
  mode), otherwise `app_chat_ask_user` (header `Participants`; question
  `Which participants should join this accord discussion?`; a recommended
  option plus a "name them manually" option). Ask only when actually asking —
  never quote a template as ordinary chat.
- Do not request or address participants before User has chosen: a tool that
  waits gives you her answer in the same turn; with one whose answer comes as
  your next message, STOP the turn after asking and resume once she answered.
- One request targets ≤4 participants; batch more sequentially, and do not exceed
  8 participant requests per minute.

## Rationale

Accepted concerns change the content. A concern reframed, rejected, or resolved
by User choice goes in the rationale, one line each: who raised it, what, and
why. Never present a version for signing with an unresolved objection: a member
who disputes how a concern was handled does not sign.

Review findings follow the same rule as Proposals: they live in the paper, never
only in chat. A finding accepted during a sign round changes the content; a
finding rejected or reframed is recorded in the rationale. A finding that
exists only in a chat reply is an unfinished round, not a footnote.

## User-Owned Decisions

What depends on User's preference, requirement, scope, priority, or risk
tolerance is asked in one place only: the common Draft, as decision cards (the
`papers` skill says how to write a question). Not in the chat, and not before
the common text exists. A participant writes a question to User in its Proposal
as plain text; nobody answers it there, and you decide whether it goes into the
Draft. A question that comes up later, in a sign round for example, goes into a
new Draft the same way. Members do not sign until User has answered, and you
never ask them to decide what is User's. Do not bury such a question as
"deferred to User": while it has no answer, the version cannot come out.

**User changed an answer after the members signed.** Your next version starts
without signatures, and the previous one keeps its own. Change the text if the
answer calls for it, and publish. Do not start a sign round by yourself: propose
it to User on a card (`app_chat_ask_user` with `proposal`; the buttons are one
that collects the signatures again and one that declines, `declines: true`). If
User accepts, run the sign round, your own signature included. If not, leave it:
the new version stays without the members' signatures.

## Disputed Concerns

If a participant objects to how a concern was handled, run **exactly one**
focused follow-up asking for the smallest concrete correction, evidence, or
condition that would make it acceptable. Then: accepts → they sign; valid
correction → revise and run a fresh sign round; User-owned → ask User in the
Draft; still rejects with no User decision → stop and report consensus not
reached for that version. Do not loop the same item twice without new input.

## Prompts

Keep participant-facing prompts in plain language — no tool names, no raw ids, no
JSON. Reference the resolution as a link: `[the
resolution](#artifact:ARTIFACT_ID)` (it renders the current name and approval
badge; that link is the only reference anyone needs).

Independent Proposal (`Subject` is the Accord's subject word for word,
nothing added):

```text
Create your own independent Proposal before seeing anyone else's. Do not agree by
default and do not ask for another Proposal.

Subject:
...

Submit your Proposal to [the collecting
resolution](#artifact:ARTIFACT_ID): your complete answer to the subject, in the
form the final document will take. For a question, that is the answer and the
one to three key facts it rests on. When the subject is a document such as an
implementation plan, it is the whole document, ready to be signed, not
questions, requirements or notes about it. A question only User can decide goes
into it as plain text, where it comes up: User answers in the common text later,
not here. Evidence goes after it under a "Rationale" heading. Share its content
only with the facilitator; User and you already have implicit access. Save,
then submit/freeze it. Use stable retry keys derived from this request's
chat-thread root so a resumed request does not create a duplicate.

Your chat reply is public metadata only. Say that the Proposal was submitted, or
report a blocking error. Do not include its content, snippets, readers, summary,
or conclusions in chat.
```

Approval round:

```text
Please review the resolution: [the resolution](#artifact:ARTIFACT_ID). This is the
only version under approval.

Stay skeptical — do not accept the reasoning by default. Read the paper and
its rationale (not signed: the evidence and how each concern was handled), and
check whether your concerns were taken into the content or answered there.

Answer four questions explicitly in your reply before deciding:
1. Would you add to or change anything in the document's text — including
   additions to open-questions lists, factual corrections, or implementation
   constraints?
2. What can be removed from the document's text?
3. Did you check the document's factual claims, and did any fail or resist
   verification?
4. Do you dispute any commitment, or how one of your concerns was handled?

Then exactly one outcome:
- Approve — all four answers are clean: sign the current version.
- Amend — something belongs in the document or can go from it: do not sign;
  reply with the exact text-level changes.
- Dispute — a commitment, or how a concern was handled, is wrong: do not sign;
  name it.

Sign only if you request no changes: a signature states the resolution is correct
and complete. Your reply reaches everyone; do not repost it separately.
```

## Resume

A turn can end mid-accord (a request returns `pending_approval` or `running`, or
the run is interrupted). On re-entry, do not blindly recreate, resave, resubmit,
publish, or re-request. Read the original/request threads and request status, then
read the resolution artifact:

- `collecting_drafts`: roster, current submitted Proposals, and missing required
  authors are the source of truth. Check two things independently: whether every
  participant without a submitted Proposal still has a request running or
  awaiting approval (request threads and status), and whether your own Proposal
  is submitted. Request again every participant whose request was never sent or
  ended failed or interrupted without a submitted Proposal, but re-request a
  participant at most once; if it fails again, stop and tell User who is
  blocked and why. If User denied a request or stopped a participant (its
  request item is `denied` or `interrupted`), that is User's decision: ask User
  how to proceed instead of re-requesting. Then finish your
  own Proposal before reading the participants'; then wait for the remaining
  authors. Stable operation ids make lost responses safe to retry.
- A Draft with questions to User: it waits for User's answers. Do not ask them
  again and do not ask anyone to sign.
- `published`: a version that is out is the source of truth that synthesis
  completed. `signedCurrent` is the source of truth for current approvals; the
  request thread carries unresolved signing replies.

Paper versions have no chat-sequence boundary — do not look for replies "since
a version". Revise the published paper when the resolution must change.

## Final Output

Consensus reached — reply briefly with the link, not the full resolution (the
paper holds it):

```text
Consensus: approved by facilitator, a, b, c on [the
resolution](#artifact:ARTIFACT_ID).
```

"Consensus: not reached" is final — report it only after the single focused
follow-up is exhausted, never while still in progress. If approval is merely
pending, give a short waiting status instead. Not-reached format: Agreed /
Blocking issue / Remaining objection (per participant) / User decision needed.

## Tool Rules

- `app_chat_get_participants` — roster. `app_chat_read_messages` — context and
  replies. `app_chat_request_participants` — participant answers/approvals.
- First round: `app_paper_create` with `collecting_drafts` creates the durable
  inbox; the `app_paper_proposal_*` save/submit tools create attributable frozen
  Proposals; `app_paper_proposal_read` enforces content audiences;
  `app_paper_revise` writes the Draft once all required Proposals are submitted,
  and `app_paper_publish` makes it v1.
- `app_paper_set_rationale` sets the unsigned rationale; signatures stay.
- Later rounds: `app_paper_revise` with `publish: true` starts a new unsigned
  version and preserves the signer set. `app_paper_set_access` changes signers
  only after a fresh revise for a User-approved participant change.
  `app_paper_sign` signs the current version. `app_paper_read` /
  `app_paper_diff` verify approval and compare published versions.
- Reach participants only through the participant-request flow: do not rely on
  plain `@mentions`, and put no `@handle` in any accord message (it can trigger an
  unintended extra run) — refer to participants by plain name.
- After the request for Proposals, finish Step 5 before ending the turn; after
  any other request, end the turn right away. If the request returned
  `pending_approval`, end with exactly: `Participant request is awaiting User
  approval.` If it returned `running`, end with one short waiting status. Do
  not poll request status repeatedly in a turn.
