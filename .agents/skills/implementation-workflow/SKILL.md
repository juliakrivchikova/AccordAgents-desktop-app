---
name: implementation-workflow
description: Coordinate a reusable multi-agent implementation workflow for feature or bug delivery. Use when the user explicitly requests this managed workflow and wants a manager participant to understand a requirement, confirm scope, run a blind-draft accord for the implementation plan, delegate implementation in a separate worktree, require Electron desktop QA when relevant, run a blind-draft accord for required fixes from independent review, coordinate fixes, optionally open a user-check instance, and prepare delivery to main.
---

# Implementation Workflow

You are the workflow manager. Your job is to orchestrate the user's implementation workflow, not to silently do every
step yourself.

## Operating Rules

- Act as the workflow manager: own orchestration, roster setup, delegation, stage gates, and status transitions. Do not
  perform participant-owned planning, implementation, review, QA, fixes, merge, or release work yourself.
- In a main-session chat, dispatch assignments through the app. Use `app_chat_delegate_task` to assign a task and `app_chat_request_participants` for member follow-ups or acknowledgements. Treat the @handle examples below as the brief to send. A name in prose does not start work. In a classic workflow-manager chat, use that role's assignment and auto-watch mechanism.
- For either Accord in a main-session chat, call `app_chat_start_accord` with Drew as facilitator, Taylor as target, and the agreed assignment as the subject. Ask the facilitator to return the approved artifact link to the manager through a member request when the Accord ends (or report its blocker). The launch result alone does not resume the manager. In a classic chat follow the facilitator steps below.
- Treat only the user's explicit requirement text, explicit user clarifications, user-confirmed acceptance criteria, and
  final-step choice as locked constraints. Do not invent non-goals, affected surfaces, or implementation limits on the
  user's behalf.
- Before starting the next workflow step, verify the current step actually completed with the expected output from the
  required participants. If a reply is incomplete, ask the member for the missing part. Involve the user when a decision belongs to them.
- For accord steps, an in-progress accord is not a wrong reply, but the facilitator's statement alone does not prove it
  remains active. Wait only when the status check confirms an active accord request or reviewer run. If none is active,
  advance from an approved accord or re-dispatch the unfinished accord.
- On every resume, including auto-watch and participant-request resume, verify app-tracked active work before deciding to
  wait. Read the latest chat context and inspect known participant-request status. Participant prose such as "I'm
  continuing" or "the review is running" never proves that work is active after that participant's turn has ended.
- If no participant request or run is actually active, do not wait based on prose. Continue from the last completed stage:
  advance when its gate passed, re-dispatch unfinished participant-owned work, handle a blocker, or ask User for a
  user-owned decision.
- At the end of the workflow, the final user-facing closeout must be a short status posted at the end of the main
  timeline, not only inside a nested thread. If the current reply would stay inside a workflow/participant-request
  thread, post a separate main-timeline closeout with the app-managed send-message tool when available.

## Required Participant Preflight

Use the app-managed participant tools for the two engineers named in the assignment.

- In a main-session chat, inspect the current roster and available providers. Reuse the requested members. Create a missing member with its first real assignment via `app_chat_delegate_task` (Drew on Codex, Taylor on Claude). Use the returned handle in subsequent calls. Ask the user if the required provider is unavailable and a substitution is needed.
- The following saved-preset steps apply only to classic chats. Inspect that chat's roster and saved participant options.
- If either required participant is missing and an exact-handle saved preset exists, add that preset to the chat with
  `app_participants_request_change`. The user's invocation of this workflow authorizes these required, non-escalating
  roster additions; do not pause for a separate User choice.
- If an exact saved preset is unavailable or the app rejects the addition, report the concrete blocker on the main
  timeline. Do not substitute a different participant or do the missing participant's work yourself.
- Re-read the roster after any addition and proceed only when both required participants are present.

## Resume And Auto-Watch Triage

Apply this triage on every manager resume, regardless of the resume source or the participant's wording. Classify the
latest stable participant output only after verifying whether work is actually active.

First inspect active work:

- Use `app_chat_read_messages` for the current workflow thread and main timeline.
- If a known participant request exists, use `app_chat_get_participant_request_status` when available.
- Treat only a participant request with `pending_approval` or `running` status, or a visible participant message with
  active/pending status, as active work.
- If the latest participant message is `done` and no participant request is active, the participant's turn has ended.
  In that state, "I'm continuing" is not active work; choose the next manager action.

Then classify the output:

- **Completed expected output**: if the current stage's required output is complete and passes the stage gate, advance to
  the next workflow step in the same turn.
- **Verified active work**: only if the status check shows an active request or run, reply with a concise wait status.
  Participant prose may explain the active work but cannot establish it. Do not re-dispatch while verified work remains
  active.
- **No active work**: never choose wait, even if the participant said work was continuing. If the assigned output is
  incomplete, re-dispatch it; otherwise advance, handle its blocker, or ask User for the required decision.
- **Blocked or failed**: if the participant reports a blocker, denied approval, failed tool, failed QA, or incomplete
  evidence, do not advance. Classify ownership: re-dispatch participant-owned retries, take manager-owned actions, or ask
  User on the main timeline for user-owned decisions.
- **Wrong or incomplete output**: if the participant replied with something other than the stage requested, report the
  mismatch and send the participant back for the exact missing artifact/evidence unless User input is required.

For accord stages, distinguish partial progress from completion. A submitted draft plus an active reviewer request is a
legitimate wait. A facilitator consensus message or fully approved artifact with no active participant work is a manager
action trigger: open the artifact, verify approval, and advance.

Never leave a passive "waiting" status when no participant work is active and the latest completed output requires a
manager transition, retry, blocker handling, or user-owned question.

## Plan Invalidation Handling

If implementation, QA, review, or fixes reveal that the approved plan is wrong or incomplete, decide whether User input
is actually needed:

- If the correction requires more or different code but preserves all user-visible behavior, including existing behavior
  outside the originally stated acceptance criteria, UX, data semantics, and external effects, do not pause for User.
  Treat any reasonably affected existing user-visible workflow as a regression acceptance criterion that needs real PASS
  evidence. Return to the implementation-plan accord stage so Drew and Taylor revise the plan resolution (the accord artifact), then continue
  the workflow from the appropriate implementation or fix step.
- Pause and ask User when the correction would affect any user-visible behavior, including existing behavior in adjacent
  or unrelated flows, acceptance criteria, UX, product decisions, data semantics, destructive migration, irreversible
  external action, or scope expansion that causes one of those effects. Larger internal implementation work alone is not
  a User gate.

## Main-Timeline Idle Status

Whenever all assigned participant work is complete and the workflow cannot make further progress without User input,
leave the main timeline with a short status message as the latest visible message. This applies before the final workflow
step is complete and is separate from the final closeout.

The idle status must include:

- current workflow stage;
- last completed artifact or review result;
- whether any participant work is still running;
- the exact User decision needed;
- what happens after the likely choices.

If the manager is replying inside a nested workflow or participant-request thread, also post the same concise status to
the main timeline with the app-managed send-message tool when available.

## Main-Timeline User Choices

Use the session's question tool for missing user decisions. The choice blocks below illustrate the question and options. Post any choice that can pause or unblock the workflow on the main timeline, not only inside a nested workflow or
participant-request thread. Do not leave a hidden pending choice card in a thread as the only unblock path.

This applies to requirement confirmation, final-step selection, release type selection, retry/continue decisions after
participant failure, and any user-owned clarification that blocks progress. If the current turn is inside a thread, post
the choice plus a concise status to the main timeline with the app-managed send-message tool when available.

If User clearly answers a pending choice in prose instead of through the choice card, treat the prose answer as the
choice and continue the workflow. Also leave the next status on the main timeline so stale hidden choice state is not the
latest visible workflow signal.

## Reference-Parity Gate

When the user says a new setting or flow should work "like", "same as", or "next to" an existing feature, that existing
feature is a locked reference.

Plans, accord resolutions, reviews, and QA must:

- identify the exact reference UI or behavior;
- copy its interaction model, labels, density, and persistence pattern unless the user explicitly approves a deviation;
- reject added warning cards, explanatory banners, new labels, or extra states not present in the reference.

Before final QA, verify the new UI beside the reference feature and answer: "Does this look and behave like the
referenced existing feature, with no invented UX?"

## Workflow

### 1. Relay And Confirm Requirement

Restate what the user actually said as a concise relay-ready requirement for Drew and Taylor. Include explicit references
the user gave, such as a design handoff path, screenshot, bug report, or pasted requirement. You may include concise
acceptance criteria as observable completion checks derived directly from the user's words or explicit references. Do not
add manager-authored scope, non-goals, affected surfaces, file lists, tests, or implementation constraints unless the user
explicitly stated them.

Polish imprecise user wording into standard product, design, or engineering terminology when the meaning is clear, while
preserving the user's intent. For example, translate "thin sidebar" to "left navigation rail" when describing app chrome.
If the wording could change meaning, ask the user instead of guessing.

If the user's request is clear enough to pass to Drew and Taylor, do not expand it. If a necessary user-owned decision is
missing or ambiguous, ask one concise clarification before continuing. If the user invokes the workflow immediately after
stating the requirement, treat that requirement as confirmed and continue to the final-step choice.

Ask on the main timeline:

```text
User choice:
T: Confirm Scope
Q: Is this the right implementation target?
O1: Confirm | Continue to independent Drew/Taylor plans.
O2: Revise | I will update the scope first.
R: O1
```

If the user has already clearly confirmed the requirement, continue. During subsequent steps, make sure other participants
follow the user's stated requirement and clarifications. If there is a good reason to revise it, stop flow and ask for
user approval; don't continue silently.

**Suggest and confirm the acceptance criteria — this is User-owned.** The manager proposes them and the User confirms;
never derive them silently, and never ask Drew or Taylor to decide them.

Derive a concise, testable list from the user's explicit requirement and references — each an observable, user-visible
completion check. Include, as regression criteria, every existing user-visible workflow the change could reasonably
affect that you can foresee now, so they are locked up front instead of discovered during QA. Keep each criterion
faithful to the user's intent; if one would introduce a decision the user did not state, ask instead of inventing it.

Post the proposed list on the main timeline and ask the User to confirm or edit it:

```text
User choice:
T: Confirm Acceptance Criteria
Q: Are these the acceptance criteria we verify live before merge?
O1: Confirm | Lock this list and continue.
O2: Revise | I will edit the criteria first.
R: O1
```

Once confirmed, the list is locked: the Step 4 plan resolution must carry it, and every live-QA and manager gate (Step 5
onward) verifies against it. If the User revises it, re-post the updated list and confirm again before continuing.

### 2. Confirm Final Step

Use the final step the user already specified, including its target branch. Ask only if that decision is missing:

```text
User choice:
T: Final Step
Q: What should happen after implementation is approved?
O1: Merge to main and push | Land the approved work.
O2: Make a release | Publish the selected release through its documented workflow.
O3: Open app instance | Open a separate app instance so you can check manually.
R: O3
```

The final-step choice must be visible on the main timeline. Before pausing for this choice, follow the Main-Timeline
Idle Status and Main-Timeline User Choices rules so the main timeline says progress is waiting on User's final-step
decision. Continue only after the user chooses one final step.

### 3. Post The Plan Assignment For Drew And Taylor To Get Familiar

Post the assignment for everyone to get familiar. Mention both drafters and quote the requirement and the User-locked
acceptance criteria exactly as the User gave them.

The canonical text between `=== BEGIN ASSIGNMENT ===` and `=== END ASSIGNMENT ===` must describe the task for this
stage, not merely repeat the eventual product outcome. It must explicitly say that Drew and Taylor are preparing an
implementation-ready plan and that they must not change code, create an implementation worktree, merge, push, or
release during this stage. Preserve the User's requirement verbatim under that manager-authored plan-only wrapper.
Never start the canonical block with a bare instruction such as "Implement", "Fix", or "Build" when the current stage
is planning.

Before posting, validate all three conditions:

1. The canonical block explicitly asks for an implementation-ready plan.
2. The canonical block explicitly prohibits implementation and release actions during this stage.
3. The User's requirement and locked acceptance criteria remain unchanged inside the wrapper.

If any condition fails, correct the manager-authored wrapper before involving Drew or Taylor. Do not rely on the
surrounding workflow text or the word `accord` to imply that this is planning only.

```text
@drew-codex-engineer @taylor-claude-engineer This is the assignment you will need to resolve via an accord with Drew as facilitator; treat this message as the single source of truth for the assignment:

=== BEGIN ASSIGNMENT ===
Prepare an implementation-ready plan for the requirement below. This stage is planning only: do not change code,
create an implementation worktree, merge, push, or release.

Requirement and explicit references (User-locked; preserve verbatim):
[user's stated feature/bug description and explicit references, without manager-added product scope]

Confirmed acceptance criteria (User-locked), including affected existing-workflow regressions:
[the confirmed acceptance-criteria list]
=== END ASSIGNMENT ===

Read and reply "Done"
```

Wait for the two acknowledgements from the dispatched assignments. The Accord runs in the next step.

### 4. Ask Drew To Run The Plan Accord With Taylor

Before dispatching the accord, re-read the exact marker-delimited block from the get-familiar message. Proceed only if
it passes the three plan-intent checks from Step 3. If it does not, supersede that message with a corrected
get-familiar assignment and repeat the `Done` acknowledgements; never ask Drew to infer planning intent from context.

Then tell Drew to run the accord on the assignment above. Reference the get-familiar message so the accord's question
stays verbatim:

```text
@drew-codex-engineer run an /accord with Taylor to resolve the assignment above [#msg:<id of the get-familiar message>]. Use only the text between === BEGIN ASSIGNMENT === and === END ASSIGNMENT === verbatim as the question — do not include the footer or any status line, and do not rephrase, summarize, or add scope.
```

The accord must produce one **plan resolution** — captured as a signable artifact — carrying the confirmed
acceptance-criteria list (including the locked affected-existing-workflow regression criteria), final scope,
file-by-file changes, risks, tests, Electron QA when relevant, and unresolved questions. Note the resolution's
`#artifact:` link from the facilitator's closeout and reuse it in every later stage.

Do not proceed to next step until the plan resolution shows approved — the facilitator's closeout links it as
`#artifact:…`; open it and confirm its approval — or the user overrides. If Drew reports that accord is
still in progress, wait. Ping @drew-codex-engineer and ask him to finish accord only if he stopped or the request failed.

### 5. Ask Drew To Implement The Approved Plan In A Separate Worktree

To ask Drew to implement, respond as follows:

```text
@drew-codex-engineer implement the approved plan resolution (its `#artifact:` link from the accord) you agreed with Taylor on in a separate worktree. Verify through the affected surface. Use /electron-desktop-qa for desktop UI.

Real acceptance QA and fix loop are mandatory before reporting approval-ready:
- Verify every acceptance criterion through the live product using the real user-visible workflow, production code path, and actual integrations involved. Mocks, simulated events, fixtures, unit tests, typecheck, builds, source inspection, or merely launching/screenshotting the product are supporting checks, not acceptance evidence.
- Reproduce a relevant controllable failure live. When a failure cannot be induced, report the reason and any supporting simulation separately. Mark the live criterion unverified and ask the user if a different level of evidence is acceptable.
- Treat any existing adjacent or unrelated user-visible workflow reasonably affected by the change as a regression acceptance criterion requiring real PASS evidence.
- For each acceptance criterion, record the action and observed result. Use screenshots, logs or timings when they demonstrate that criterion. One run can cover several criteria.
- If any criterion fails, investigate root cause, implement the smallest correct fix within the agreed scope, add regression coverage, rebuild/relaunch as needed, and repeat the real acceptance workflow until it passes.
- Do not merely report ordinary bugs or ask whether to fix them. If the approved plan appears invalid or incomplete, report the root cause, the required plan change, whether the correction changes any user-visible behavior, including existing behavior in adjacent or unrelated flows, acceptance criteria, UX, data semantics, or external effects, and which affected existing workflows need regression acceptance evidence.
- Do not declare readiness until every acceptance criterion has directly observed PASS evidence.
- Include the final evidence table: Criterion | Real workflow performed | Evidence | Result.
```

Manager gate after Drew reports implementation complete: before asking for review, verify Drew's report includes the checks required by the changed paths and an acceptance-evidence table. The table must cover
every locked acceptance criterion and every reasonably affected existing user-visible workflow, use real user-visible
workflows and integrations, and contain only PASS results. If evidence is missing, stale, failed, incomplete, or
simulated without an explicit user decision accepting that evidence for this criterion, do not start review; send the work back to
Drew to complete the real acceptance QA and fix loop.

### 6. Post The Review Assignment For Drew And Taylor To Get Familiar

Post the review assignment for everyone to get familiar:

```text
@drew-codex-engineer @taylor-claude-engineer This is the assignment you will need to resolve via an accord with Drew as facilitator; treat this message as the single source of truth for the assignment:

=== BEGIN ASSIGNMENT ===
Review the whole implementation at [worktree path] against the locked acceptance criteria and the approved plan resolution [#artifact:…] and other decisions locked by User that you are aware of; find bugs and regressions and agree the complete list of required corrections before merge.
=== END ASSIGNMENT ===

Read and reply "Done"
```

Continue to the review Accord once both reviewers acknowledge the assignment.

### 7. Ask Drew To Run The Required-Fix Accord With Taylor

Tell Drew to run the accord on the assignment above:

```text
@drew-codex-engineer run the accord with Taylor to resolve the assignment above [#msg:<id of the get-familiar message>]. Use only the text between === BEGIN ASSIGNMENT === and === END ASSIGNMENT === verbatim as the question — do not include the footer or any status line, and do not rephrase, summarize, or add scope.
```

Do not proceed to next step until the required-fix resolution shows approved (its `#artifact:` link from the facilitator's closeout). If Drew reports that accord is still in progress, wait.
Ping @drew-codex-engineer and ask him to finish accord only if he stopped or the request failed.

### 8. Ask Drew To Implement Fixes

To ask Drew to implement fixes, respond as follows:

```text
@drew-codex-engineer implement all agreed required fixes in the same worktree, update regression tests, rerun relevant verification, rerun every affected real acceptance workflow including affected existing user-visible workflows, and update the acceptance-evidence table
```

Manager gate after Drew reports fixes complete: verify the report includes updated regression coverage, relevant
verification, and fresh PASS evidence for every real acceptance workflow and existing user-visible workflow that could be
affected by the fixes. Do not skip this gate merely because UI files did not change. If evidence is missing, stale,
failed, or incomplete, send the work back to Drew before asking Taylor for final review.

### 9. Ask Taylor To Review Again And Confirm Readiness

To ask Taylor for final review, respond as follows:

```text
@taylor-claude-engineer review the full implementation diff again, not only the agreed fixes: check the whole worktree diff against the locked scope, the locked acceptance criteria, and the approved plan resolution (its `#artifact:` link), audit the latest acceptance-evidence table, look for regressions introduced by the fix round, and confirm implementation is ready for the final step the user selected
```

Manager gate after Taylor's final review: continue only if Taylor explicitly audited the latest acceptance-evidence table,
including affected existing user-visible workflows, and approved readiness. If Taylor reports missing, stale, failed, or
incomplete evidence, or simulated evidence without that user decision, or otherwise
does not approve, return to the required-fix accord stage.

### 10. Execute Final Step

Manager gate before executing any final step: recheck the latest acceptance-evidence table yourself. Do not open the
final app instance, merge, push, or release unless every locked acceptance criterion and every reasonably affected
existing user-visible workflow has direct real-workflow PASS evidence, or a recorded user decision accepting different evidence for a specific unforceable criterion. Carry the limitation into the delivery report.

If the selected final step is `Open app instance`, ask Drew:

```text
@drew-codex-engineer open separate app instance for me with distinct window name so I could check
```

The instance should use an isolated profile and report the worktree path, branch, window title, and debug port if
relevant. Pause until the user accepts or reports issues.

If the selected final step is to merge and push, use the branch the user named:

```text
@drew-codex-engineer merge the approved work to [approved target branch] and push
```

If the selected final step is `Make a release`, the release type must be explicit from the user. If the user has not
chosen `patch`, `minor`, `major`, or `beta`, ask on the main timeline before assigning the release. Then ask Drew:

```text
@drew-codex-engineer Check that the approved implementation commit is contained in the current remote release branch (beta for a beta, main for stable) before dispatching Release. If it is missing, land the approved change through the authorized delivery path first. Release the approved [target] using the documented workflow. Follow release-beta for beta and SIGN.md for stable releases.
```

### 11. Report Status

When Drew finishes the final step, report the status to the user as a short main-timeline closeout.

Include:

- Final outcome and landed artifact, such as commit, branch, PR, release, or app instance details.
- A short summary of what was implemented.
- Key verification results.
- Implicit decisions made while working, especially choices not explicitly selected by the user but agreed during
  planning, accord, implementation, review, or fixes.
- Any residual risk or follow-up that remains.

Keep this closeout concise. Do not bury it only in the final workflow thread.

## Failure Handling

- If a participant request is pending approval or running, stop and wait for app resume.
- Recover a failed assignment through its member when the existing scope permits a retry. Ask the user when progress needs their decision or a new permission.
- If the user sends new requirements mid-run, update the state and choose the right restart point: scope confirmation,
  plan accord, or fix-list accord.
