import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { defaultChatAgentPermissions } from "../../shared/agentPermissions";
import { prepareCodexApproval } from "./codexApprovals";
import { antigravityLaunchArgs, antigravityLaunchKey, antigravityRecordsSince, antigravitySession, antigravityToolCallFacts } from "./cliAgents/gemini/antigravityAcp";
import { buildAntigravityCompactPrompt } from "./cliAgents/gemini/antigravityCompaction";
import { withoutGoalMarker } from "./cliAgents/gemini/geminiRuns";
import { acpAutoAnswer } from "./cliAgents/acp/acpRights";
import { acpTextChunk } from "./cliAgents/acp/acpProtocol";
import type { CliAgentOutputCallback, CliAgentRunOptions, WarmAgentEntry } from "./cliAgents/types";
import { CliAgentRunner } from "./cliAgents";
import { afterStart, cliParts, startRow } from "./cliAgents/test/cliParts";
import { WarmAgentClose } from "./cliAgents/warm/warmAgentClose";
import { WarmAgents } from "./cliAgents/warm/warmAgents";
import { warmAgentScopeKey } from "./cliAgents/warm/warmKeys";
import type { ParticipantRunResult } from "./providers";
import { APP_TOOL, FAKE_AGY, LAZY_APP_TOOL, LAZY_OTHER_MCP, LS, WRITE, access, participant, run, withFakeAgy, withTempHome } from "./cliAgents/test/fakeAgy";

/** agy 1.5.21's `session/request_permission`, as it sends it. */
function agyAsk(toolCall: Record<string, unknown>): Record<string, unknown> {
  return {
    sessionId: "s",
    toolCall: { sessionUpdate: "tool_call", toolCallId: "call_1", status: "pending", ...toolCall },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }]
  };
}

test("agy runs in its own mode from the sessions view, in Default under the classic controls, never in --sandbox", () => {
  assert.equal(antigravitySession("chat", access("default")).mode, "default");
  assert.equal(antigravitySession("chat", access("accept-edits")).mode, "accept-edits");
  assert.equal(antigravitySession("chat", access("auto")).mode, "auto");
  assert.equal(antigravitySession("chat", access("plan")).mode, "plan");
  // The classic controls: agy's Default, the app's rights answering its prompts.
  const classic = { agentMode: "default" as const, permissions: { ...defaultChatAgentPermissions(), workspaceWrite: true } };
  assert.deepEqual([antigravitySession("chat", classic).mode, antigravitySession("chat", classic).policy.rightsAnswer], ["default", true]);
  assert.deepEqual(antigravityLaunchArgs("/repo", "chat", { ...classic, extraReadableDirs: ["/docs", "/repo"] }), ["acp", "--add-dir", "/repo", "--add-dir", "/docs"]);
  // ACP chunk joining after a tool call keeps a single blank line even when agy prefixes newlines.
  assert.deepEqual(acpTextChunk("Hello", "\n\n", true), { piece: "", breakBeforeText: true });
  assert.deepEqual(acpTextChunk("Hello", "\n\nDone.", true), { piece: "\n\nDone.", breakBeforeText: false });
  assert.deepEqual(acpTextChunk("Hello\r\n", "\r\nDone.", true), { piece: "\nDone.", breakBeforeText: false });
  assert.deepEqual(acpTextChunk("Hello", "\n\nDone.", false), { piece: "\n\nDone.", breakBeforeText: false });
  assert.deepEqual(acpTextChunk("Hello\n\n", "\n\nDone.", true), { piece: "Done.", breakBeforeText: false });
  // Classic Auto-review skips every confirmation, as print mode did.
  assert.deepEqual(antigravityLaunchArgs(undefined, "chat", { agentMode: "auto", permissions: defaultChatAgentPermissions() }), ["acp", "--dangerously-skip-permissions"]);
  for (const id of ["default", "accept-edits", "auto", "plan"]) {
    assert.equal(antigravityLaunchArgs("/repo", "chat", access(id)).includes("--sandbox"), false);
  }
});

test("agy's prompts become cards with its own choices: a command with its reason, an edit with its file, an app tool by name", () => {
  const command = prepareCodexApproval({ id: "1", method: "antigravity/session/request_permission", params: agyAsk(LS) }).request;
  assert.equal(command.action, "command");
  assert.equal(command.command, "ls -la");
  assert.equal(command.cwd, "/w");
  assert.equal(command.reason, "List directory contents");
  assert.deepEqual(command.options.map((option) => [option.label, option.outcome]), [["Allow", "approve"], ["Deny", "deny"]]);
  const edit = prepareCodexApproval({ id: "2", method: "antigravity/session/request_permission", params: agyAsk(WRITE) }).request;
  assert.equal(edit.action, "fileChange");
  assert.deepEqual(edit.fileChanges, [{ path: "/w/hello.txt", change: "add" }]);
  const tool = prepareCodexApproval({ id: "3", method: "antigravity/session/request_permission", params: agyAsk(APP_TOOL) }).request;
  assert.deepEqual([tool.action, tool.mcpServer, tool.mcpToolName], ["mcpToolCall", "accord_agents", "app_chat_get_context"]);
});

test("in its Default mode agy asks the User for a write on a card, and the turn goes on with her answer", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" }, { ...participant, model: "gemini-4-carbon-low\tGemini 4 Carbon (Low)" });
    const rows: string[] = [];
    const edited: string[] = [];
    let asked: string | undefined;
    const result = await entry.run("please WRITE", undefined, (event) => {
      if (event.fileEdit) edited.push(`${event.fileEdit.edit.kind}:${event.fileEdit.path}`);
      else if (event.kind === "tool") rows.push(`${event.activityRemove ? "removed" : event.activityStatus}:${event.text.trim()}`);
    }, undefined, undefined, undefined, async (request) => {
      asked = request.method;
      return { outcome: { outcome: "selected", optionId: "allow" } };
    }, undefined, undefined);
    assert.equal(asked, "antigravity/session/request_permission");
    assert.equal(result.ok, true);
    assert.equal(result.content, "Hello\n\nDone.");
    assert.equal(result.sessionId, "known-session");
    assert.deepEqual(rows, ["started:Starting Antigravity", "removed:Starting Antigravity", "started:Writing hello.txt", "completed:Writing hello.txt"]);
    // The write it asked about counts as the reply's change once it completed.
    assert.equal(edited.length, 1);
    assert.match(edited[0]!, /^create:.*hello\.txt$/);
    // The context agy counted, against its window.
    assert.deepEqual([result.contextUsage?.usedTokens, result.contextUsage?.contextWindowTokens, result.contextUsage?.source], [20702, 1048576, "gemini-cli"]);
    const sent = await log();
    // A resumed session is put back in the member's mode; the model is agy's id, effort included.
    assert.deepEqual(sent.find((message) => message.method === "session/set_mode")?.params, { sessionId: "known-session", modeId: "default" });
    assert.deepEqual(sent.find((message) => message.method === "session/set_model")?.params, { sessionId: "known-session", modelId: "gemini-4-carbon-low" });
    assert.deepEqual(sent.find((message) => message.id === "1")?.result, { outcome: { outcome: "selected", optionId: "allow" } });
  });
});

test("under the classic controls the rights answer agy: a read-only member's write and command are refused, an app tool runs", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({
      agentMode: "default",
      permissions: defaultChatAgentPermissions(),
      appMcp: { url: "http://127.0.0.1:9/mcp", token: "t", toolNames: ["app_chat_get_context"] }
    });
    let asked = 0;
    const onRequest = async () => { asked += 1; return { outcome: { outcome: "selected", optionId: "allow" } }; };
    const write = await run(entry, "WRITE", onRequest);
    assert.equal(write.content, "Hello\n\nIt was denied.");
    assert.match(write.warnings?.[0] ?? "", /Antigravity was not allowed to run File hello\.txt: this member may not edit files/);
    const shell = await run(entry, "SHELL", onRequest);
    assert.match(shell.warnings?.[0] ?? "", /not allowed to run ls -la: this member may not run shell commands/);
    const tool = await run(entry, "APPTOOL", onRequest);
    assert.equal(tool.content, "Hello\n\nDone.");
    assert.equal(asked, 0);
    assert.deepEqual((await log()).filter((message) => message.id === "1").map((message) => message.result.outcome.optionId), ["deny", "deny", "allow"]);
  });
});

test("agy that declares its session instructions takes the member's at session/new: the first message is the message alone; one that refuses them or declares none hears them with its first message", async () => {
  await withFakeAgy(async (start) => {
    const role = { name: "r", description: "d", instructions: "MEMBER INSTRUCTIONS", promptFallbackPrompt: "ROLE + hi" };
    const took = start({ ...access("default"), role }, participant, { FAKE_SYSTEM_PROMPT: "take" });
    const result = await run(took.entry, "hi");
    assert.equal(result.roleRuntime, undefined);
    const sent = await took.log();
    assert.deepEqual(sent.find((message) => message.method === "session/new")?.params._meta, { antigravity: { systemPrompt: { append: "MEMBER INSTRUCTIONS" } } });
    assert.equal(sent.find((message) => message.method === "session/prompt")?.params.prompt[0].text, "hi");
    // A resumed session has them: they are not given again.
    const resumed = start({ ...access("default"), role, sessionId: "known-session" }, participant, { FAKE_SYSTEM_PROMPT: "take" });
    await run(resumed.entry, "next");
    assert.equal(JSON.stringify((await resumed.log()).find((message) => message.method === "session/resume")?.params).includes("MEMBER INSTRUCTIONS"), false);

    // Refused as params: made again without them, and the first message carries them.
    const refused = start({ ...access("default"), role }, participant, { FAKE_SYSTEM_PROMPT: "refuse" });
    assert.equal((await run(refused.entry, "hi")).roleRuntime, "prompt-fallback");
    const refusedSent = await refused.log();
    assert.deepEqual(refusedSent.filter((message) => message.method === "session/new").map((message) => Boolean(message.params._meta)), [true, false]);
    assert.equal(refusedSent.find((message) => message.method === "session/prompt")?.params.prompt[0].text, "ROLE + hi");

    // Its first message taken with them, then the turn failed: reported with them as agy took it (saved then, for a restart
    // before the turn ends), before it is told taken (a compaction then is marked by it); the failure says it holds them.
    const reported: string[] = [];
    const failure = await start({ ...access("default"), role: { ...role, promptFallbackPrompt: "ROLE + TAKEN_FAIL" }, onPromptTaken: () => reported.push("taken") }, participant, { FAKE_SYSTEM_PROMPT: "refuse" }).entry
      .run("TAKEN_FAIL", undefined, undefined, (id, runtime) => reported.push(`${id} ${runtime}`), undefined, undefined, undefined, undefined, undefined).then(() => undefined, (error: unknown) => error as { roleRuntime?: string });
    assert.deepEqual([/model overloaded/.test(String(failure)), reported, failure?.roleRuntime], [true, ["new-session prompt-fallback", "taken"], "prompt-fallback"]);

    // A message sent now into that first turn: its reply says so too (a copy of the session saved after it keeps it).
    const steered = start({ ...access("default"), role: { ...role, promptFallbackPrompt: "ROLE + SLOW" } }, participant, { FAKE_SYSTEM_PROMPT: "refuse" });
    const firstTurn = (await working(steered.entry, "SLOW")).reply;
    const replies = await Promise.all([firstTurn, joinedReply(steer(steered.entry, "Take this now"))]);
    assert.deepEqual(replies.map((reply) => reply.roleRuntime), ["prompt-fallback", "prompt-fallback"]);
    // So does one sent now that failed, and a later turn that failed (CliRuns.failed keeps it on the result).
    const running = (await working(steered.entry, "SLOW")).reply;
    const failedSteer = await joinedReply(steer(steered.entry, "FAIL")).then(() => undefined, (error: unknown) => error as { roleRuntime?: string });
    await running;
    const failedLater = await run(steered.entry, "FAIL").then(() => undefined, (error: unknown) => error as { roleRuntime?: string });
    assert.deepEqual([failedSteer?.roleRuntime, failedLater?.roleRuntime], ["prompt-fallback", "prompt-fallback"]);

    const none = start({ ...access("default"), role });
    assert.equal((await run(none.entry, "hi")).roleRuntime, "prompt-fallback");
    const noneSent = await none.log();
    assert.equal(noneSent.find((message) => message.method === "session/new")?.params._meta, undefined);
    assert.equal(noneSent.find((message) => message.method === "session/prompt")?.params.prompt[0].text, "ROLE + hi");

    // A process launched for another purpose (a compaction's role has no prompt): the turn that runs in it brings its own instructions.
    const reused = start({ ...access("default"), role: { ...role, promptFallbackPrompt: "" } });
    reused.entry.setTurnOptions?.({ ...access("default"), role });
    await run(reused.entry, "hi");
    assert.equal((await reused.log()).find((message) => message.method === "session/prompt")?.params.prompt[0].text, "ROLE + hi");
  });
});

test("a session agy cannot find starts a new one, told as restarted; one it can load goes on; a must-resume one fails", async () => {
  await withFakeAgy(async (start) => {
    const gone = start({ ...access("default"), sessionId: "gone-session", resumeFallbackPrompt: "FALLBACK" });
    const restarted = await run(gone.entry, "hi");
    assert.deepEqual([restarted.ok, restarted.sessionId, restarted.sessionRestarted], [true, "new-session", true]);
    assert.equal((await gone.log()).find((message) => message.method === "session/prompt")?.params.prompt[0].text, "FALLBACK");
    const loaded = await run(start({ ...access("default"), sessionId: "unreadable-session" }).entry, "hi");
    assert.deepEqual([loaded.sessionId, loaded.sessionRestarted], ["unreadable-session", undefined]);
    await assert.rejects(run(start({ ...access("default"), sessionId: "gone-session", resumeOnly: true }).entry, "hi"), /Could not continue the Antigravity session/);
  });
});

test("Stop cancels the agy turn and the session goes on; /compact keeps the session and gives no stale figure", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const controller = new AbortController();
    const running = run(entry, "SLOW", undefined, undefined, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 200));
    controller.abort();
    await assert.rejects(running, /agy turn was cancelled/);
    assert.equal((await run(entry, "again")).content, "Hello");
    const compacted = await entry.compact!("keep the plan", undefined, undefined);
    assert.deepEqual([compacted.ok, compacted.sessionId, compacted.providerNative, compacted.contextUsage], [true, "known-session", true, undefined]);
    const sent = await log();
    assert.deepEqual(sent.find((message) => message.method === "session/cancel")?.params, { sessionId: "known-session" });
    assert.equal(
      sent.filter((message) => message.method === "session/prompt").at(-1)?.params.prompt[0].text,
      "/compact Summarize the conversation only. Do not call any tools, do not edit files, and do not start the next step; reply briefly once compacted.\n\nFocus to keep:\nkeep the plan"
    );
  });
});

test("a met goal's reply reads as in agy's terminal, without its completion marker", () => {
  // agy 1.5.21's real ending of a /goal reply.
  assert.equal(withoutGoalMarker("Created bye.txt and verified it.\n\n<!-- GOAL_COMPLETE -->\nDONE"), "Created bye.txt and verified it.\n\nDONE");
  assert.equal(withoutGoalMarker("Verified.\n\n<!-- GOAL_COMPLETE -->"), "Verified.");
});

test("a command agy asks about without a command line no allow rule can let through; a refusal names it by its title", () => {
  // agy 1.5.21 asked about an `execute` call with no CommandLine (seen live, 2026-12-01).
  const call = { kind: "execute", title: "Inspect tool schema" };
  const shell = { ...defaultChatAgentPermissions(), shell: { enabled: true, rules: [{ action: "allow" as const, match: "prefix" as const, pattern: "npm" }] } };
  assert.equal(acpAutoAnswer(call, { ownMode: false, rightsAnswer: true, permissions: shell, appTools: new Set() }), undefined);
  assert.deepEqual(acpAutoAnswer(call, { ownMode: false, rightsAnswer: true, permissions: defaultChatAgentPermissions(), appTools: new Set() }),
    { decision: "refuse", what: "Inspect tool schema", reason: "this member may not run shell commands" });
});

test("a compaction never replaces a session agy lost with an empty one", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "gone-session" });
    const reported: string[] = [];
    await assert.rejects(entry.compact!(undefined, undefined, (id) => reported.push(id)), /Could not continue the Antigravity session/);
    assert.deepEqual(reported, []);
    assert.equal((await log()).some((message) => message.method === "session/new" || message.method === "session/prompt"), false);
  });
});

test("a new session agy will not set up is never reported as the member's", async () => {
  await withFakeAgy(async (start) => {
    // agy refuses Auto on an account without it: the turn fails, and no empty session is kept.
    const { entry } = start(access("auto"));
    const reported: string[] = [];
    await assert.rejects(run(entry, "hi", undefined, (id) => reported.push(id)), /Auto mode is not available/);
    assert.deepEqual(reported, []);
  });
});

test("the message that starts over a lost session is sent once: a Stop of it does not send it again for the next message", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "gone-session", resumeFallbackPrompt: "FALLBACK SLOW" });
    const controller = new AbortController();
    const recovering = run(entry, "first", undefined, undefined, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 300));
    controller.abort();
    await assert.rejects(recovering, /cancelled/);
    assert.equal((await run(entry, "second")).ok, true);
    assert.deepEqual((await log()).filter((message) => message.method === "session/prompt").map((message) => message.params.prompt[0].text), ["FALLBACK SLOW", "second"]);
  });
});

test("Stop while agy is still starting sends nothing", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" }, participant, { FAKE_SLOW_START: "1" });
    const controller = new AbortController();
    const starting = run(entry, "hi", undefined, undefined, controller.signal);
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(starting, /cancelled/);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await log()).some((message) => message.method === "session/prompt"), false);
  });
});

test("a new session whose first message agy never took is not the member's: not reported, and its process is given up", async () => {
  await withFakeAgy(async (start) => {
    // A chat turn: the member's instructions are in the message itself (no options.role).
    const { entry } = start(access("default"));
    const reported: string[] = [];
    await assert.rejects(run(entry, "INSTRUCTIONS + FAIL", undefined, (id) => reported.push(id)), /quota exhausted/);
    assert.equal(reported.length, 0);
    assert.equal(entry.unusable, true);
    // One agy took: reported once, and the process goes on.
    const next = start(access("default")).entry;
    assert.equal((await run(next, "hi", undefined, (id) => reported.push(id))).ok, true);
    assert.deepEqual(reported, ["new-session"]);
    assert.equal(next.unusable, undefined);
  });
});

test("a call agy reports failed keeps agy's reason on its row", async () => {
  await withFakeAgy(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    const rows: Array<[string | undefined, string | undefined]> = [];
    await entry.run("read MISSING", undefined, (event) => {
      if (event.kind === "tool") rows.push([event.activityStatus, event.activityDetail]);
    }, undefined, undefined, undefined, undefined, undefined, undefined);
    assert.equal(rows.at(-1)?.[0], "failed");
    assert.match(rows.at(-1)?.[1] ?? "", /file does not exist/);
  });
});

test("agy's own step list (update_steps) is the member's plan once its call completed, never a tool row; its other calls keep their rows", async () => {
  await withFakeAgy(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    const plans: unknown[] = [];
    const rows: string[] = [];
    const result = await entry.run("do STEPS", undefined, (event) => {
      if (event.planOp) plans.push(event.planOp);
      else if (event.kind === "tool") rows.push(event.text.trim());
    }, undefined, undefined, undefined, undefined, undefined, undefined);
    assert.equal(result.content.trim(), "Done.");
    // Each list once its call completed (the update may carry only the id); a call that failed changes nothing.
    assert.deepEqual(plans, [
      { replace: [{ text: "Read a.txt", status: "in_progress" }, { text: "Say done", status: "pending" }] },
      { replace: [{ text: "Read a.txt", status: "completed" }, { text: "Say done", status: "completed" }, { text: "Extra", status: "pending" }] }
    ]);
    assert.ok(rows.some((row) => row.includes("a.txt")), `the read keeps its row: ${JSON.stringify(rows)}`);
    assert.ok(!rows.some((row) => /update_steps|Run update/i.test(row)), `no row for the step list: ${JSON.stringify(rows)}`);
  });
});

test("the member's rights allow one call, never a standing grant: a prompt offering only 'always' goes to the User", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({
      agentMode: "default",
      permissions: defaultChatAgentPermissions(),
      appMcp: { url: "http://127.0.0.1:9/mcp", token: "t", toolNames: ["app_chat_get_context"] }
    });
    let asked = 0;
    await run(entry, "ONLYALWAYS", async () => { asked += 1; return { outcome: { outcome: "selected", optionId: "deny" } }; });
    assert.equal(asked, 1);
    assert.deepEqual((await log()).filter((message) => message.id === "1").map((message) => message.result.outcome.optionId), ["deny"]);
  });
});

test("lazy call_mcp_tool for preauthorized accord_agents tools auto-approves, while foreign servers still ask the User", async () => {
  assert.deepEqual(antigravityToolCallFacts(agyAsk(LAZY_APP_TOOL)), {
    kind: "other",
    mcpName: "mcp_accord_agents_app_chat_set_title",
    appTool: "app_chat_set_title",
    title: "MCP Tool app_chat_set_title"
  });
  const card = prepareCodexApproval({ id: "4", method: "antigravity/session/request_permission", params: agyAsk(LAZY_APP_TOOL) }).request;
  assert.deepEqual([card.action, card.mcpServer, card.mcpToolName], ["mcpToolCall", "accord_agents", "app_chat_set_title"]);
  assert.equal(antigravityToolCallFacts(agyAsk(LAZY_OTHER_MCP)).appTool, undefined);

  await withFakeAgy(async (start) => {
    const { entry, log } = start({
      ...access("default"),
      appMcp: {
        url: "http://127.0.0.1:9/mcp",
        token: "t",
        toolNames: ["app_chat_set_title"],
        autoPreauthorizedToolNames: ["app_chat_set_title"]
      }
    });
    let asked = 0;
    const onRequest = async () => { asked += 1; return { outcome: { outcome: "selected", optionId: "deny" } }; };
    const own = await run(entry, "LAZYAPP", onRequest);
    assert.equal(own.content, "Hello\n\nDone.");
    assert.equal(asked, 0, "preauthorized accord_agents call_mcp_tool never prompts the User");
    const foreign = await run(entry, "LAZYOTHER", onRequest);
    assert.equal(foreign.content, "Hello\n\nIt was denied.");
    assert.equal(asked, 1, "same ToolName on another MCP server must still prompt the User");
    assert.deepEqual((await log()).filter((message) => message.id === "1").map((message) => message.result.outcome.optionId), ["allow", "deny"]);
  });
});

test("Skip permissions starts agy anew with --dangerously-skip-permissions, in its Default mode, and the app answers nothing", () => {
  const skip = access("skip-permissions");
  assert.deepEqual(antigravityLaunchArgs("/repo", "chat", skip), ["acp", "--dangerously-skip-permissions", "--add-dir", "/repo"]);
  const session = antigravitySession("chat", skip);
  assert.deepEqual([session.mode, session.skipsConfirmations, session.policy.ownMode, session.policy.rightsAnswer], ["default", true, true, false]);
  assert.notEqual(antigravityLaunchKey("chat", skip), antigravityLaunchKey("chat", access("auto")), "the flag is read only at launch: a new process");
});

test("switching Antigravity own modes keeps one warm process and updates live via session/set_mode", async () => {
  const keys = [
    ...["default", "accept-edits", "auto", "plan"].map((id) => antigravityLaunchKey("chat", access(id))),
    antigravityLaunchKey("chat", access("auto", { scheduleWithoutAsking: true }))
  ];
  assert.equal(new Set(keys).size, 1, "all own modes (with or without scheduleWithoutAsking) share one warm launch key");
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    assert.equal((await run(entry, "turn 1")).ok, true);
    entry.setTurnOptions!({ ...access("accept-edits"), sessionId: "known-session" });
    assert.equal((await run(entry, "turn 2")).ok, true);
    entry.setTurnOptions!({ ...access("plan"), sessionId: "known-session" });
    assert.equal((await run(entry, "turn 3")).ok, true);
    // Unchanged mode sends no extra session/set_mode.
    assert.equal((await run(entry, "turn 4")).ok, true);
    const modes = (await log()).filter((message) => message.method === "session/set_mode").map((message) => message.params.modeId);
    assert.deepEqual(modes, ["default", "accept-edits", "plan"]);
  });
});

test("agy's own ask_question: its turn ends on the pending call, and the run says what it asked; the next prompt answers it", async () => {
  await withFakeAgy(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    const asked = await run(entry, "please ASKQ");
    assert.equal(asked.ok, true);
    assert.deepEqual(asked.askedUserQuestion, {
      toolCallId: "call_q",
      userQuestion: { questions: [{ id: "q1", question: "Which color do you prefer?", options: [{ label: "Red" }, { label: "Blue" }], multiSelect: false, allowsOther: true }] }
    });
    const answered = await run(entry, "Blue");
    assert.equal(answered.content, "You chose Blue");
    assert.equal(answered.askedUserQuestion, undefined, "answered: nothing left to ask");
  });
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const steer = (entry: WarmAgentEntry, prompt: string, signal?: AbortSignal, onTaken?: () => void, onOutput?: CliAgentOutputCallback) =>
  entry.steer!(prompt, signal, onOutput, undefined, undefined, undefined, undefined, onTaken);
/** A turn that has begun in agy (its first output came): a message sent now
 *  meets it running. */
async function working(entry: WarmAgentEntry, prompt: string, signal?: AbortSignal, onRequest?: Parameters<WarmAgentEntry["run"]>[6], onOutput?: Parameters<WarmAgentEntry["run"]>[2]): Promise<{ reply: Promise<ParticipantRunResult> }> {
  let began!: () => void;
  const begun = new Promise<void>((resolve) => { began = resolve; });
  const reply = entry.run(prompt, signal, (...event) => { onOutput?.(...event); afterStart(began)(event[0]); }, undefined, undefined, undefined, onRequest, undefined, undefined);
  reply.catch(() => undefined);
  await Promise.race([begun, reply.then(() => undefined, () => undefined)]);
  return { reply };
}
/** The reply of a message the CLI took into its turn. */
const joinedReply = async (taken: ReturnType<typeof steer>): Promise<ParticipantRunResult> => {
  const outcome = await taken;
  assert.equal(typeof outcome, "object", "taken into the running turn");
  return (outcome as { reply: Promise<ParticipantRunResult> }).reply;
};

test("a message sent while agy works joins its running turn, as agy's own send-now: the reply so far goes on, the rest is the message's, nothing is cancelled", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const first = (await working(entry, "SLOW")).reply;
    let taken = 0;
    const [before, after] = await Promise.all([first, joinedReply(steer(entry, "Take this now", undefined, () => { taken += 1; }))]);
    assert.deepEqual([before.ok, before.content, before.turnContinues], [true, "working", true]);
    assert.deepEqual([after.ok, after.content, after.sessionId, after.turnContinues], [true, "Hello", "known-session", undefined]);
    assert.equal(taken, 1, "told as soon as agy took it");
    const sent = await log();
    assert.deepEqual(sent.filter((message) => message.method === "session/prompt").map((message) => message.params.prompt[0].text), ["SLOW", "Take this now"]);
    assert.equal(sent.some((message) => message.method === "session/cancel"), false);
    // The session goes on as usual afterwards.
    assert.equal((await run(entry, "again")).content, "Hello");
    // One sent before agy showed anything of the message it works on is taken after that message.
    const order: string[] = []; let wrote!: () => void; const written = new Promise<void>((resolve) => { wrote = resolve; });
    const quiet = start({ ...access("default"), sessionId: "known-session", onPromptSent: () => wrote(), onPromptTaken: () => order.push("running") }).entry;
    await Promise.all([(async () => { await written; await joinedReply(steer(quiet, "Take this now", undefined, () => order.push("sent now"))); })(), run(quiet, "QUIET")]);
    assert.deepEqual(order, ["running", "sent now"]);
  });
});

test("a page that was opening as a message joined the turn is a site of that message's reply", async () => {
  await withFakeAgy(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    const first = (await working(entry, "BROWSE SLOW")).reply;
    const sites: string[] = [];
    await Promise.all([first, joinedReply(steer(entry, "LOADED", undefined, undefined, (event) => { if (event.openedSite) sites.push(event.openedSite.url); }))]);
    assert.deepEqual(sites, ["https://a.dev/"]);
  });
});

test("agy does not take a message while its turn waits on a card or a question: the card goes first and the message after that turn, or the caller runs it itself", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    // A card the app shows: not sent at all.
    let answer!: (value: unknown) => void;
    const card = new Promise((resolve) => { answer = resolve; });
    let shown!: () => void;
    const cardShown = new Promise<void>((resolve) => { shown = resolve; });
    const writing = run(entry, "WRITE", () => { shown(); return card as never; });
    await cardShown;
    assert.equal(await steer(entry, "Take this now"), "after-turn");
    answer({ outcome: { outcome: "selected", optionId: "deny" } });
    assert.equal((await writing).content, "Hello\n\nIt was denied.");
    // A question agy holds that the app does not know of: agy refuses it.
    const asking = (await working(entry, "HELD")).reply;
    assert.equal(await steer(entry, "Take this now"), "after-turn");
    const prompts = (await log()).filter((message) => message.method === "session/prompt").map((message) => message.params.prompt[0].text);
    assert.deepEqual(prompts, ["WRITE", "HELD", "Take this now"]);
    // With no turn running there is nothing to join.
    const controller = new AbortController();
    controller.abort();
    assert.equal(await steer(entry, "late", controller.signal), undefined);
    void asking.catch(() => undefined);
  });
});

test("Stop of a message that joined agy's turn stops the work it took over", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const first = (await working(entry, "SLOW")).reply;
    const controller = new AbortController();
    const joined = joinedReply(steer(entry, "SLOW too", controller.signal));
    assert.equal((await first).turnContinues, true);
    await pause(100);
    controller.abort();
    await assert.rejects(joined, /agy turn was cancelled/);
    assert.equal((await log()).filter((message) => message.method === "session/cancel").length, 1);
    assert.equal((await run(entry, "again")).content, "Hello");
  });
});

/** The runner's own path for a request delivered now to an agy member:
 *  `steerIntoRunningTurn` is told how it went, as for Codex. */
async function withAgyRunner<T>(
  work: (
    run: (prompt: string, extra?: CliAgentRunOptions) => Promise<ParticipantRunResult>,
    log: () => Promise<Array<Record<string, any>>>,
    runner: CliAgentRunner,
    /** The member's ACP runs themselves (no MCP config written). */
    runAcp: (prompt: string, extra?: CliAgentRunOptions, signal?: AbortSignal) => Promise<ParticipantRunResult>
  ) => Promise<T>,
  idleTimeoutMs = 60_000
): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "agy-acp-runner-"));
  const script = path.join(dir, "agy.js");
  const logFile = path.join(dir, "log.jsonl");
  await writeFile(script, FAKE_AGY, "utf8");
  await writeFile(path.join(dir, "agy"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "${logFile}"\n`, { mode: 0o755 });
  const runner = new CliAgentRunner();
  // Only this fake: never an agy found on the machine.
  cliParts(runner).cliRuns.providerExecutableForRun = async () => path.join(dir, "agy");
  const warm = { conversationId: "chat-agy", participantId: participant.id, contextKey: "context-agy", idleTimeoutMs };
  const run = (prompt: string, extra: CliAgentRunOptions = {}) => runner.run(participant, prompt, dir, undefined, "chat", undefined, {
    ...access("default"), sessionId: "known-session", warm, ...extra
  });
  const log = async () => (await readFile(logFile, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
  try {
    const runAcp = (prompt: string, extra: CliAgentRunOptions = {}, signal?: AbortSignal) => (cliParts(runner).geminiRuns as any).acp.run({ participant, prompt, repoPath: dir, kind: "chat", signal, options: {
      ...access("default"), sessionId: "known-session", warm, ...extra
    } }) as Promise<ParticipantRunResult>;
    const result = await work(run, log, runner, runAcp);
    assert.equal((await log()).some((message) => message.method === "initialize"), true, "the fake agy ran");
    return result;
  } finally {
    await runner.shutdownWarmAgents().catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
}

test("a request delivered now to an agy member goes into its running turn through the runner; while a card waits it runs right after that turn", async () => {
  await withAgyRunner(async (run, log) => {
    let streamed!: () => void;
    const working = new Promise<void>((resolve) => { streamed = resolve; });
    const first = run("SLOW", { onOutput: afterStart(streamed) });
    await working;
    const outcomes: string[] = [];
    const second = await run("Correction", { steerIntoRunningTurn: (outcome) => outcomes.push(outcome) });
    assert.deepEqual([(await first).turnContinues, second.content, outcomes], [true, "Hello", ["steered"]]);
    // A card the turn waits on: answered first (by RunCancel), then the request runs.
    let answer!: (value: unknown) => void;
    let asked!: () => void;
    const cardShown = new Promise<void>((resolve) => { asked = resolve; });
    const writing = run("WRITE", { onCodexServerRequest: () => { asked(); return new Promise((resolve) => { answer = resolve; }) as never; } });
    await cardShown;
    const after: string[] = [];
    const request = run("Correction after the card", { steerIntoRunningTurn: (outcome) => { after.push(outcome); answer({ outcome: { outcome: "selected", optionId: "deny" } }); } });
    assert.equal((await writing).content, "Hello\n\nIt was denied.");
    assert.deepEqual([(await request).content, after], ["Hello", ["after-turn"]]);
    const prompts = (await log()).filter((message) => message.method === "session/prompt").map((message) => message.params.prompt[0].text);
    assert.equal(prompts.filter((text: string) => text.includes("Correction after the card")).length, 1, "sent once, after the card's turn");
    assert.equal((await log()).some((message) => message.method === "session/cancel"), false, "nothing was cut");
  });
});

test("the idle timer the reply that was taken over arms never closes agy while the message that joined it still works; it does once that ends", async () => {
  await withAgyRunner(async (run, _log, runner) => {
    let streamed!: () => void;
    const working = new Promise<void>((resolve) => { streamed = resolve; });
    const first = run("SLOW", { onOutput: afterStart(streamed) });
    await working;
    const second = run("LATER please", { steerIntoRunningTurn: () => undefined });
    assert.equal((await first).turnContinues, true);
    // The first reply's run armed the 150 ms idle timer; the message still works.
    await pause(400);
    assert.equal(cliParts(runner).warmAgents.entries.size, 1, "not closed under the running message");
    assert.equal((await second).content, "Late");
    for (let tries = 0; tries < 50 && cliParts(runner).warmAgents.entries.size > 0; tries += 1) await pause(20);
    assert.equal(cliParts(runner).warmAgents.entries.size, 0, "closed by the timer its end armed");
  }, 150);
});

test("a reply that finds the app's tools missing retires agy only after the message taken into its turn has ended", async () => {
  await withAgyRunner(async (_run, _log, runner, runAcp) => {
    const status = { ok: false };
    const appMcp = {
      url: "http://127.0.0.1:9/mcp", token: "t", toolNames: ["app_chat_get_context"], clientGenerationId: "g",
      clientStatus: () => status.ok ? { initialized: true, listedTools: true, requiredToolsPresent: true, errored: false, missingToolNames: [] } : undefined
    };
    let streamed!: () => void;
    const working = new Promise<void>((resolve) => { streamed = resolve; });
    const first = runAcp("SLOW", { appMcp, onOutput: afterStart(streamed) });
    await working;
    const second = runAcp("LATER please", { appMcp, steerIntoRunningTurn: () => undefined });
    const before = await first;
    assert.deepEqual([before.turnContinues, before.appMcpClientFailed], [true, true]);
    status.ok = true;
    assert.equal(cliParts(runner).warmAgents.entries.size, 1, "still the process of the message that joined");
    const after = await second;
    assert.deepEqual([after.ok, after.content], [true, "Late"]);
    for (let tries = 0; tries < 50 && cliParts(runner).warmAgents.entries.size > 0; tries += 1) await pause(20);
    assert.equal(cliParts(runner).warmAgents.entries.size, 0, "retired once that message ended");
  });
});

test("a second message while the first is still on its way into agy's turn waits for that turn instead of cutting it", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const first = (await working(entry, "HOLDJOIN700")).reply;
    const joining = steer(entry, "First correction");
    await pause(50);
    assert.equal(await steer(entry, "Second correction"), "after-turn", "nothing is cut for it");
    assert.equal((await first).turnContinues, true);
    assert.equal((await joinedReply(joining)).content, "Joined");
    assert.equal((await log()).some((message) => message.method === "session/cancel"), false);
  });
});

test("a message agy holds and refuses later runs right after the turn it was to join, nothing cut", { timeout: 20_000 }, async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const first = (await working(entry, "HOLDJOIN6000 LATEREFUSE")).reply;
    // agy holds it, then refuses it while its turn waits on an answer: the card is answered first (RunCancel), and the message runs after the turn.
    assert.equal(await steer(entry, "Late correction"), "after-turn");
    assert.equal((await first).turnContinues, undefined, "the turn was not taken over");
    const sent = await log();
    assert.equal(sent.filter((message) => message.method === "session/prompt" && message.params.prompt[0].text === "Late correction").length, 1);
    assert.equal(sent.some((message) => message.method === "session/cancel"), false);
  });
});

test("Stop of agy's turn while a message waits to join it ends that message with it, as a stopped turn's queue does", async () => {
  await withFakeAgy(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    const controller = new AbortController();
    const first = (await working(entry, "HOLDJOIN5000", controller.signal)).reply;
    const joining = steer(entry, "Correction");
    await pause(50);
    controller.abort();
    await assert.rejects(first, /agy turn was cancelled/);
    await assert.rejects(joinedReply(joining), /agy turn was cancelled/);
    // The session goes on with the next message.
    assert.equal((await run(entry, "again")).content, "Hello");
  });
});

test("a turn that ends here before agy answered it (its time ran out) never hands what is left of it to the message waiting to join", async () => {
  await withFakeAgy(async (start) => {
    const { entry } = start({ ...access("default"), sessionId: "known-session" });
    let working!: () => void;
    const holding = new Promise<void>((resolve) => { working = resolve; });
    // Its time (1.5 s) runs from its prompt: the message is sent as agy works on it.
    const first = entry.run("HOLDJOIN5000", undefined, afterStart(working), undefined, 1_500, undefined, undefined, undefined, undefined);
    await holding;
    const joining = steer(entry, "Correction");
    await assert.rejects(first, /timed out/);
    await assert.rejects(joinedReply(joining), /ended before the message could join it/);
  });
});

test("Stop of a message agy holds behind its turn ends it at once; agy's work on it is cancelled once the turn ends, and that turn was not taken over", async () => {
  await withFakeAgy(async (start) => {
    const { entry, log } = start({ ...access("default"), sessionId: "known-session" });
    const first = (await working(entry, "HOLDJOIN700")).reply;
    const controller = new AbortController();
    let taken = false;
    const joining = steer(entry, "Correction", controller.signal, () => { taken = true; });
    await pause(50);
    const stoppedAt = Date.now();
    controller.abort();
    await assert.rejects(joinedReply(joining), /agy turn was cancelled/);
    assert.equal(taken, false, "taking back a waiting message never acknowledges delivery");
    assert.ok(Date.now() - stoppedAt < 500, "ended at once, not when the held turn ended");
    assert.equal((await first).turnContinues, undefined, "nothing took the turn over");
    await pause(100);
    assert.equal((await log()).filter((message) => message.method === "session/cancel").length, 1, "its prompt was cancelled as agy went on with it");
  });
});

test("Stop of the turn a request delivered now was joining is a stop for that request: agy's process stays for the next message", async () => {
  await withAgyRunner(async (_run, log, runner, runAcp) => {
    const controller = new AbortController();
    let began!: () => void;
    const begun = new Promise<void>((resolve) => { began = resolve; });
    const first = runAcp("HOLDJOIN5000", { onOutput: afterStart(began) }, controller.signal);
    await begun;
    const outcomes: string[] = [];
    let sent = false;
    const request = runAcp("Correction", { steerIntoRunningTurn: (outcome) => outcomes.push(outcome), onPromptSent: () => { sent = true; } });
    await pause(100);
    controller.abort();
    assert.equal((await first).ok, false);
    const stopped = await request;
    assert.deepEqual([stopped.ok, outcomes], [false, ["steered"]]);
    assert.equal(sent, false, "the failed join is not replayed or reported as delivered");
    assert.equal(cliParts(runner).warmAgents.entries.size, 1, "a stop, not a broken process: it stays");
    assert.equal((await runAcp("again")).content, "Hello");
    assert.equal((await log()).filter((message) => message.method === "initialize").length, 1, "the same process answered");
  });
});

test("agy /compact: bare without a focus; with one, the frame and the focus exactly as given", () => {
  assert.equal(buildAntigravityCompactPrompt(undefined), "/compact");
  assert.equal(buildAntigravityCompactPrompt("  "), "/compact");
  const frame = "/compact Summarize the conversation only. Do not call any tools, do not edit files, and do not start the next step; reply briefly once compacted.\n\nFocus to keep:\n";
  // What the summary is asked to keep goes through untouched: next steps, plans, decisions, any language.
  for (const focus of [
    "Done: repro written. Next step: run the e2e repro and fix cancelRun.",
    "Next step: do not deploy without approval.",
    "Keep the migration plan. Next steps: 1) move storage to sqlite 2) add the index on chat_id. Branch feat/storage.",
    "**Next steps:** run tests. User's decisions: never touch billing.",
    "Следующий шаг: запустить тесты.\nProchaine étape : déployer.\n下一步：运行测试"
  ]) {
    assert.equal(buildAntigravityCompactPrompt(`  ${focus}\n`), `${frame}${focus}`);
  }
});

test("agy /compact succeeds only when agy ends it normally; a stopped, refused or timed-out one fails and says whether the context was compacted", async () => {
  await withFakeAgy(async (start) => {
    const compacted = (error: unknown) => {
      const failure = error as { contextCompacted?: boolean; contextUsage?: { usedTokens: number } };
      return [failure.contextCompacted ?? false, failure.contextUsage?.usedTokens];
    };
    // A tool call after the context shrank: stopped, refused, and a failure. A smaller figure is no record that agy compacted (its CHECKPOINT is).
    const shrunk = start({ ...access("default"), sessionId: "known-session" });
    const runaway = await shrunk.entry.compact!("RUNAWAY_SHRINK", undefined, undefined).then(() => undefined, (error: unknown) => error);
    assert.match(String(runaway), /compaction tried to call a tool \(write_file\) and was stopped/);
    assert.deepEqual(compacted(runaway), [false, undefined]);
    let sent = await shrunk.log(); for (let i = 0; i < 100 && !sent.some((m) => m.id === "1"); i += 1) sent = await pause(20).then(() => shrunk.log()); // its answer may come after
    assert.deepEqual([sent.some((m) => m.method === "session/cancel"), sent.find((m) => m.id === "1")?.result?.outcome?.optionId], [true, "deny"]);
    // agy's own step list is a tool call too: stopped.
    const steps = await start({ ...access("default"), sessionId: "known-session" }).entry.compact!("STEPS", undefined, undefined).then(() => undefined, (error: unknown) => error);
    assert.match(String(steps), /compaction tried to call a tool \(update_steps\) and was stopped/);
    // A refusal (or a limit) ends it early: a failure, whatever its figure.
    await assert.rejects(start({ ...access("default"), sessionId: "known-session" }).entry.compact!("REFUSED", undefined, undefined), /compaction ended early \(refusal\)/);
    // A pending ask_question completes on /compact and does not stop it.
    const withQ = start({ ...access("default"), sessionId: "known-session" });
    assert.ok((await run(withQ.entry, "ASKQ")).askedUserQuestion);
    assert.equal((await withQ.entry.compact!("keep plan", undefined, undefined)).ok, true);
    // A timeout is a failure even after the context shrank; its process is retired.
    const timedOutShrunk = start({ ...access("default"), sessionId: "known-session", timeoutMs: 120 });
    const timedOut = await timedOutShrunk.entry.compact!("HANG_SHRINK", undefined, undefined).then(() => undefined, (error: unknown) => error);
    assert.match(String(timedOut), /timed out/);
    assert.deepEqual([...compacted(timedOut), timedOutShrunk.entry.unusable], [false, undefined, true]);
    const hung = await start({ ...access("default"), sessionId: "known-session", timeoutMs: 120 }).entry.compact!("HANG_NO_SHRINK", undefined, undefined).then(() => undefined, (error: unknown) => error);
    assert.match(String(hung), /timed out/);
    assert.deepEqual(compacted(hung), [false, undefined]);
    // A compaction that gave no smaller figure tells the meter none.
    const stale = start({ ...access("default"), sessionId: "known-session" });
    await run(stale.entry, "LARGE_TURN");
    assert.equal((await stale.entry.compact!("STALE_LARGE", undefined, undefined)).contextUsage, undefined);
  });
});

test("agy's own compaction is read from its transcript (its CHECKPOINT step), not guessed from its figures", async () => {
  await withTempHome("agy-acp-home-", (home) => withFakeAgy(async (start) => {
      const env = { FAKE_AGY_TRANSCRIPTS: "1", HOME: home };
      type Row = { text: string; detail?: string };
      const rows = (events: Row[]) => (event: { kind: string; text: string; activityDetail?: string; activityItemId?: string }) => { if (event.kind === "tool" && !startRow(event)) events.push({ text: event.text.trim(), detail: event.activityDetail }); };
      const counted: string[] = []; let countedAt = "";
      const member = start({ ...access("default"), sessionId: "known-session" }, participant, env, (scopeKey) => { counted.push(scopeKey); countedAt = new Date().toISOString(); });
      const turn = (word: string, events: Row[]) => member.entry.run(word, undefined, rows(events), undefined, undefined, undefined, undefined, undefined, undefined);
      const failure = (word: string) => member.entry.compact!(word, undefined, undefined).then(() => undefined, (error: unknown) => error as { contextCompacted?: boolean });
      // A drop in its figures with no CHECKPOINT: no row, nothing counted.
      const dropped: Row[] = []; await turn("DROP_ONLY", dropped);
      assert.deepEqual([dropped, counted], [[], []]);
      // Its automatic compaction (a CHECKPOINT during a turn): one row, counted once.
      const auto: Row[] = [];
      assert.deepEqual([(await turn("AUTOCOMPACT", auto)).ok, auto, counted], [true, [{ text: "Conversation compacted", detail: "Automatic" }], ["s"]]);
      // The next turn reads only what was written since: no second row.
      const after: Row[] = []; await turn("SMALL_TURN", after);
      assert.deepEqual([after, counted.length], [[], 1]);
      // /compact's own CHECKPOINT is the command's result, not an automatic one (told at once, for a restart).
      const recorded = await member.entry.compact!("CHECKPOINT_ONLY", undefined, undefined);
      assert.deepEqual([recorded.ok, recorded.contextUsage, counted.length], [true, undefined, 2]);
      // One agy writes after its /compact answered is that /compact's (it comes before the next message, even made in
      // the second that message was): no row in the next turn, no record of a /compact refused next.
      await member.entry.compact!("LATE_CHECKPOINT", undefined, undefined); await turn("SMALL_TURN", after);
      await member.entry.compact!("LATE_CHECKPOINT NOW", undefined, undefined); await turn("SMALL_TURN", after);
      await member.entry.compact!("LATE_CHECKPOINT NOW", undefined, undefined);
      const refused = await failure("REFUSED");
      assert.deepEqual([after, counted.length, String(refused).includes("refusal"), refused?.contextCompacted], [[], 2, true, undefined]);
      // One that wrote its CHECKPOINT and then tried a tool failed, with its context compacted.
      const runaway = await failure("CHECKPOINT_TOOL");
      assert.deepEqual([/tried to call a tool/.test(String(runaway)), runaway?.contextCompacted, counted.length], [true, true, 3]);
      // One written after a turn ended, its process up, is read between turns (before a message is made): once, no row.
      const lateRows: Row[] = [];
      await turn("CHECKPOINT_AFTER", lateRows); await pause(150);
      member.entry.readRecords?.(); member.entry.readRecords?.();
      assert.deepEqual([lateRows, counted.length], [[], 4]);
      // A failed /compact closes the process (AcpRuns.compact); one agy recorded as it exited compacted after all:
      // counted once the close is done, before the /compact's result is read.
      const failed = start({ ...access("default"), sessionId: "known-session" }, participant, env, (scopeKey) => counted.push(scopeKey));
      await run(failed.entry, "SMALL_TURN");
      const refusedLate = await failed.entry.compact!("LATE_CHECKPOINT NOW REFUSE", undefined, undefined).then(() => undefined, (error: unknown) => error as { contextCompacted?: boolean });
      assert.deepEqual([/refusal/.test(String(refusedLate)), refusedLate?.contextCompacted, counted.length], [true, undefined, 4]);
      const closing = new WarmAgentClose({ cliRuns: { writeDebugLog: async () => undefined }, warmAgents: { entries: new Map(), clearWarmIdleTimer: () => undefined } } as never);
      await closing.closeWarmAgent(failed.entry, "failed");
      assert.equal(counted.length, 5);
      // A figure heard before a compaction agy recorded (no figure after it) is not where the next /compact starts:
      // the context it reads first is not taken for that /compact's result; the turn tells it as old as it is (the chat's too).
      const heard = (await turn("AUTO_NO_FIGURE", [])).contextUsage;
      assert.deepEqual([counted.length, heard?.usedTokens, heard!.updatedAt < countedAt, (await member.entry.compact!("FIRST_FIGURE", undefined, undefined)).contextUsage], [6, 326000, true, undefined]);
      // One recorded in a turn that runs on is read as a message is made meanwhile (Send now): counted then, once.
      const midRows: Row[] = []; const running = (await working(member.entry, "SLOW_CHECKPOINT", undefined, undefined, rows(midRows))).reply;
      member.entry.readRecords?.(); const countedMidTurn = counted.length;
      await Promise.all([running, joinedReply(steer(member.entry, "Take this now"))]);
      assert.deepEqual([countedMidTurn, counted.length, midRows], [7, 7, [{ text: "Conversation compacted", detail: "Automatic" }]]);
      // Again in that turn, after its message was read (just before the next, after a /compact): counted too.
      await member.entry.compact!("CHECKPOINT_ONLY", undefined, undefined); const twice = (await working(member.entry, "SLOW_CHECKPOINT TWICE")).reply; member.entry.readRecords?.();
      await Promise.all([twice, joinedReply(steer(member.entry, "Take this now"))]);
      assert.equal(counted.length, 10);
    }));
});

test("a message whose write to agy fails (its end of the pipe closed) is never told as sent", async () => {
  await withFakeAgy(async (start) => {
    const sent: string[] = [];
    const broken = start({ ...access("default"), sessionId: "known-session", onPromptSent: () => sent.push("sent") });
    // Its process went away as the message was written: the write fails (EPIPE).
    const stdin = broken.entry.process.stdin as unknown as { write: (chunk: string, callback: (error?: Error | null) => void) => boolean };
    const write = stdin.write.bind(stdin);
    stdin.write = (chunk, callback) => chunk.includes('"session/prompt"')
      ? (setImmediate(() => callback(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }))), false) : write(chunk, callback);
    const failed = await run(broken.entry, "hi").then(() => undefined, (error: unknown) => error);
    assert.deepEqual([Boolean(failed), sent], [true, []]);
    const fine = start({ ...access("default"), sessionId: "known-session", onPromptSent: () => sent.push("sent") });
    assert.deepEqual([(await run(fine.entry, "hi")).ok, sent], [true, ["sent"]]);
  });
});

test("a message agy answers with an error before it began on it is sent, never taken; one it began on is taken", async () => {
  await withFakeAgy(async (start) => {
    const events: string[] = [];
    const member = start({ ...access("default"), sessionId: "known-session", onPromptSent: (later) => events.push(`sent ${later}`), onPromptTaken: () => events.push("taken") });
    await assert.rejects(run(member.entry, "FAIL"), /quota exhausted/);
    assert.deepEqual(events, ["sent true"]);
    await assert.rejects(run(member.entry, "TAKEN_FAIL"), /model overloaded/);
    assert.deepEqual(events.slice(1).sort(), ["sent true", "taken"]);
    // A card of another session is not this message's.
    await assert.rejects(run(member.entry, "OTHER_ASK"), /quota exhausted/);
    assert.deepEqual(events.slice(3), ["sent true"]);
  });
});

test("a member's CLI records are read before its compactions are taken: by its live process, else from the mark saved on its session, kept for the process started next", () => {
  const agents = new WarmAgents({} as never, {} as never);
  const scopeKey = warmAgentScopeKey({ conversationId: "chat-1", participantId: "agy-1", contextKey: "", idleTimeoutMs: 0 });
  const mark = (size: number) => ({ sessionId: "s1", size, at: "2026-12-16T00:00:00.000Z" });
  assert.deepEqual(agents.readMemberRecords("chat-1", "agy-1", () => ({ mark: mark(20), compactions: 2 })), mark(20));
  assert.deepEqual([agents.takeMemberCompactions("chat-1", "agy-1"), agents.takeRecordsMark(scopeKey), agents.takeRecordsMark(scopeKey)], [2, mark(20), undefined]);
  // A live process reads its own (a closed one is not asked), and the saved mark is not read.
  agents.entries.set("k", { scopeKey, closed: false, readRecords: () => { agents.noteMemberCompaction(scopeKey); return mark(30); } } as never);
  agents.entries.set("gone", { scopeKey, closed: true, readRecords: () => { agents.noteMemberCompaction(scopeKey); return mark(40); } } as never);
  assert.deepEqual([agents.readMemberRecords("chat-1", "agy-1", () => assert.fail("read from the file")), agents.takeMemberCompactions("chat-1", "agy-1")], [mark(30), 1]);
  // One that has read none yet: read from the file, kept for its next turn.
  const unread = new WarmAgents({} as never, {} as never); unread.entries.set("k", { scopeKey, closed: false, readRecords: () => undefined } as never);
  assert.deepEqual([unread.readMemberRecords("chat-1", "agy-1", () => ({ mark: mark(50), compactions: 0 })), unread.takeRecordsMark(scopeKey)], [mark(50), mark(50)]);
  // Read again before its turn (Send now): on from there, not from an older copy of the session's (none counted twice).
  const from: unknown[] = []; unread.readMemberRecords("chat-1", "agy-1", () => ({ mark: mark(50), compactions: 0 }));
  unread.readMemberRecords("chat-1", "agy-1", (held) => { from.push(held); return { mark: mark(60), compactions: 0 }; }); assert.deepEqual(from, [mark(50)]);
});

test("after the app closed, what agy recorded since the chat last read its transcript is counted: from the saved mark, and by a process started on it", async () => {
  await withTempHome("agy-acp-home-", (home) => withFakeAgy(async (start) => {
      const env = { FAKE_AGY_TRANSCRIPTS: "1", HOME: home };
      const counted: string[] = [];
      const member = (mark?: ReturnType<typeof antigravityRecordsSince>["mark"]) => start({ ...access("default"), sessionId: "known-session" }, participant, env, (key) => counted.push(key), mark).entry;
      const first = member();
      await run(first, "SMALL_TURN");
      const saved = first.readRecords!()!;
      // The app closed as agy compacted: its CHECKPOINT is written after the chat last read the transcript.
      first.process.kill();
      await appendFile(path.join(home, ".gemini/antigravity-cli/brain/known-session/.system_generated/logs/transcript.jsonl"), `${JSON.stringify({ type: "CHECKPOINT", created_at: new Date().toISOString().slice(0, 19) + "Z" })}\n`);
      const read = antigravityRecordsSince(saved.sessionId, saved);
      const cli = new CliAgentRunner(), twice = [0, 1].map(() => (cli.memberRecordsMark("chat-2", "agy-2", saved), cli.takeMemberCompactions("chat-2", "agy-2")));
      assert.deepEqual([read.compactions, read.mark!.size > saved.size, twice], [1, true, [1, 0]]); // twice with none alive from one copy (Send now): once
      // A process started on the session reads on from the chat's mark: counted once, no row; past it, nothing.
      const rows: string[] = [];
      await member(saved).run("SMALL_TURN", undefined, (event) => { if (event.kind === "tool" && !startRow(event)) rows.push(event.text); }, undefined, undefined, undefined, undefined, undefined, undefined);
      await run(member(read.mark), "SMALL_TURN");
      assert.deepEqual([counted.length, rows], [1, []]);
    }));
});

test("agy ACP session/fork copies sessions with per-turn cuts, fallback notices, error flags, and refuses print-mode API key", async () => {
  await withTempHome("agy-fork-home-", async (home) => {
    await withFakeAgy(async (start) => {
      const role = { name: "r", description: "d", instructions: "inst", promptFallbackPrompt: "WRONG_FALLBACK" }, forkedIds: string[] = [];
      const whole = start({ ...access("default"), forkFromSessionId: "known-session", role });
      const resWhole = await run(whole.entry, "Forked identity prompt", undefined, (id) => forkedIds.push(id));
      const wholeLog = await whole.log();
      assert.deepEqual([resWhole.ok, resWhole.sessionId, resWhole.sessionCut, forkedIds, wholeLog.some((m) => m.method === "session/new"), wholeLog.find((m) => m.method === "session/fork")?.params._meta, wholeLog.find((m) => m.method === "session/prompt")?.params.prompt[0].text],
        [true, "forked-session", "step-1", ["forked-session"], false, undefined, "Forked identity prompt"]);
      assert.equal((await run(whole.entry, "please WRITE", async () => ({ outcome: { outcome: "selected", optionId: "allow" } }))).sessionCut, "step-3");
      const cutAt = start({ ...access("default"), forkFromSessionId: "known-session", forkCut: { at: "step-1" } });
      assert.deepEqual([(await run(cutAt.entry, "hi")).forkCutMissed, (await cutAt.log()).find((m) => m.method === "session/fork")?.params._meta], [undefined, { jetbrains: { air: { fork: { messageId: "step-1" } } } }]);
      const logsDir = path.join(home, ".gemini/antigravity-cli/brain/known-session/.system_generated/logs");
      await mkdir(logsDir, { recursive: true });
      await writeFile(path.join(logsDir, "transcript.jsonl"), `${JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-18T10:00:02Z" })}\n${JSON.stringify({ step_index: 5, type: "PLANNER_RESPONSE", created_at: "2026-12-18T10:00:10Z" })}\n`);
      const cutByTime = start({ ...access("default"), forkFromSessionId: "known-session", forkCut: { finishedBy: "2026-12-18T10:00:05.000Z" } });
      assert.deepEqual([(await run(cutByTime.entry, "hi")).forkCutMissed, (await cutByTime.log()).find((m) => m.method === "session/fork")?.params._meta], [undefined, { jetbrains: { air: { fork: { messageId: "step-1" } } } }]);
      const refusedSaid: string[] = [], refused = start({ ...access("default"), forkFromSessionId: "known-session", forkCut: { at: "step-99999" }, onForkCutMissed: (r) => refusedSaid.push(r) });
      assert.deepEqual([(await run(refused.entry, "hi")).forkCutMissed, refusedSaid, (await refused.log()).filter((m) => m.method === "session/fork").length], ["that reply is not in its session", ["that reply is not in its session"], 2]);
      const exact = start({ ...access("default"), forkFromSessionId: "known-session", forkCut: { at: "step-99999", exact: true } });
      await assert.rejects(run(exact.entry, "hi"), (e: Error & { forkCopyFailed?: boolean; forkCutMissed?: string }) => e.forkCopyFailed === true && e.forkCutMissed === "that reply is not in its session");
      assert.equal((await exact.log()).filter((m) => m.method === "session/fork").length, 1, "Fork from here: no copy rather than a whole one");
      const goneSaid: string[] = [], gone = start({ ...access("default"), forkFromSessionId: "known-session", forkCut: { at: "step-1", sessionId: "lost-session" }, onForkCutMissed: (r) => goneSaid.push(r) });
      const resGone = await run(gone.entry, "hi");
      assert.deepEqual([resGone.forkCutMissed, goneSaid], ["its session changed after its last reply, and that earlier session is gone", [resGone.forkCutMissed]]);
      for (const [label, opts, env, pattern] of [
        ["missing source", { forkFromSessionId: "lost-session", forkCut: { unknown: "no turn" } }, undefined, /Session not found/],
        ["older agy", { forkFromSessionId: "known-session" }, { FAKE_NO_FORK: "1" }, /does not support session fork/],
        ["self-id", { forkFromSessionId: "known-session" }, { FAKE_FORK_SELF_ID: "1" }, /returned no session id/],
        ["prepareSession fails", { ...access("auto"), forkFromSessionId: "known-session", forkCut: { at: "bad" } }, undefined, /Auto mode is not available/]
      ] as const) {
        const missed: string[] = [], { entry } = start({ ...access("default"), ...opts, onForkCutMissed: (r) => missed.push(r) }, participant, env);
        await assert.rejects(run(entry, "hi"), (e: Error & { forkCopyFailed?: boolean }) => { assert.match(e.message, pattern, label); assert.equal(e.forkCopyFailed, true, label); return true; });
        assert.deepEqual(missed, [], label);
      }
      const preFailIds: string[] = [], preFailSaid: string[] = [], preFail = start({ ...access("default"), forkFromSessionId: "known-session", forkCut: { at: "bad" }, onForkCutMissed: (r) => preFailSaid.push(r) });
      await assert.rejects(run(preFail.entry, "FAIL", undefined, (id) => preFailIds.push(id)), (e: Error & { forkCutMissed?: string; forkCopyFailed?: boolean }) => {
        assert.deepEqual([e.forkCutMissed, e.forkCopyFailed], ["that reply is not in its session", undefined]); return true;
      });
      assert.deepEqual([preFailIds, preFailSaid], [["forked-session"], ["that reply is not in its session"]]);
    });
    const printResult = await new CliAgentRunner().run({ ...participant, geminiSettings: { apiKey: "k" } }, "hi", "/w", undefined, "chat", undefined, { forkFromSessionId: "known-session" });
    assert.deepEqual([printResult.ok, printResult.forkCopyFailed, /Gemini API key cannot be forked/.test(String(printResult.error))], [false, true, true]);
  });
});
