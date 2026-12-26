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

## Workflow

1. Read the repository instructions. When the change touches what `docs/parity-requirements.md` covers (`AGENTS.md` lists it), read the matching section there and its approved exceptions, not the whole file. Confirm the user-visible requirement and acceptance criteria; ask the user only when a missing product decision would materially change behavior.
2. Inspect the current data flow, ownership boundaries, working tree, and existing tests. Apply the lifecycle check above and preserve unrelated user changes.
3. Implement the smallest correct change that satisfies every acceptance criterion. Cover the user-visible result and the failure cases the changed path can encounter.
4. Read the resulting diff and run the focused checks. For a logic bug, cover the input that previously failed. Use the repository typecheck and build for broad changes or when the affected contract or real-surface check requires them.
5. Where the regression risk lies in the UI or an integration, check the affected interaction through that surface. Use `electron-desktop-qa` for desktop interaction, the installed PWA for a phone interaction and a real worker for remote execution. Exercise the failure and recovery cases the change touches. Ask before an external mutation outside the authorized scope.
6. Apply the separate CLI-review criteria in `AGENTS.md`. Fix confirmed findings and repeat the checks affected by the fix. Report unresolved gaps.

## Compaction

Use the current session’s compaction instructions and permissions. A completed stage is a good boundary when a short handoff can carry the remaining work. Include the current branch, changes, open findings and next check in that handoff.

## Completion

Report the changed files, the checks performed and any remaining gaps.
Commit, push, deploy or release only when the User asks for it or a rule she stated herself says to (her preference notes, her CLAUDE.md or AGENTS.md); a note a member wrote on its own reading of her is not her rule.
