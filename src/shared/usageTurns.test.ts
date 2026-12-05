import assert from "node:assert/strict";
import test from "node:test";
import {
  USAGE_FAILURE_KINDS, isUsageDay, isUsageValueList, usageDaysSinceBucket, usageFailureKind, usageTurnDuration, usageTurnResult, usageUtcDay, usageValueList
} from "./usageTurns";

test("a failed turn's class comes from what its reply says, as the chat shows it", () => {
  const cases: Array<[string, string]> = [
    // 1.11.16 on Windows: a Claude Code installed through npm runs through
    // cmd.exe, whose 8,191 characters the instructions did not fit.
    ["@main stopped before it returned a response: The command line is too long.", "cli_exit"],
    ["claude warm process exited with code 1: spawn ENAMETOOLONG", "cli_exit"],
    ["Claude Code ended the turn without a reply.", "cli_exit"],
    ["@main run was interrupted before a response was produced.", "cli_exit"],
    ["@main cannot start on this computer: Claude Code is not signed in. Fix it in Settings → Local CLI setup, or start the chat on another provider.", "not_ready"],
    ["claude was not found on PATH.", "not_ready"],
    ["@main could not start because the CLI executable is unavailable.", "not_ready"],
    ["@main stopped before it returned a response: Invalid API key · Please run /login", "sign_in"],
    ["@main could not finish because the Slack MCP server needs authorization.", "sign_in"],
    ["@main: OAuth token has expired. Please obtain a new token or refresh your existing token.", "sign_in"],
    ["@main: You've hit your usage limit · resets 5pm", "limit"],
    ["@main: API Error: 529 {\"type\":\"overloaded_error\"}", "limit"],
    ["@main: API Error: 429 rate_limit_error", "limit"],
    ["@main: Credit balance is too low", "limit"],
    ["@main: API Error: Connection error. (connect ECONNREFUSED 127.0.0.1:443)", "network"],
    ["@main: getaddrinfo ENOTFOUND api.anthropic.com", "network"],
    ["@main timed out after 24 hours.", "timeout"],
    ["Claude Code's auto mode is not available for @main (plan), so the message was not sent. Choose another mode for @main.", "refused"],
    ["@main failed before it returned a response.", "other"],
    ["", "other"]
  ];
  for (const [text, kind] of cases) {
    assert.equal(usageFailureKind(text), kind, text);
  }
  assert.equal(usageFailureKind(undefined), "other");
});

test("how a turn ended, from its reply", () => {
  const reply = { role: "participant" };
  assert.deepEqual(usageTurnResult({ ...reply, status: "done", content: "Here it is." }), { outcome: "replied" });
  assert.deepEqual(usageTurnResult({ ...reply, status: "done", hasContent: true }), { outcome: "replied" }, "the database says only whether it has text");
  assert.equal(usageTurnResult({ ...reply, status: "done", content: "  " }), undefined, "empty while its background work runs: not an end");
  assert.equal(usageTurnResult({ ...reply, status: "pending", content: "" }), undefined, "still running");
  assert.deepEqual(usageTurnResult({ ...reply, status: "error", content: "@main timed out after 24 hours." }), { outcome: "failed", failureKind: "timeout" });
  assert.deepEqual(usageTurnResult({ ...reply, status: "error", content: "@main stopped by user.", terminalReason: "user-stopped" }), { outcome: "stopped" });
  assert.deepEqual(usageTurnResult({ ...reply, status: "error", content: "Half an answer", terminalReason: "stop-unconfirmed" }), { outcome: "stopped" });
  // The quit ends a turn as a Stop does, saying it was interrupted.
  assert.deepEqual(usageTurnResult({ ...reply, status: "error", content: "Interrupted before completion.", terminalReason: "user-stopped" }), { outcome: "interrupted" });
  // The next start found it still running.
  assert.deepEqual(usageTurnResult({ ...reply, status: "error", content: "Half an answer", recovered: true }), { outcome: "interrupted" });
  assert.deepEqual(usageTurnResult({ ...reply, status: "error", content: "Interrupted before completion." }), { outcome: "interrupted" });
  // Not a turn's end.
  assert.equal(usageTurnResult({ role: "user", status: "done", content: "hi" }), undefined);
  assert.equal(usageTurnResult({ ...reply, status: "done", content: "@codex please look", request: true }), undefined, "a message with requests");
  assert.equal(usageTurnResult({ ...reply, status: "done", content: "Part one", turnContinues: true }), undefined, "it goes on in another reply");
  assert.equal(usageTurnResult({ ...reply, status: "done", content: "Machine note", hidden: true }), undefined, "hidden");
});

test("durations, days and lists come in fixed forms only", () => {
  assert.equal(usageTurnDuration(9_999), "<10s");
  assert.equal(usageTurnDuration(10_000), "10-60s");
  assert.equal(usageTurnDuration(60_000), "1-5m");
  assert.equal(usageTurnDuration(5 * 60_000), "5-30m");
  assert.equal(usageTurnDuration(30 * 60_000), "30m+");
  assert.equal(usageTurnDuration(Number.NaN), undefined);
  assert.equal(usageTurnDuration(-1), undefined);

  assert.equal(usageUtcDay(new Date("2026-12-05T23:59:59.999Z")), "2026-12-05");
  assert.equal(usageUtcDay(new Date("2026-12-06T00:00:00.000+05:30")), "2026-12-05", "the UTC day, not the local one");

  assert.equal(isUsageDay("2026-12-05"), true);
  assert.equal(isUsageDay("2026-02-30"), false, "a day the calendar has not");
  assert.equal(isUsageDay("2026-12-05T10:00"), false);
  assert.equal(usageDaysSinceBucket(undefined, "2026-12-05"), "0", "none before");
  assert.equal(usageDaysSinceBucket("2026-12-04", "2026-12-05"), "1");
  assert.equal(usageDaysSinceBucket("2026-12-03", "2026-12-05"), "2");
  assert.equal(usageDaysSinceBucket("2026-11-30", "2026-12-05"), "3-5");
  assert.equal(usageDaysSinceBucket("2026-11-25", "2026-12-05"), "6-10");
  assert.equal(usageDaysSinceBucket("2026-09-01", "2026-12-05"), "11+");
  assert.equal(usageDaysSinceBucket("garbage", "2026-12-05"), "0");

  assert.equal(usageValueList(USAGE_FAILURE_KINDS, ["timeout", "cli_exit", "timeout"]), "cli_exit,timeout");
  assert.equal(usageValueList(USAGE_FAILURE_KINDS, []), "none");
  assert.equal(isUsageValueList(USAGE_FAILURE_KINDS, "cli_exit,timeout"), true);
  assert.equal(isUsageValueList(USAGE_FAILURE_KINDS, "none"), true);
  assert.equal(isUsageValueList(USAGE_FAILURE_KINDS, "timeout,cli_exit"), false, "not sorted");
  assert.equal(isUsageValueList(USAGE_FAILURE_KINDS, "timeout,timeout"), false, "twice");
  assert.equal(isUsageValueList(USAGE_FAILURE_KINDS, "my secret"), false);
  assert.equal(isUsageValueList(USAGE_FAILURE_KINDS, ""), false);
});
