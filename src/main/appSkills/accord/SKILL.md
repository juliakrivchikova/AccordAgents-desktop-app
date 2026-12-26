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
one agreed resolution, captured as a signable **artifact**.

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
launch; the app refuses a draft collection created outside it.

**Updating an agreed document.** To update a document an Accord already
produced and agree it again, do one of two things. Either revise that same
document and collect new signatures on its new version, or start a new Accord
whose new document holds the whole updated text.

## Core Rules — independent drafts first; approval = current signatures

Before anyone sees another participant's proposal, every Accord author must submit
one frozen, attributable draft to the same collecting artifact. You (the
facilitator) write your draft at the same time as the participants: request them
first, then write and submit your own in that same turn. The app does not show
you any participant draft until your own is submitted. Each selected
participant submits independently. Draft bodies are not chat content: User can
always read every draft; you can read every participant draft because each
participant explicitly includes you in its audience; peers cannot read one
another's drafts. Public chat may say that a draft was submitted, but must never
contain draft content, snippets, readers, or summaries.

After all required drafts are frozen, publish canonical `v1` by synthesizing them
and recording every required current draft as a considered source. Draft
authorship is provenance, never approval and never a signature. The published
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

**What counts as a requested change.** Only what makes the resolution wrong or
incomplete: a wrong fact, a missing requirement, a commitment that is wrong or
cannot be kept. Anything else (wording, order, an example, a nice to have) is a
**suggestion**: it is no requested change, it never withholds a signature, and
the signer who has only suggestions signs and lists them in the reply under
"Suggestions". You decide on each suggestion: put it into the next revision when
a requested change makes one anyway, otherwise leave the text as it is and note
it in the rationale in one line. Never revise for suggestions alone.

**Signature/version semantics (stated once):** `app_artifact_revise` creates a new
version that starts **unsigned**; signatures on earlier versions stay in history
but no longer count. So any edit invalidates stale approvals and forces a fresh
sign round — the artifact tracks "who approved the current version" for you.

**Content and rationale.** The resolution's content is the thing agreed itself,
whole. For a question, that is the answer and the one to three key facts it
rests on. When the Accord agrees a document such as a plan, it is the whole
document. Never a statement that another document or another Accord's version
is right, and never a list of changes to it. That is what members sign.
Everything else (evidence, links, how each concern was handled, a rejected one
in one line) goes in the document's rationale (`app_artifact_set_rationale`):
you write it, nobody signs it, and changing it keeps the signatures. A revision
replaces the text a finding is about instead of adding to it.

## State machine

classify → select → create collection → request blind participant drafts, then
write your facilitator draft while they work → synthesize/publish v1 → sign →
verify (→ resume if interrupted). Match the resolution's size to the decision;
never skip independent draft submission.

1. **Classify.** Decide how much analysis and how many correction rounds the
   question needs. Concrete/bounded decisions may produce short drafts, but they
   still use the same independent-draft, publication, and signature mechanism.
2. **Select participants** (see Participant Selection).
3. **Create the collection.** Create exactly one artifact with
   `initialState: "collecting_drafts"`. Its allowed and required draft authors are
   you plus every selected participant. Audience policy is explicit per author:
   your allowed/required readers are empty; every participant's allowed and
   required readers contain only you. User and each draft author are implicit
   readers. Use `accord:<chatThreadRootId>:create` as the stable operation id.
   Do not set required signers yet, and do not pass `subject`: the app gives the
   document the Accord's subject word for word, shown above its text to every
   signer. Do not create a second resolution artifact on retry or resume. Immediately read the collecting artifact back and assert the
   normalized audience policy before any participant request: your policy has no
   explicit readers, and every selected participant's allowed and required reader
   lists contain exactly you. If any selected participant can read another
   participant's draft, stop and correct the roster policy first.
4. **Request blind participant drafts.** Once the audience check in Step 3
   passes, request each selected participant using the Independent Draft Prompt.
   Each participant must save and submit one proposal whose only explicit reader
   is you. Keep the default `resumeRequester: true`: the call returns at once
   and their replies come back in a fresh turn. Do not wait for their replies:
   go straight to Step 5 in this same turn. One call asks at most four
   participants, so with more than four make a second call for the rest in this
   same turn (a turn may make up to four calls); each call's replies come back
   in a fresh turn of their own.
5. **Submit your facilitator draft in the same turn.** As soon as the request
   call returns, whatever its status, formulate your own concrete independent
   resolution while the participants write theirs.
   Do not read participant drafts or replies first; the app refuses to show you a
   participant draft until your own draft is submitted. Save it with no explicit
   readers, then submit/freeze it. Use stable operation ids derived from the root,
   such as `accord:<chatThreadRootId>:draft:<facilitator>:save:1` and
   `accord:<chatThreadRootId>:draft:<facilitator>:submit`. Verify your draft is
   `submitted`. Never paste or summarize its body in chat. Then end the turn as
   Tool Rules describe; participant replies bring you back.
6. **Synthesize and publish v1.** When the replies are in, read the artifact's
   durable draft state and verify one current submitted draft for every required
   author. A response containing prose without a frozen draft is incomplete. Do
   not treat chat replies as proposal storage. Do not publish early. Read all
   submitted drafts through the artifact
   service. Before you synthesize, check every submitted draft against the
   subject. When a draft does not answer it, for example requirements instead
   of the plan asked for, ask its author once to replace it with one that does.
   An author can replace its submitted draft until v1 is published. Publish only
   when every draft answers the subject. If the replacement still does not
   answer it, publish without it: synthesize v1 from the drafts that do, and say
   in the rationale that this member's draft did not answer the subject. That
   member still reviews and signs v1. Merge your facilitator input and the
   participant proposals into one answer (see Content and rationale); separate
   User-owned decisions from technical ones.
   Self-review skeptically, then publish canonical v1 on that same artifact with
   `requiredSigners` = you + selected participants. The source manifest must list
   every current required draft as `considered`; do not imply signatures. Use
   `accord:<chatThreadRootId>:publish:v1` as the stable operation id. On every
   later correction, revise that same published artifact: revision preserves the
   signer set and starts a new unsigned version. Never recreate it and never
   restart independent draft collection merely because a signing concern caused
   a revision. After publishing or revising, set the rationale before asking
   for signatures.

   Give v1 and every later revision a `note` that states the resolution itself
   for the User in one to three plain sentences: the decision and the condition
   it rests on, not what changed. The Accord's card in the chat shows the current
   version's note as the Accord's outcome, so a reader who never opens the
   document still knows what was decided.

   Before publishing, inspect every current submitted draft and assert its actual
   `effectiveReaders` set: your facilitator draft is readable by exactly User and
   you; each participant draft is readable by exactly User, its author, and you.
   If any peer participant appears, or any expected reader is absent, stop and
   correct the draft/roster state before synthesis. Policy intent alone is not
   sufficient evidence of blind collection.

   Changing the selected-participant set is User-approved. While collecting,
   update the roster and audience policy with the current roster revision, then
   collect any newly required independent draft before publication. After
   publication, the order matters: (a) get User approval; (b)
   `app_artifact_revise` first, producing a fresh unsigned version; (c) then
   `app_artifact_set_access`; (d) verify the signer set and unsigned state; (e)
   request a focused independent assessment from a newly added participant; (f)
   rerun the full sign round.
7. **Sign.** Sign the current version yourself, then ask each selected participant
   to read the published artifact and sign it (see Approval Prompt).
8. **Verify.** `app_artifact_read` and confirm `approval.state === "approved"` and
   `signedCurrent` covers you and every selected participant (identity, not count).
   Then read every reply from the sign round: if any reply requests changes to
   the resolution's text — a correction, a missing part, a new open question, not a suggestion — the
   round is not complete regardless of signatures. A signer who requested
   changes violated the signing rule; do not claim consensus over known
   requested changes. Revise (accepted findings change the content, rejected
   ones go in the rationale) and run a fresh sign round.
   Wait until every request of a round has ended before you revise, and put all
   accepted changes into one revision: a revision per reply starts a sign round
   per reply. A signer whose request failed or was cut off without a reply is
   asked once more, on the version current then; if that fails too, stop and tell
   User. If User denied or stopped it, ask User how to proceed.
   From the second sign round on, ask each signer to read only what changed
   since the version it reviewed (`app_artifact_diff` between the two versions)
   and to answer for that change and its own earlier findings; a signer who has
   not reviewed any version yet reads the whole text.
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

Review findings follow the same rule as drafts: they live in the artifact, never
only in chat. A finding accepted during a sign round changes the content; a
finding rejected or reframed is recorded in the rationale. A finding that
exists only in a chat reply is an unfinished round, not a footnote.

## User-Owned Decisions

If a concern depends on User-owned preference, requirement, scope, priority, or
risk tolerance, pause and ask User with your question tool before creating or
revising the resolution. Do not bury it as "deferred to User". After User answers,
incorporate it (record it in the rationale if relevant) and
continue. If User declines to decide, report blocked on User decision. Never ask
participants to decide User-owned requirements.

## Disputed Concerns

If a participant objects to how a concern was handled, run **exactly one** focused follow-up
asking for the smallest concrete correction, evidence, or condition that would
make it acceptable. Then: accepts → they sign; valid correction → revise and run a
fresh sign round; User-owned → ask User; still rejects with no User decision → stop
and report consensus not reached for that version. Do not loop the same item twice
without new input.

## Prompts

Keep participant-facing prompts in plain language — no tool names, no raw ids, no
JSON. Reference the resolution as a link: `[the resolution](#artifact:ARTIFACT_ID)`
(it renders the current name and approval badge; that link is the only reference
anyone needs).

Independent draft submission (`Subject` is the Accord's subject word for word,
nothing added):

```text
Create your own independent proposal before seeing anyone else's. Do not agree by
default and do not ask for another proposal.

Subject:
...

Submit your proposal as a draft on [the collecting
resolution](#artifact:ARTIFACT_ID): your complete answer to the subject, in the
form the final document will take. For a question, that is the answer and the
one to three key facts it rests on. When the subject is a document such as an
implementation plan, it is the whole document, ready to be signed, not
questions, requirements or notes about it. Evidence goes after it under a
"Rationale" heading. Share its content only with the facilitator;
User and you already have implicit access. Save, then submit/freeze it. Use stable
retry keys derived from this request's chat-thread root so a resumed request does
not create a duplicate.

Your chat reply is public metadata only. Say that the draft was submitted, or
report a blocking error. Do not include its content, snippets, readers, summary,
or conclusions in chat.
```

Approval round:

```text
Please review the resolution: [the resolution](#artifact:ARTIFACT_ID). This is the
only version under approval.

Stay skeptical — do not accept the reasoning by default. Read the artifact and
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

A change is something without which the document is wrong or incomplete: a wrong
fact, a missing requirement, a commitment that is wrong or cannot be kept. Put
everything else (wording, order, a nice to have) at the end under
"Suggestions": it does not make an answer unclean and does not stop you from
signing.

Then exactly one outcome:
- Approve — all four answers are clean: sign the current version.
- Amend — something belongs in the document or can go from it: do not sign;
  reply with the exact text-level changes. Suggestions alone are no Amend: sign
  and list them.
- Dispute — a commitment, or how a concern was handled, is wrong: do not sign;
  name it.

Sign only if you request no changes: a signature states the resolution is correct
and complete. Your reply reaches everyone; do not repost it separately.
```

From the second sign round on, the same prompt with this in place of its first
two paragraphs, naming both versions:

```text
The resolution changed after the last round: [the resolution](#artifact:ARTIFACT_ID).
Version N is the only one under approval; you reviewed version M. Read the
difference between the two and the rationale, not the whole document again, and
check that your findings were taken in or answered. Stay skeptical about what
changed; what did not change you have already reviewed.
```

## Resume

A turn can end mid-accord (a request returns `pending_approval` or `running`, or
the run is interrupted). On re-entry, do not blindly recreate, resave, resubmit,
publish, or re-request. Read the original/request threads and request status, then
read the resolution artifact:

- `collecting_drafts`: roster, current submitted drafts, and missing required
  authors are the source of truth. Check two things independently: whether every
  participant without a submitted draft still has a request running or awaiting
  approval (request threads and status), and whether your own facilitator draft
  is submitted. Request again every participant whose request was never sent or
  ended failed or interrupted without a submitted draft, but re-request a
  participant at most once; if it fails again, stop and tell User who is
  blocked and why. If User denied a request or stopped a participant (its
  request item is `denied` or `interrupted`), that is User's decision: ask User
  how to proceed instead of re-requesting. Then finish your
  own draft before reading participant drafts; then wait for the remaining
  authors. Stable operation ids make lost responses safe to retry.
- `published`: v1 and its source manifest are the source of truth that synthesis
  completed. `signedCurrent` is the source of truth for current approvals; the
  request thread carries unresolved signing replies.

Artifact versions have no chat-sequence boundary — do not look for replies "since
a version". Revise the published artifact when the resolution must change.

## Final Output

Consensus reached — reply briefly with the link, not the full resolution (the
artifact holds it):

```text
Consensus: approved by facilitator, a, b, c on [the resolution](#artifact:ARTIFACT_ID).
```

"Consensus: not reached" is final — report it only after the single focused
follow-up is exhausted, never while still in progress. If approval is merely
pending, give a short waiting status instead. Not-reached format: Agreed /
Blocking issue / Remaining objection (per participant) / User decision needed.

## Tool Rules

- `app_chat_get_participants` — roster. `app_chat_read_messages` — context and
  replies. `app_chat_request_participants` — participant answers/approvals.
- First round: `app_artifact_create` with `collecting_drafts` creates the durable
  inbox; draft save/submit tools create attributable frozen proposals;
  `app_artifact_draft_read` enforces content audiences; `app_artifact_publish`
  atomically creates v1, its source manifest, and required signers only after all
  required drafts are submitted.
- `app_artifact_set_rationale` sets the unsigned rationale; signatures stay.
- Later rounds: `app_artifact_revise` starts a new unsigned version and preserves
  the signer set. `app_artifact_set_access` changes signers only after a fresh
  revise for a User-approved participant change. `app_artifact_sign` signs the
  current version. `app_artifact_read` / `app_artifact_diff` verify approval and
  compare published versions.
- Reach participants only through the participant-request flow: do not rely on
  plain `@mentions`, and put no `@handle` in any accord message (it can trigger an
  unintended extra run) — refer to participants by plain name.
- After the draft request, finish Step 5 before ending the turn; after any other
  request, end the turn right away. If the request returned `pending_approval`,
  end with exactly: `Participant request is awaiting User approval.` If it
  returned `running`, end with one short waiting status. Do not poll request
  status repeatedly in a turn.
