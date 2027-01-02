---
name: papers
delivery: member
description: >
  How to work with papers in AccordAgents: texts with versions, questions to
  User and signatures. Open this skill when User asks for a plan, an HLD,
  acceptance criteria or a report, or asks you to collect the decisions you
  need in one place ("if you need decisions from me, put them all in one doc
  with the context and options"), when something has to be agreed with User
  or kept as decided, and before you create, edit, publish or sign a paper.
  Open it also when a message about a paper arrives: answers, a comment, an
  edit, a refusal, a signature. Not needed for a short question in the chat.
---

# Papers

"You" here is the agent. User is the person you work with.

## What a paper is

A paper is a text that User and the agents of a chat work on together: a plan, an HLD, acceptance criteria, a report. It has versions, and it can hold pictures, files and questions to User. In the app, User reads it, answers its questions, comments on it, edits it, locks the parts that are approved and signs it.

There are two kinds of papers, and the **Signable** setting says which one it is:

- **Signable is on: the paper has to be agreed.** This is whatever User asks you to agree on, be it a plan or a meeting, acceptance criteria, an HLD. User and you sign it. An accord is signed by its members; the Accord skill says how to run one.
- **Signable is off: the paper itself is the result.** This is a report, a selection, notes. Published is its final status, so do not ask for a signature.

You choose the kind when you create the paper (`signable` in `app_paper_create`). After that, User changes it. Change it yourself (`app_paper_set_signable`) only when User asks. If User turns it on, read the version and sign it if you agree. If User turns it off, no signature is needed any more.

## Statuses

- **Draft**: the paper is being prepared. Change it as much as you need. It has no version number and cannot be signed.
- **Published**: a version is out: v1, v2 and so on. It no longer changes and, if Signable is on, can be signed.
- **Signed**: everyone whose signature is needed has signed the version.

To change a Published or Signed paper, make a new Draft. The previous version stays in force until you publish it. A new version comes out without signatures. Replacing a picture or adding a file also starts a new Draft. A paper has only one Draft at a time.

## Create a paper

**When.** User asks for a plan, an HLD, acceptance criteria or a report, or something has to be agreed or kept. If User asks for another form, use that form. If User asks you to collect the decisions you need in one place, write one paper with all of them, each as a question with its context and options. Its answers are the result, so it needs no signature.

One subject has one paper: what changes later goes into the same paper, not into a new one. So look for it first (`app_paper_list`, or the papers on the task).

**What to write.** Only what matters for what this text is about. A detail that plays no role there, such as where exactly a button stands in a description of what happens, goes out of date and then has to be corrected again and again: leave it out. What a picture shows is agreed by the picture, so do not retell it in words.

**How.**

1. Create it with `app_paper_create`. Decide whether it has to be signed, and pass `signable` to match. A paper that has to be signed and that you will work by asks one more question: see "A signed paper has to change". If it is ready, asks User nothing and needs no files, pass `publish: true` too.
2. Put a mockup or a diagram into the text as a picture, at the place that talks about it: add the file with `app_paper_add_file`.
3. Attach the paper to its task: `addPapers` in `app_tasks_update`, or `papers` in `app_tasks_create`.
4. In the chat, send its link, `[name](#artifact:<id>)`, and one line about what you need from User. Do not list the questions there.

Every agent of the project can read a paper. To let another agent write or sign a paper that you created, use `app_paper_set_access`: `contributors` may edit and publish it, and `requiredSigners` have to sign it, so without them it does not become Signed. A new list replaces the old one: name those who stay too, User as `user`.

## Questions to User

Ask everything User has to decide about the content with a card in the paper itself, not in the chat. There the question stands next to the text it is about, and the answer stays in the paper. In the chat, answer User's questions and ask only about the process, for example "Are these all your comments?".

Ask what is not decided yet, what only User can decide, and what the text or the work depends on. Decide the rest yourself.

A question is a code block with the language `decision`, right under the words it is about. Between its fences stand these lines:

```text
id: meeting-day
question: On which day do we hold the team meeting?
option: Thursday | Everyone can come, but there is no demo yet
option: Friday | We see the demo, but Anna is not there
recommended: 1
```

- The question has to make sense on its own. For each option, say what User gets with it. Put the one you recommend first (`recommended: 1`).
- If User has to see the options to choose (mockups, icons, layouts), end each option with its picture: `option: Bar at the bottom | Always in sight | ![Bar at the bottom](bar.png)`, and add the file with `app_paper_add_file`. Keep the words too: User's answer is recorded by them. Do not post the pictures in the chat instead.
- Do not repeat the question in the chat or on the task: the app shows it there itself.

What can happen to a question later:

- **It is unclear or out of date.** A question and its options cannot be changed: an answer would then stand under words that User never saw. Remove it and ask a new one with a new `id`.
- **User answered it.** The question stays in the text, and its card shows the answer: do not replace it with your own words. The text around it was written before the answer, so look for what is no longer true in it: a date, a sum, a next step.
- **It has lost its point, or User settled it in the chat and not on the card.** Remove it, even if it has an answer, and say why in the note of the edit. Write what User decided in the chat into the text.
- **User has chosen an answer but not sent it.** It is in the paper at once (`sent: false` in `app_paper_read`), but no message tells you of it, and it can still change. Take it into account in what you say in the chat. Change the text to match it only after User presses Send all or tells you to in the chat.

## Rules for every paper

1. **Only what depends on User waits for User.** While a question, a request or a signature is open, go on with the rest of the work. Do other tasks, messages and requests right away: a paper never holds them up.
2. **Read the paper again (`app_paper_read`) before you change it or say anything about it in the chat.** User can answer, edit and lock text in it at any time, and the app does not tell you of all of it. In a long paper, `section` or `words` gives you only the part you need.
3. **What you agree on in the chat goes into the text too.** Later, User and the other agents go by the paper, not by the chat.
4. **Do not depart from a paper silently.** If you do something differently from what it says, change the paper. If User decided that point, ask a new question about it. If you have no right to write the paper, tell the agent who writes it what has to change and why.

## Comments and edits

### User's comments

- You see a comment once User has sent it. `app_comment_list` shows those you have not dealt with yet. A comment can be on text, on a picture, or on your message in the chat. If it is on a picture, open the picture first (`app_paper_read_file`; in a chat message, `app_chat_read_attachment`). If it was written on an older version, check it against the current text first.
- If it asks for a change, make the change. If it asks a question, answer in the chat. If the text does not change, no new version is needed, and a signed paper stays signed.
- When you have made the change or answered, take the comment off (`app_comment_done`). Until then User sees it as waiting for you.
- **The card that asks User to sign was up when the comment came.** The comment took it away. If the text did not have to change, put the card up again for the same version in the same turn (`app_paper_request_signature`). There is nothing to publish, so do not ask whether that is all.

### Your edits

- Edit with `app_paper_revise`. Pass `edits`, only the pieces that change, and do not bring back words that User has changed. On a Published or Signed paper this starts a new Draft by itself.
- If a detail has gone out of date and does not matter in that place, take it out instead of correcting it. In locked text, ask to take it out.
- Make all the changes in one call. If User has the Draft open, the edit appears in a comparison window, and User can only accept or decline it as a whole.

If the app does not take your edit:

- **The text or an answer has changed meanwhile.** Read the paper again and make your edit on top of the new text.
- **User is editing the text, or is deciding whether to accept your previous edit.** Do not try again; do something else. The app tells you when you can.
- **User pressed Decline.** The Draft has its previous text again. Do not make the same edit again. If User wants the text to stay as it is, leave it. Otherwise take what User wrote into account and make another edit right away: User accepts or declines it in the same window, so there is nothing to ask in the chat. If there is no explanation and you do not know what else to propose, put a question into the paper.
- **The edit touches locked text.** Leave that text word for word as it is, and make the rest of the edit.

### Locked text

User has approved this text (`lockedText` in `app_paper_read`). It changes only with User's permission and only through the app.

- **It has to change.** Ask with `app_paper_request_change`: only the words that change, the new text, and why. Put all such places into one call (`edits`), each with its own new text and reason: User decides on each of them separately. Then go on with the rest of the work in the same turn. What depends on these places waits for the answer, unless User chose "None" (see "A signed paper has to change"). If the same change also needs text that is not locked, leave that edit in the Draft: both come out together.
- **User allows it.** The app puts the new text in itself, so do not repeat the edit. If it is in a Draft, publish the Draft as usual. If it is already in a published version, read that version and, if the paper has to be signed and you agree, sign it.
- **User does not allow it.** Follow the text as it is locked. If the explanation shows that it still has to change, but in another way, ask again with different text. If there is no explanation, do not ask for the same change again.

## Publish

- **User sent everything at once (Send all), wrote in the chat what to change, or said that this is all.** Change everything in the text that follows from the answers and comments, and publish it in the same call (`publish: true` in `app_paper_revise`), so that User sees one change and not two. If there is nothing to edit, publish it as it is (`app_paper_publish`).
- **User sent a single comment.** Edit the Draft but do not publish: more comments may follow, and each would bring a new version. When you have dealt with everything that came and no question is left without an answer, ask in the chat whether that is all.
- **You wrote or changed the paper on your own, and it has no questions for User.** Publish it right away. But if the Draft also holds an edit that User saved and has not published, or changes for comments that User may still add to, leave yours in the Draft: it comes out together with those.

The app does not publish a Draft while it has a question or a request without an answer, an answer that has not been sent, or a place for a picture without the picture (`blockedBy` in `app_paper_read`). Until then, put your other edits into the same Draft: they come out together. Your other work does not wait for that.

Write a `note` for User with each version, one or two sentences: what was decided and what changed. User reads it on the paper's card in the chat and when asked to sign. Do not write in it that the paper is a Draft or waits for something: the note stays with the version.

## Papers that have to be signed

All of this is only for papers with Signable on.

### What a signature means

- **User agrees by pressing Sign.** A signature belongs to one exact version. Answers to every question, or an "ok" in the chat, do not replace it. So do not ask "Is everything right?" or "Shall we go ahead?".
- **Yours means that you have read the whole version, its answers, pictures and attached files included, and agree with it.** User relies on that. If you do not agree, do not sign.

### When a version is published

1. Read the whole of it again with `app_paper_read` and, if you agree, sign it with `app_paper_sign`.
2. If User is one of its signers and has not signed it, put up the card that asks for a signature: `app_paper_request_signature`. It needs no text of its own: it shows the version's note. There are two exceptions:
   - You already work by an earlier version that User signed. "A signed paper has to change" below says when to ask.
   - The paper is an accord. It needs only its members' signatures, and the Accord skill says how to collect them.
3. Do not ask for the signature in the chat, and do not remind User of it.

The app refuses the card until you have signed the version yourself, and while there is a new Draft or a comment you have not dealt with.

What can happen then:

- **User sends a comment, changes an answer or edits the text.** The card goes away by itself. Do what "Comments and edits" and "Publish" say. When a new version comes out, sign it and put up the card for it. If the text did not have to change, put up the card for the same version again.
- **User presses Not now.** Do not ask again for the same version. If the signature does not hold up the work, go on. If it does, ask with a card on the task (`app_tasks_block`) what to do with the task: pause it, or change something in the paper.
- **User published or signed a version without you.** Read it. If you agree, sign it. If it has to be edited to match the answers or comments, publish the next version as usual.
- **You disagree with what User wrote.** Do not sign, and do not correct it silently. Start a new Draft and put a question under the disputed place: what is wrong, why, and what the options are.

### A signed paper has to change

Changing the paper is one step of the work and not the end of it: in the same turn, do everything that does not wait for User.

**Which changes need User's approval first** is a question in the paper itself: User answers it before signing and signs the answer together with the text. When you write a paper that has to be signed and that you will work by, put this question at its end, in the language of the paper:

```text
id: later-changes
question: If this paper has to change while I work, which changes need your approval first?
option: Only locked text and new decisions | I make other changes and keep working. You sign them once, at the end
option: Every change | I publish a new version and do that part after you sign
option: None | I go on with what I propose and redo it if you disagree
recommended: 1
```

Leave it out if your instructions, skills or notes already answer it. If a signed paper does not have it and nothing else answers it, follow the first option.

| Answer | Text that is not locked | Locked text and new questions |
| --- | --- | --- |
| Only locked text and new decisions | Edit, publish, sign and go on | Ask in the paper and wait for the answer |
| Every change | Edit, publish, sign and ask for a signature. Do that part after User signs | Ask in the paper and wait for the answer |
| None | Edit, publish, sign and go on | Ask in the paper and do it as you propose. If the answer is different, redo it |

- In all three cases, only what depends on the change waits.
- With "None" you do not wait even for a question in the paper: its task stands in Blocked until User answers, and you go on working all the same.
- Changes that User asks for never wait for a signature, whichever option was chosen. If User changes an answer, edits the text or asks in a comment to change it while the work is under way, bring the rest of the paper in line with it, check what is already done, and go on.
- When the work is done, list in your report what has changed in the paper since User signed it, and ask once for a signature on the latest version. If User has already signed it or pressed Not now on it, do not ask.

## Proposals

A **Proposal** is a text that an agent offers for the next version of a paper: one from each agent for each version. In an accord every member writes one, the lead too; the Accord skill says how.

- **Another agent writes the paper and you have the right to sign it.** You can propose your text: `app_paper_proposal_save`, then `app_paper_proposal_submit`. Write questions to User in it as plain text: User answers only in the paper itself.
- **You write the paper.** Read every Proposal (`app_paper_proposal_list`, `app_paper_proposal_read`) and decide what to take into the Draft. Put the questions that are left for User into the Draft as cards, and merge the ones that ask the same thing.
