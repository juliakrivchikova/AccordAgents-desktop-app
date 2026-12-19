---
name: verify
description: >
  Check a change in AccordAgents by really running the affected part before
  handoff, commit, merge or push: which check fits which kind of change, the
  exact commands, and the evidence to show.
---

# Verify a change

Choose the smallest check that can expose the regression. How to choose is in
"Verifying changes" in [AGENTS.md](../../../AGENTS.md); this skill holds the
commands. In a fresh clone run `npm ci` first.

## Pick the check

| What changed | Check |
| --- | --- |
| Wording or documentation | Read the changed text in context and try every changed link and command. A command with real consequences (a deploy, a release, a publish) is checked by reading its code, or with its dry-run mode where it has one, and is never run. |
| Types, file structure, renderer styles | `npm run check` (type checks and every lint guardrail; `npm run typecheck` alone is the quick one). |
| Isolated main-process or shared logic | Its test: `npm run build:main`, then `node --test --test-force-exit dist/main/main/services/<name>.test.js` (a test under `src/shared` builds to `dist/main/shared/`). When several tests cover the change, the smallest matching `test:*` script in `package.json`. |
| An interaction or a layout | The running app, through the `electron-desktop-qa` skill. |
| IPC, persistence, the server or a worker | The affected path across that boundary, with restart, cancellation or another device when the change can affect them. |

## Run it

1. Go through the part that changed the way someone would use it.
2. When the change runs code, try one input that should fail (bad input, a cancelled run, a missing file) and confirm it fails the way it should.
3. Show the evidence: the command with its output, or a screenshot taken over CDP.

A separate test instance of the app starts only with `ACCORDAGENTS_QA_BACKGROUND=1`, as in the `electron-desktop-qa` recipe, so it never takes the user's focus.

## Finish

Stop everything you started (test instances, dev servers, watchers), each by its exact PID, port or profile path. Report the checks you ran, their results and what is still unverified.
