---
name: design-diff
description: >
  Compare a live AccordAgents UI component against its design handoff and get a
  computed-style delta table (radius, padding, gap, font, color) plus side-by-side
  screenshots. Use for a visual change with a matching design handoff, or for a requested design comparison.
---

# Design Diff

Catch where an implementation drifts from the design handoff without hand-eyeballing
screenshots. The engine renders the handoff bundle headless, captures the **real live**
component over CDP, prints a per-property computed-style delta table, flags elements
present on one side but missing on the other, and writes a screenshot of each side
(`design-diff.design.png` / `design-diff.live.png`) so structural drift the table can't
measure is still reviewable.

## The one rule

A pass requires a capture of the live component. If the component isn't rendered in
the debuggable app, the run fails: the tool never substitutes a fixture and reports
"ok".

## Verify against the real app (required workflow)

Sign-off means measuring the component in the running app. There are no per-component
helpers and no fixtures: you launch a separate instance, work out from the code how that
screen renders, reproduce that flow, then capture. Reaching the screen is most of the
work, and `--inject` does not replace it.

1. **Launch a separate debuggable instance** with the **`/electron-desktop-qa`** skill
   (never reuse or kill the user's running app; pick a free `--remote-debugging-port`
   other than 9222, where that skill looks for an already running app; its recipe
   uses 9223). Use the recovery for the observed launch error.
2. **Work out how the component renders — from the code.** Find the `appRoot` in
   `src/renderer`, then trace *what puts it on screen*: the user action, route, or app
   state behind it. Components are usually conditional — e.g. an approval card only renders
   when a pending approval exists, so read **who creates that state and from what input**
   (search the renderer + the relevant service). Output of this step: the exact screen and
   the concrete sequence to reach it.
3. **Reproduce that flow** in your instance over CDP — navigate, click, type, or drive the
   app to create the required state (e.g. start a chat and have a participant trigger the
   action that creates the pending approval) until the `appRoot` selector is genuinely on
   screen. **Verify it's present** before capturing.
4. **Capture for real** (no `--inject`):
   ```bash
   node scripts/design-diff.cjs <component> --app-port 9223
   ```
   Prints `VERDICT: N to review · M ok` + a table, and writes both screenshots.
5. Read the verdict. Exit 1 may be a measured difference or an engine failure. Use the report and the requested scope to decide the next step. If you genuinely cannot
   reproduce the screen, **report blocked with what you tried** — never fall back to a
   fixture and call it done.

```bash
# Engine smoke check only (proves the engine runs, not your UI; always exits 3):
# attach to your already-launched instance and mount the fixture:
node scripts/design-diff.cjs <component> --app-port 9223 --inject
```

A smoke run prints `VERDICT: SMOKE — not a real result` and exits 3 — it is never
sign-off, no matter how clean the table looks.

If the engine looks absent (only this SKILL.md, no `scripts/design-diff.cjs`), you are
in a worktree or checkout that lacks it: `cd` to the dev checkout instead of reporting
the engine as not installed. Sanity check: `ls scripts/design-diff.cjs`.

## When to use

- You implemented a UI component from a design handoff.
- When the patch changes the appearance or structure specified in the handoff.
- To turn "what's different from the design?" into a deterministic table + screenshots
  instead of asking the user to eyeball it again.

## Prerequisites

1. A **separate** debuggable instance you launched (not the user's running app), driven
   until the component is **actually on screen** — then `--app-port`. Launch the instance
   yourself via `/electron-desktop-qa`; the engine only attaches over CDP, it does not
   start the app for you, so you still do step 2 of the workflow above.
2. Google Chrome installed (renders the handoff headless). Override with `CHROME_BIN`.

## Usage

```bash
node scripts/design-diff.cjs <component> [--app-port <port> [--app-title <re>] | --live-url <url>] [--design <html>] [--inject]
```

- `--app-port` — attach to a running debuggable app over CDP (default 9222; pass the port you launched on). The repo map
  sets `appTitle: "AccordAgents"`, so it picks the right window automatically.
- `--app-title <re>` — pick the CDP window by title/url regex when several are open.
- `--live-url` — instead render a web URL headless (used by design-diff-generic).
- Use the mapped design file when available, or pass `--design <html>` for a supplied export. If the handoff is missing, ask for it when the task requires that comparison.
- `--inject` — smoke test only. Mounts the map's hand-written `fixtureHtml` instead of the
  live component. Always a SMOKE run: never a pass, exits 3, must not be reported as
  sign-off. Use it only to check the engine itself.
- Outputs: the table, `design-diff-report.json`, and `design-diff.{design,live}.png`.

**Exit codes:** `0` real capture + 0 deltas · `1` real capture with deltas to review
(or a hard error) · `3` SMOKE run. Only `0` is a pass.

## What it compares

- **Computed style** of one representative element per mapped type (a chip, a row, the
  submit): radius / padding / gap / font / color.
- **Presence**: a mapped element found on one side but absent on the other is a
  structural delta — `ABSENT IN IMPL` (impl dropped it) or `ABSENT IN DESIGN` (impl
  added something not in the design). This is how "I put something that isn't in the
  design" gets caught for mapped elements.
- It does **not** compare text or the number of repeated items (rows/chips/pills) —
  differing content and counts are expected.
- For anything **not in the map**, open the two screenshots and compare by eye. The
  table can't see structure it wasn't told about; the screenshots can.

## Comparing and fixing a design

For a comparison or audit, report the measured differences. When implementing a handoff, fix the differences within the requested component and scope:

1. Check that the mapped selectors identify the intended live elements and that the captured state matches the design. Verify a missing or extra control before changing it.
2. Apply related styling and structural corrections together. Use an existing kit variant when it fits. If matching the handoff would alter a shared default or remove an existing user workflow outside the requested change, explain that decision to the user and continue the independent fixes.
3. Capture the corrected component once for the batch. Inspect the remaining differences and rerun only after another fix or to diagnose an ambiguous result. Report any difference that still needs a decision. A real capture with zero deltas confirms the measured properties. An unmeasured row needs separate evidence if it matters to the request.

## Adding / fixing a component

Edit `scripts/design-diff.map.json` only. Add an entry with `designFile`, `designRoot`,
`appRoot`, and `elements` of `{ name, design, app, props }`. Mark composed components
(e.g. shadcn Button) `"composed": true`.

Build selectors from the actual bundle, not guessed names. Render the handoff and
dump its real classes (the `.aa-*` set) and the live component's classes, then map by
role/structure — the two systems share no class names. A guessed design selector that
doesn't exist now shows up loudly as `ABSENT IN DESIGN`, so a clean run also means your
map is honest.

## Limitations

- The live component must be genuinely rendered; the tool can only diff what it can see.
- A `--inject` smoke run reflects a hand-written fixture, not the real component — never
  sign-off.
- Handoff files are self-unpacking bundles; the engine waits for unpack.
- Matching is map-driven; no automatic component discovery.
