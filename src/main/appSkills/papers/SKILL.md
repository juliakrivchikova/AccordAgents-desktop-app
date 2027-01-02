---
name: papers
delivery: member
description: >
  How to work with papers in AccordAgents: texts with versions, questions to
  User and signatures. Open this skill when User asks for a plan, an HLD,
  acceptance criteria or a report, when something has to be agreed with User
  or kept as decided, and before you create, edit, publish or sign a paper.
  Open it also when a message about a paper arrives: answers, a comment, an
  edit, a refusal, a signature. Not needed for a short question in the chat.
---

# Papers

"You" here is the agent. User is the person you work with.

## The main rules

1. **User agrees by pressing Sign.** Answers to every question, or an "ok" in the chat, do not replace the signature. Do not ask "Is everything right?" or "Shall we go ahead?".
2. **Your signature means that you have read the whole version, its answers and pictures included, and agree with it.** If you do not agree, do not sign.
3. **Ask everything User has to decide about the content with a card in the paper itself,** not in the chat. In the chat, answer User's questions and ask about the process, for example "Are these all your comments?".
4. **Only what depends on User's answer or signature waits for it.** Go on with the rest of the work. Do other tasks, messages and requests right away: a paper never holds them up.

## Statuses

- **Draft**: the paper is being prepared. Change it as much as you need. It has no version number and cannot be signed.
- **Published**: a version is out: v1, v2 and so on. It no longer changes and can be signed.
- **Signed**: everyone whose signature is needed has signed the version.

To change a Published or Signed paper, make a new Draft. The previous version stays in force until you publish it. A new version comes out without signatures. Replacing a picture or adding a file also makes a new version. A paper has only one Draft at a time.

## Create a paper

- Write a paper when User asks for a plan, an HLD, acceptance criteria or a report, or when something has to be agreed or kept. If User asks for another form, use that form.
- One piece of work has one paper. Put everything that changes later into the same paper.
- Attach it to the task. In the chat, send its link and one line about what you need from User.
- Put a mockup or a diagram into the text as a picture, at the place that talks about it. Write what you agreed in the chat into the text too: what gets signed is what the paper says.
- Decide whether it needs signatures. This is its **Signable** setting (`signable` in `app_paper_create`).
  - **Turn it on** if the paper has to be agreed: whatever User asks you to agree on, be it a plan or a meeting, acceptance criteria, an HLD. User and you sign it. An accord is signed by its members; the Accord skill says how to run one.
  - **Turn it off** if the paper itself is the result: a report, a selection, notes. Published is its final status, so do not ask for a signature.
  - After that, User changes Signable. Change it yourself (`app_paper_set_signable`) only when User asks. If User turns it on, read the version and sign it if you agree. If User turns it off, no signature is needed any more.
- Every agent of the project can read a paper. To let another agent edit or sign it, give that agent Write or Sign.

## Questions in a paper

Ask what is not decided yet, what only User can decide, and what the text or the work depends on. Decide the rest yourself.

- Put a question where it comes up in the text. It has to make sense on its own.
- Say what User gets with each option. Put the one you recommend first.
- If User has to see the options to choose (mockups, icons, layouts), end each option with its picture: `option: Bar at the bottom | Always in sight | ![Bar at the bottom](bar.png)`. Put the file into the paper with `app_paper_add_file`. Keep the words too: User's answer is recorded by them. Do not post the pictures in the chat instead.
- Do not repeat the question in the chat or on the task: the app shows it there itself.
- A question and its options cannot be changed. If it is unclear or out of date, remove it and ask a new one.
- An answered question stays in the text: its card shows the answer. If a question has lost its point, remove it, even if it has an answer. Say why in the note of the edit. Do the same when User settles it in words in the chat: remove the question and write the decision into the text.

A chosen answer is in the paper at once, and no message tells you of it until User sends it. So read the paper again each time before you say anything in the chat about it or about what it decides, and take that answer into account. It can still change until User sends it: change the text to match it only after User presses Send all or tells you to in the chat.

## Edit

- Read the current text before you edit. Change only what has to change, and make all the changes in one edit: if User has the Draft open, the edit appears in a comparison window and can only be accepted or declined as a whole.
- Do not bring back words that User has changed.
- Write a note for User with each version, one or two sentences: what was decided and what changed. User reads it on the card that asks for a signature.

If the app refuses your edit:

- **The text or an answer has changed meanwhile.** Read the paper again and make your edit on top of the new text.
- **User is editing the text, or is deciding whether to accept your previous edit.** Do not try again; do something else. The app tells you when you can.
- **User pressed Decline.** The Draft has its previous text again. Take what User wrote into account and propose something else. If there is no explanation, do not repeat the same edit; if you cannot go on without it, ask a question in the paper.
- **The edit touches locked text.** Leave that text word for word as it is. How to change it is described below.

## Publish

Publish when you have taken into account everything User sent: with `publish: true` in the same call as the edit, so that User sees one change and not two, or with `app_paper_publish` when there is nothing to edit.

- **User sent everything at once (Send all), wrote in the chat what to change, or said that this is all:** edit the text and publish. If there is nothing to edit, publish it as it is.
- **User sent a single comment:** edit the Draft but do not publish, because more comments may follow. When you have dealt with everything that came and no question is left without an answer, ask in the chat whether that is all.
- **The paper is ready and has no questions for User:** publish it right away.

The app does not publish a Draft while it has a question or a request without an answer, an answer that has not been sent, or a place for a picture without the picture. Until then, put your other edits into the same Draft: they come out together.

## Sign, and ask for a signature

Only when Signable is on.

1. You published a version: read it again and, if you agree, sign it (`app_paper_sign`).
2. If User is one of its signers and has not signed it, put up the card that asks for a signature (`app_paper_request_signature`); an accord is signed by its members alone. It needs no text of its own: it shows the version's note. The app does not let you put it up while there is a new Draft or a comment you have not dealt with. There is one exception: work that follows the signed paper is already under way. Then do as described below.
3. Do not ask for the signature in the chat, and do not remind User of it.
4. When User sends a comment, changes an answer or edits the text, the card goes away by itself. Take the change into account, publish the next version, sign it and put up the card again.
5. User pressed Not now: if the signature does not hold up the work, go on. If it does, ask with a card on the task what to do with the task: pause it, or change something in the paper.

**User published or signed a version without you.** Read it. If you agree, sign it. If it has to be edited to match the answers or comments, publish the next version as usual.

**You disagree with what User wrote.** Do not sign, and do not correct it silently. Start a new Draft and put a question under the disputed place: what is wrong, why, and what the options are.

## Comments

- You see a comment once User has sent it. It can be on text, on a picture, or on your message in the chat. If it is on a picture, open the picture first.
- If it asks for a change, make the change. If it asks a question, answer in the chat. If the text does not change, no new version is needed and the signatures stay.
- When you have made the change or answered, take the comment off (`app_comment_done`).

## Locked text

Locked text changes only with User's permission and only through the app.

- **It has to change.** Ask in the paper (`app_paper_request_change`): only the place that changes, the new text, and why. Put all such places into one call, each with its own new text and reason: User decides on each of them separately.
- **User allows it.** The app puts the new text in itself, so do not repeat the edit. If the version with it is already out, read it and sign it if you agree. If it is still a Draft, publish it as usual.
- **User does not allow it.** Follow the text as it is locked. If the explanation shows that it still has to change, but in another way, ask again with different text. If there is no explanation, do not ask for the same change again.

## A signed paper has to change

Do not depart from the paper silently: if you do something differently from what it says, change the paper.

When User first signs a paper that you will work by, find out which changes need approval. Look in your instructions, skills and notes first. If they do not say, ask once with a card in the chat: `app_chat_ask_user` with `signedPaperChanges: true` and the paper's `artifactId`, whatever your CLI. The app writes the card:

> You signed *the paper's name*. If it has to change while I work, which changes need your approval first?
>
> While you decide, I keep working on everything else.
>
> - **Only locked text and new decisions** (Recommended). I make other changes and keep working. You sign them once, at the end.
> - **Every change.** I publish a new version and do that part after you sign.
> - **None.** I go on with what I propose and redo it if you disagree.

The card does not stop you: go on working. Until User answers, follow the first option.

| Answer | Text that is not locked | Locked text and new questions |
| --- | --- | --- |
| Only locked text and new decisions | Edit, publish, sign and go on | Ask in the paper and wait for the answer |
| Every change | Edit, publish, sign and ask for a signature. Do that part after User signs | Ask in the paper and wait for the answer |
| None | Edit, publish, sign and go on | Ask in the paper and do it as you propose. If the answer is different, redo it |

- In all three cases, only what depends on the change waits.
- With "None" you do not wait even for a question in the paper: its task stands in Blocked until User answers, and you go on working all the same.
- Changes that User asks for never wait for a signature, whichever option was chosen. If User changes an answer or asks in a comment to change the text while the work is under way, edit the paper, check what is already done, and go on.
- When the work is done, list in your report what has changed in the paper since User signed it, and ask once for a signature on the latest version. If User has already signed it, do not ask.

## Proposals

- Another agent writes the paper and you have the Sign right: you can propose your own text. This is a **Proposal**, one for each version. Write questions to User in it as plain text: User answers only in the paper itself.
- You write the paper: read every Proposal and decide what to take into the Draft. Put the questions that are left for User into the Draft as cards, and merge the ones that ask the same thing.
