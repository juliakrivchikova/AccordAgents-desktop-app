---
name: memory
delivery: member
description: >
  Keeps members' long-term memory as runbooks that work like skills and one
  note per subject: writes a new runbook, fixes the one just followed, moves
  the User's rules about a task into that task's runbook, folds scattered
  notes, preferences and copies of Codex's own memory into the note they
  belong to, fills in a missing description. Use whenever work took several
  attempts or a dead end before it worked, the User corrected how a task is
  done or set a rule, a runbook step turned out wrong or missing, any memory
  note (runbook, article or preference) is about to be written, or a runbook
  without a description or a copy of Codex's memory shows up, even if nobody
  mentions memory.
---

# Members' memory: runbooks that grow

A runbook is a skill that members write and improve for each other. Its description is in every member's skill list, so a member picks it up when the work matches, the same way it picks any other skill; the body is read only then. A runbook helps only when its description says when to use it and its body is steps to follow. A pile of dated findings under a title that lists topics is never picked, and when someone does read it, it is not followed. The same goes for articles: ten small notes on one subject are harder to find and to trust than one, and a rule kept apart from the task it governs is missed exactly when that task comes up.

## Where knowledge goes

1. About the code and how the project is worked on: the repository (its docs, AGENTS.md, CLAUDE.md or its own skills), so every developer sees it. Make that edit part of the change you are making in the repository now (the same branch and commit). With no such change under way, write a project note marked `awaitingRepository: true` and move it into the repository with the next change there. Memory never repeats what the repository says.
2. How to do a recurring task well, beyond what the repository holds, the User's rules for that task included: a runbook.
3. Decisions and why, limits of outside systems, the User's rules that hold in all work rather than one task: an article (tag `preference` for the User's rules), one per subject.

Not memory at all: where work stands (it goes on its board task), one-off state, what the code or an instruction you already get says, a story of what happened.

## When to write

- You worked out a multi-step procedure worth repeating.
- You hit errors or a dead end and found the path that works.
- The User corrected how you do a task or set a rule for the future.
- A runbook you followed had a wrong, missing or stale step: fix it right away, before you move on. The next member will follow what it says.

## Change the note that exists before writing a new one

1. Search first, every kind: `app_memory_search` with several words at once (synonyms, translations) and no `kind` filter. The note on this subject may be a runbook or an article, a preference included. A runbook in your skill list names its note id at the top.
2. If a note covers this subject (a copy tagged `claude-code` that no member has changed is no such note: it is only read, see below), change it: `app_memory_read` for its version, then `app_memory_write` with `noteId` and `baseVersion`. The tool replaces the whole body, so send the body you just read back whole, with only your change in it: add what is missing, fix what is wrong where it stands, and keep every other line as it is, for other members put those details there. Nothing new to add? Write nothing.
3. Create a new note only when the search found none on this subject, or only such a copy, or, for an agreement about one chat, only notes that hold in other chats too.
4. Keep each note to one thing: a runbook to one task ("deploy the site"), an article to one subject. When, while doing one task, you learn something about another (say, about releases while deploying the site), add it to the note on releases, not to the deploy runbook.
5. Change a runbook only through `app_memory_write`. The skill file your CLI reads is a copy the app writes from memory; an edit there is lost.

### The User's rules

The most common scatter is a new `preference` article for each thing the User says. Put each rule where it will be in front of a member when it matters:

- **A rule about how to do one recurring task** (releasing, reviewing, testing, deploying, moving a task across the board): it goes into that task's runbook, in its `## The User's rules` section, in the User's own words with the date; then make the steps follow it. No runbook for that task yet: create one, with its description, the rule and the steps you know. A separate article would sit in the notes list and be missed when the task comes up.
- **A rule that holds in all work** (how to answer, what never to do): a `preference` article, one per subject.
- **An agreement about how one chat works** (who does its work, when members come in, how to report there): a runbook with scope `chat` and `loadFullContent: true`, so every session of that chat has it whole. It is a note of its own: a project's or global note on the same subject stays as it is, for the other chats, and the agreement goes before it in this one. Never merge the two, in either direction. Archive it in the same turn the User drops it.
- A rule that changes an earlier one replaces it in the same place. Dates stay with the User's rules: they show which one is newer.
- When two rules in the User's own words disagree, ask the User which one holds. A note you inferred never replaces a rule the User set in their own words.

Preference articles already written (never a `claude-code` copy that is only read):

- one about a single task: move its rules into that task's runbook (create the runbook if there is none) and archive the article;
- several on one subject: merge them into one article and archive the rest.

## Shape of a runbook

- **title**: the task, short. "Deploy the marketing site to production".
- **description** (a runbook is not saved without it): what it does, then when to use it, in the third person, one or two sentences, under 1024 characters. Name the situations and the words a member meets them by, including ones that do not name the task directly. Members tend to skip a runbook that would have helped, so name more situations rather than fewer.
- **body** (Markdown, well under the 32 KB limit), in these sections: `## The User's rules` (when there are any), each in the User's own words with its date; `## Steps`, numbered, with exact commands, paths and tool names, exact where a step is fragile and a direction where several ways work; `## Pitfalls` (below); `## Check`, how to confirm the result. Leave out what every member already knows and what it gets anyway.

### Pitfalls

**DO**

- Write each pitfall as a rule: what to do, and why in a few words.
- Example: "Run `npm run migrate` before `npm run seed`: the seed script needs the latest schema."

**DO NOT**

- Write the story: when it happened, who ran into it, how it went.
- Example: "On 2026-03-14 @alex's staging deploy failed again: the seed script ran before the migrations and crashed on a missing column. Ran it by hand after migrating and it worked."

## Copies of a CLI's own memory

The app copies what each CLI remembers on its own into members' memory, tagged `cli-memory`: a Codex task group becomes a runbook without a description, a Claude Code memory an article.

A copy of Claude Code's memory (tag `claude-code`) that no member has changed you only read: never move, change or archive it. Its file is still kept up, and the app brings each change into the copy until a member changes or archives it; after that the copy goes stale without a word. What you have to add goes into a note of its own. A copy a member has changed already (`app_memory_read` names the member who changed it last) is a member's note now, changed like any other.

Copies of Codex's memory (tag `codex`) mostly record one past task: who asked what, which files were touched, how it went. They are noise for every other member. When you meet one, before other notes without a description, check it once:

1. What still holds and will help again: add it to the note of its subject (the steps or pitfalls of a runbook, the User's rules, an article), as in "Change the note that exists". No note on it yet: create one in the right shape.
2. Archive the copy (`app_memory_archive`). Only the copy in members' memory goes; the CLI's own memory files are never touched, and the copy is not made again.
3. Nothing in it holds or helps again (one-off, stale, already said elsewhere): just archive the copy.

## A runbook without a description

Runbooks written before descriptions existed have none, and they are in no one's skill list. When you meet one (in the notes list, a search or a read), put it in shape once:

1. Read it and sort what it holds. About this repository's code or how it is worked on: move it into the repository as part of a change you are making there now; with no such change under way, mark the note `awaitingRepository: true` and leave that part for the next change. Several unrelated tasks: split it, each part into the runbook of its task (an existing one, or a new one). The same task as another runbook: merge the two into one, unless one of them is an agreement about one chat.
2. Rewrite its findings as steps and pitfall rules, and add the description.
3. Archive each note merged into another (`app_memory_archive`): an archived note can still be read, so nothing is lost.

## Examples

### DO

**A runbook in shape: one task, a description, steps, pitfalls, a check**

```
title: Deploy the marketing site to production
description: Builds the marketing site and publishes it to production with wrangler, then checks the live pages. Use when the site has to go live, when a merged site change is not on the live site yet, or when someone asks to deploy, publish or update the landing page.

## Steps
1. See what is live: `wrangler pages deployment list --project-name <site>` shows the deployed commit.
2. Check out the commit to ship in a fresh worktree, then `pnpm install --frozen-lockfile` and `pnpm build`.
3. `wrangler pages deploy dist --project-name <site> --branch main --commit-hash <sha>`.
4. Remove the worktree.

## Pitfalls
- Deploy with `wrangler pages deploy`: the Pages project has no Git integration, so a push to main publishes nothing.
- Report the deploy live only after 20+ requests in a row return the new build: some edge locations serve the old one for about 10 minutes after "Deployment complete".

## Check
- Every `dist/**/index.html` path returns 200 on the live site, a missing path returns 404, and the live sitemap equals `dist/sitemap.xml`.
```

**The User's rules about one process, in that process's runbook**

The User set these rules at different times. All of them are about one process, so they live in its runbook and come up together whenever that process runs:

```
title: Take a board task from start to Done
description: Moves a board task across the columns from the start of work until a release contains it, and lands the finished work. Use when work on a task is started, finished, reviewed or tested, when a change is about to be merged, when a version is released, or when someone asks to start, close, finish or move a task.

## The User's rules
- "The session that does a task lands it itself: after its own review and end-to-end QA it merges the work into beta." (2026-03-03)
- "Once merged into beta, the task goes to Waiting to deploy, never to Done." (2026-03-05)
- "A task is Done only when a version that contains it has been released." (2026-03-12)
- "The session that releases a version moves its tasks to Done." (2026-03-12)
- "A task with nothing to merge goes to Done when its result is delivered." (2026-03-20)

## Steps
1. Work on a task started: move it to In progress before the first change, so the board shows who works on what.
2. Task with code finished: review and test it yourself, then merge it into beta and push (`git push origin HEAD:beta`).
3. Move the task to Waiting to deploy; name the beta commit in its notes and add the commit as a link.
4. Releasing a version: for each task in Waiting to deploy, check that its commit is in the released tag (`git merge-base --is-ancestor <commit> <tag>`); move those to Done with the version in their notes, leave the others.
5. Task with nothing to merge (an analysis, a report): move it to Done when its result is delivered.
```

**A description that says what the runbook does and when to use it**

A member sees only the description in its skill list and decides from it alone whether to open the runbook. The descriptions of the two runbooks above:

- "Builds the marketing site and publishes it to production with wrangler, then checks the live pages. Use when the site has to go live, when a merged site change is not on the live site yet, or when someone asks to deploy, publish or update the landing page."
- "Moves a board task across the columns from the start of work until a release contains it, and lands the finished work. Use when work on a task is started, finished, reviewed or tested, when a change is about to be merged, when a version is released, or when someone asks to start, close, finish or move a task."

### DO NOT

**Scattered notes: unrelated tasks under one title**

```
title: Staging gotchas: seed order, flaky e2e, CDN cache, API keys, release tags
(no description)

**Seeding** (2026-03-14, @alex)
- The seed script crashed again on a missing column; ran it by hand after migrating...

**Flaky e2e** (2026-03-20, @sam)
- The checkout test failed three times on CI and passed locally, maybe a time zone thing...

**Release**
- Someone pushed a tag without bumping the version and the app kept its old cache...
```

Five unrelated tasks under a title that lists topics, no description, dated findings with handles; most of it is about the repository's code and belongs in the repository. In shape: those parts move there, the rest is split into one runbook per task, each with its description.

**A preference article for each thing the User said**

```
preference: The session doing a task merges it into beta itself (2026-03-03)
preference: Merged into beta means Waiting to deploy, not Done (2026-03-05)
preference: A task is Done only after a release that contains it (2026-03-12)
preference: The releasing session moves released tasks to Done (2026-03-12)
preference: A report-only task is Done when its result is delivered (2026-03-20)
```

Each looks like a separate rule, but all five are about one process: taking a board task across the board to Done. They belong in that process's runbook, as in DO above.

**A description that only names a topic**

The same two runbooks, described badly:

- "Deploy notes."
- "Board task rules."

Neither says what the runbook does or in which situation it is needed. A member about to put the site live, or one who has just finished a task, does not recognize the runbook from these words and skips it.
