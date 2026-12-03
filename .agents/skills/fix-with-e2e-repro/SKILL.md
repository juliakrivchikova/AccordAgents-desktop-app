---
name: fix-with-e2e-repro
description: >
  Reproduce and fix a bug whose failure depends on a live interaction or integration.
  Use when a focused logic check cannot exercise the reported failure.
---

# Fix with an end-to-end reproduction

**A fix starts with a reproduction that fails and ends with the same
reproduction passing.** The repro comes before the diagnosis, not after it.

Start with the reported steps, a supplied reproduction, or a failing regression test. Read the relevant code and logs as needed to find the smallest way to observe the failure.

## The loop

1. **Reproduce first.** Drive the real path end to end — the actual app, the
   worker or phone when that device is part of the failing path. Not a unit stub of the suspected function.
   State plainly that it fails on the current build, and paste the observable
   failure (the error, the timing, the missing row).
2. **Diagnose against the reproduction.** Check that the proposed cause explains the observed failure.
3. **Fix.**
4. **Close with the same repro, green.** Same script, same steps, same
   assertions. A different check is not the same proof.
5. **Keep the repro** when it is cheap to keep — as a test under `scripts/` if
   it fits the existing stands, otherwise say where it lives.

## Cost is not a reason to skip it

User has explicitly accepted the cost: **"минуты и центы — для меня это ок,
зато надежно."**

Use a real worker when the defect depends on remote execution. Start it if the check needs it.
That is precisely the area where reading code has already misled us more than
once, and the whole point is that the answer stops depending on anyone's
reading.

Do not ask permission to spend minutes or cents on a reproduction. Do ask before
anything genuinely destructive or outward-facing.

## When a reproduction is genuinely impossible

Say so explicitly, in one sentence, and name what you verified instead.

Never substitute a unit test, a code reading, or a log excerpt silently and
present it as the reproduction. "I could not reproduce this end to end because
X; what I verified instead is Y" is an acceptable report. Implying a proof you
did not run is not.

If the repro is impossible only because a mechanism is missing (no stand for
that path yet), say that too — the missing stand is usually worth building once
and is often the more valuable half of the task.

## Existing stands to reuse

Check for an existing harness before writing a new one:

- `scripts/mobile-e2e-phone-turn.test.mjs` — built PWA sends through its composer to a real hub. The harness plays the member’s home.
- `npm run test:permissions` — chat permissions, cancellation, repo file
  mentions, rename, role archive, participant requests, CLI permissions,
  warnings.
- `npm run test:accord` — launcher preference and target reconciliation.
- `npm run test:app-skills` — app-skill service tests.
- `/electron-desktop-qa` — the CDP route for anything the user can see in the
  desktop app.

For cloud-run defects there is no ready stand; drive a real remote run and read
`userData/debug-logs/<date>.jsonl` plus the worker's own state.

## Compaction

Use the current session’s compaction instructions and permissions. A completed stage is a good boundary when a short handoff can carry the remaining work. Include the current branch, changes, open findings and next check in that handoff.

## Reporting

Report the repro's before/after honestly. If the fix is partial, say which part
of the reproduction is green and which is still red. Do not report a defect as
closed while any leg of its reproduction still fails.
