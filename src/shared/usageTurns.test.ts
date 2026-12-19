import assert from "node:assert/strict";
import test from "node:test";
import {
  USAGE_FAILURE_KINDS, isUsageDay, isUsageValueList, usageDaysSinceBucket, usageFailureKind, usageTurnDuration, usageTurnResult, usageUtcDay, usageValueList
} from "./usageTurns";

test("a failed turn's class comes from what its reply says, as the chat shows it", () => {
  // Codex's own texts (codex-rs protocol/src/error.rs) and Grok's (grok 1.0.112, its API errors wrapped in JSON-RPC's "Internal error: ") that fell to "other" or to the wrapper's kind.
  const providerTexts: Record<string, Record<string, string[]>> = {
    limit: { codex: ["You hit your spend cap set in your workspace.", "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.", "Selected model is at capacity. Please try a different model.", "Policy-restricted capacity is unavailable.", "We\u2019re currently experiencing high demand, which may cause temporary errors.", "budget reached"], grok: ["Internal error: API error (status 402 Payment Required): Grok Build usage balance exhausted", "requires SuperGrok: upgrade at https://grok.com/supergrok", "Tier: SuperGrok subscription required"] },
    network: { codex: ["Connection failed: error sending request for url (https://chatgpt.com/backend-api/codex/responses)", "Error while reading the server response: error decoding response body", "An existing connection was forcibly closed by the remote host. (os error 10054)", "Access blocked by Cloudflare. This usually happens when connecting from a restricted region (status 403 Forbidden)"] },
    sign_in: { codex: ["Missing environment variable: `OPENAI_API_KEY`."], grok: ["Internal error: API error (status 401 Unauthorized): token expired", "Internal error: API error (status 403 Forbidden): access denied", "Internal error: API error (status 400 Bad Request): invalid-argument: Incorrect API key provided."] },
    cli_exit: { codex: ["internal error; agent loop died unexpectedly", "turn aborted. Something went wrong? Hit `/feedback` to report the issue.", "no thread with id: 0199a1b2", "Fatal error: thread state lost", "codex app-server did not return a thread id"] },
    no_reason: { codex: ["turn/start failed", "codex app-server reported an error", "codex app-server turn failed"], grok: ["grok session/prompt failed", "grok session/new returned no session id", "Grok has no session to continue."] },
    bad_request: { grok: ["Internal error: API error (status 400 Bad Request): invalid-argument: bad tool schema", "Internal error: API error (status 404 Not Found): no such route", "Invalid params: unknown model id"] },
    server_error: { grok: ["Internal error: API error (status 503 Service Unavailable): try later", "Internal error: empty response from model (grok-4.6)", "Internal error: something unexpected", "Internal error"] },
    timeout: { grok: ["Internal error: The model did not answer within 300s, the headless retry deadline.", "Grok did not answer the message in 30000 ms."] }
  };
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
    ["@drew cannot start: members on an added provider (Z.ai GLM · Claude Code) run on this computer only. Choose this computer as its machine in the member settings.", "refused"],
    // Texts failed replies held on the User's own computer (2026-06 … 12).
    ["@gera failed before it returned a response.", "no_reason"],
    ["@main run failed before a response was produced.", "no_reason"],
    ["@main: Claude Code reported an error without saying what it was.", "no_reason"],
    ["@x failed. Raw diagnostic output hidden; see debug logs.", "no_reason"],
    ["@main: This participant session is owned by another running app instance.", "session_busy"],
    ["@agentplan: The provider process identity could not be recorded; no native input was sent.", "session_busy"],
    ["@main run failed before a response was produced: The machine runtime was installed but has not connected.", "machine"],
    ["@mia run failed before a response was produced: Start your AWS instance in Settings → Machines, then select Cloud run again.", "machine"],
    ["@claude failed before it returned a response.\n\n@claude failed on its machine.", "machine"],
    ["@x remote run failed to start: ssh exited with code 255", "machine"],
    ["@taylor requested remote execution, but Cloud Runs is disabled.", "machine"],
    ["@drew run failed before a response was produced: Chat run cancelled.", "cancelled"],
    ["@riley failed: codex app-server turn was cancelled", "cancelled"],
    ["@nikita was cancelled before it returned a response.", "cancelled"],
    ["@taylor stopped by user.", "cancelled"],
    ["@main run failed before a response was produced: CLI agent stopped before it returned a response: Claude Code was ended by SIGKILL.", "cli_exit"],
    ["@gera stopped before it returned a response: No conversation found with session ID: 212b79a7-18e9-4b24-bc49-25dad8f6bb5e", "cli_exit"],
    ["@gera: You've reached your Fable limit. Switch to another model, or manage usage credits at https://claude.ai/settings/usage, to continue.", "limit"],
    ["@assistant: You've hit your usage limit. Upgrade to Plus to continue using Codex, or try again at Nov 17th, 2026 2:55 PM.", "limit"],
    ["@claude: Failed to authenticate: OAuth session expired and could not be refreshed", "sign_in"],
    ["@x: status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses", "sign_in"],
    ["@gera: API Error: Unable to connect to API (ConnectionRefused)", "network"],
    ["@drew: Reconnecting... 2/5", "network"],
    ["@codex: stream disconnected before completion: error sending request", "network"],
    ["@main: API Error: 500 Internal server error. This is a server-side issue, usually temporary.", "server_error"],
    ["@main: API Error: 500 {\"type\":\"error\",\"error\":{\"type\":\"api_error\"}}", "server_error"],
    ["@iuliia: [UNAVAILABLE] The service is currently unavailable.", "server_error"],
    ["@main: 502 Bad Gateway", "server_error"],
    ["@main: API Error: 400 messages.3: thinking blocks cannot be modified", "bad_request"],
    ["@main: There's an issue with the selected model (claude-x). It may not exist or you may not have access to it.", "bad_request"],
    ["@codex: The model gpt-9 does not exist or you do not have access to it.", "bad_request"],
    ["@main: Prompt is too long", "context_full"],
    ["@codex: Your input exceeds the context window of this model.", "context_full"],
    ["@main: API Error: 400 input length and max_tokens exceed context limit", "context_full"],
    // The app's own MCP proxy for Antigravity is no network.
    ["@iuliia: MCP server accordagents (node geminiMcpProxy.js --accordagents-gemini-mcp-proxy) failed to start", "other"],
    ["@main: tunneling socket could not be established, cause=connect to proxy", "network"],
    // Review of 2026-12-11: what each rule must not take from another.
    ["@main: API Error: 429 Too many tokens, please wait before trying again.", "limit"],
    ["@main: Error: EINVAL: invalid argument, read", "cli_exit"],
    ["@mia remote run failed: HTTP 503 from your server", "machine"],
    ["@x: Claude Code exited with code 143 (request cancelled by SIGTERM)", "cli_exit"],
    ["@codex: Could not resolve proxy: corp-proxy.local", "network"],
    ["@x did not start on this request: codex exited with code 127", "cli_exit"],
    ...Object.entries(providerTexts).flatMap(([kind, byHandle]) => Object.entries(byHandle).flatMap(([handle, texts]) => texts.map((text): [string, string] => [`@${handle} run failed before a response was produced: ${text}`, kind]))),
    // What these rules must not take: an MCP server's 403 is still sign-in.
    ["@main: MCP server github: 403 Forbidden", "sign_in"],
    ["@g: 429 Too Many Requests: quota exceeded for project using GEMINI_API_KEY", "limit"],
    ["@codex: Fatal error: unexpected status 503 Service Unavailable", "server_error"],
    ["@x: region us-east-2: model claude-x not supported", "other"],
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
