---
name: implement-change
description: >
  Implement requested features and fixes, verify the affected behavior and select
  review according to the regression risk.
---

# Implement Change

Own the change end to end. Do not replace implementation with planning or delegate participant-owned stages unless the user explicitly asks for delegation.

Use the verification rule in `AGENTS.md`. The author owns the checks and review that the change requires.

## Verify the affected lifecycle

Before editing, trace the affected path from the user action to its final result.
Keep a compact map in the working context: states and transitions, who owns each
state, and where data is applied, persisted, acknowledged or sent outside the app.
Read the connected callers and consumers, including unchanged code.

For each new state or mechanism, identify its interactions with existing
transitions and verify the applicable cases: cancellation before and during work,
failure before and after persistence, duplicate or delayed delivery, reconnect,
and restart. Choose cases from the actual path; do not invent irrelevant work.
Exercise the coordinating path across its real boundaries; focused fault-injection
tests support real end-to-end QA, and a helper test alone does not prove the caller.

If a finding recurs in the same path, stop patching individual symptoms: re-read
the whole affected path, identify shared failure causes, and check sibling
transitions before the next fix. Then rerun earlier regressions and the cases
introduced by the fix. Keep edits within the authorized scope.

In review and completion notes, distinguish verified cases, failures, and cases
not checked; report remaining gaps without claiming the path is fully verified.

## Scope and safety gates

- **One risk per PR**: keep each PR to 1 or 2 related subsystems. Never bundle an Electron or runtime upgrade with feature, performance, or UI changes in the same branch.
- **Guard tests are not rewritten silently**: when a pre-existing test fails, treat it as a potential real regression first. Never weaken, delete, or rewrite a pre-existing guard test without stopping and showing the User the old test name, its assertion, and any matching decision in `docs/`.
- **Check recorded decisions before proposing feature removal**: before removing or narrowing any user-facing feature or default, search `docs/` (especially `docs/parity-requirements.md` and `docs/main-session.md`) for recorded User decisions. Quote any prior decision verbatim when asking the User.
- **Review manifest and post-fix re-review**: run `npm run review:manifest -- --base origin/beta --strict` (or `--committed-only --strict` once changes are committed) to inspect all changed files (tests included), <=400-line chunks, modified pre-existing tests/assertions, `ui-*` token validity, and affected `docs/` decisions. Once the User has approved committing and review is clean (with all fixes committed), record the SHA-bound receipt with `npm run review:manifest -- --base origin/beta --committed-only --write-status` (stored under `.git/`). Before opening a PR or pushing to `beta`, verify with `npm run review:manifest -- --base origin/beta --committed-only --check-status --strict`: any new commit invalidates the receipt and requires a post-fix re-review before writing a new receipt (commit any logic-changing fixes before checking).

## Workflow

1. Read `docs/parity-requirements.md` and the repository instructions. Confirm the user-visible requirement and acceptance criteria; ask the user only when a missing product decision would materially change behavior.
2. Inspect the current data flow, ownership boundaries, working tree, and existing tests. Apply the lifecycle check above and preserve unrelated user changes.
3. Implement the smallest correct change that satisfies every acceptance criterion. Cover the user-visible result and the failure cases the changed path can encounter.
4. Read the resulting diff and run the focused checks. For a logic bug, cover the input that previously failed. Use the repository typecheck and build for broad changes or when the affected contract or real-surface check requires them.
5. Where the regression risk lies in the UI or an integration, check the affected interaction through that surface. Use `electron-desktop-qa` for desktop interaction, the installed PWA for a phone interaction and a real worker for remote execution. Exercise the failure and recovery cases the change touches. Ask before an external mutation outside the authorized scope.
6. Run `npm run review:manifest -- --base origin/beta --strict` and apply the separate CLI-review criteria in `AGENTS.md`. Fix confirmed findings, repeat the checks affected by the fix, and re-review any logic-changing fix. Once the User has approved committing and all fixes are committed, record the review receipt (`--committed-only --write-status`) and verify it (`--committed-only --check-status --strict`) before opening a PR or pushing. Report unresolved gaps.

## Compaction

Use the current session’s compaction instructions and permissions. A completed stage is a good boundary when a short handoff can carry the remaining work. Include the current branch, changes, open findings and next check in that handoff.

## Completion

Report the changed files, the checks performed and any remaining gaps.
Commit, push, deploy or release only when the User asks for it or a rule she stated herself says to (her preference notes, her CLAUDE.md or AGENTS.md); a note a member wrote on its own reading of her is not her rule.
