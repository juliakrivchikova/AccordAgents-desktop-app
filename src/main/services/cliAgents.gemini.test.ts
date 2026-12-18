import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { ParticipantConfig } from "../../shared/types";
import { defaultChatAgentPermissions } from "../../shared/agentPermissions";
import { GEMINI_API_KEY_SETTINGS, geminiApiKeyEnv } from "../../shared/cliProviderHosts";
import { geminiModelId, savedModelId } from "../../shared/geminiModels";
import {
  antigravityExpectProgram,
  antigravityInteractiveGoalAtPrompt,
  antigravityInteractivePermissionPrompt,
  CliAgentRunner,
  agyModelsInvocation,
  geminiMcpProxyLaunchArgs,
  parseAgyModelList,
  syncGeminiMcpConfig
} from "./cliAgents";
import { cliParts } from "./cliAgents/test/cliParts";
import { antigravityAccessLines } from "./chat/turns/promptSections";
import {
  buildGeminiExecInvocation,
  buildGeminiInteractiveGoalInvocation,
  extractGeminiLogConversationId,
  geminiHeadlessDenial,
  geminiTranscriptPathForConversation,
  geminiUserSettings,
  isGeminiResumeMissText,
  parseGeminiExecResult,
  geminiTranscriptStepReader,
  type GeminiTranscriptStep
} from "./geminiExec";
import { startGeminiRunTail } from "./cliAgents/gemini/runTail";
import type { CliAgentOutputEvent, CliAgentRunOptions, CliRun } from "./cliAgents/types";

const participant = {
  id: "participant-gemini",
  label: "Gera",
  kind: "gemini-cli",
  model: "Gemini 3.5 Flash (Medium)"
} as unknown as ParticipantConfig;

function flagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

// Captured verbatim from a real `agy --print --output-format json` run (agy 1.1.1).
const REAL_SUCCESS_RESULT_LINE =
  "{\"conversation_id\":\"cb037093-d447-437f-ba0d-19a24a4a87f4\",\"status\":\"SUCCESS\",\"response\":\"Hello! I'm Antigravity, your AI coding assistant. \\n\\nHow can I help you today?\\n\",\"duration_seconds\":3.175147,\"num_turns\":1,\"usage\":{\"input_tokens\":16974,\"output_tokens\":245,\"thinking_tokens\":191,\"total_tokens\":17219}}";

test("buildGeminiExecInvocation: a new read-only chat run gets the catalog model and log file, never --sandbox", () => {
  const invocation = buildGeminiExecInvocation({
    participant,
    prompt: "Say hi",
    repoPath: "/repo/project",
    kind: "chat",
    logFilePath: "/tmp/run/run.log",
    options: {
      extraReadableDirs: ["/extra/history"],
      timeoutMs: 120_000
    }
  });
  assert.equal(invocation.args.includes("--conversation"), false);
  assert.equal(flagValue(invocation.args, "--output-format"), "json");
  assert.equal(flagValue(invocation.args, "--log-file"), "/tmp/run/run.log");
  assert.equal(flagValue(invocation.args, "--model"), "Gemini 3.5 Flash (Medium)");
  assert.equal(invocation.args.includes("--sandbox"), false);
  assert.equal(invocation.args.includes("--dangerously-skip-permissions"), false);
  const addDirIndexes = invocation.args
    .map((arg, index) => (arg === "--add-dir" ? invocation.args[index + 1] : undefined))
    .filter((value): value is string => Boolean(value));
  assert.deepEqual(addDirIndexes, ["/repo/project", "/extra/history"]);
  // The member's message as it is, on agy's stdin: its mode and access are
  // in its instructions; argv has no prompt (one argument is 128 KB at most on Linux).
  assert.equal(invocation.stdin, "Say hi");
  assert.equal(invocation.args.includes("--print"), false);
  assert.equal(invocation.args.includes("Say hi"), false);
  // agy's own print deadline stays behind the app-side timeout.
  assert.equal(flagValue(invocation.args, "--print-timeout"), "180s");
});

test("buildGeminiExecInvocation: resume passes --conversation and keeps the configured model off argv", () => {
  const invocation = buildGeminiExecInvocation({
    participant,
    prompt: "Continue",
    repoPath: "/repo/project",
    kind: "chat",
    options: { sessionId: "11111111-2222-4333-8444-555555555555" }
  });
  assert.equal(flagValue(invocation.args, "--conversation"), "11111111-2222-4333-8444-555555555555");
  assert.equal(invocation.args.includes("--model"), false);
  assert.equal(invocation.stdin, "Continue", "a resumed turn reads its prompt from stdin too");
});

test("buildGeminiExecInvocation: an empty prompt goes as --print= for agy's own empty-prompt error; an empty stdin would open its terminal UI", () => {
  const invocation = buildGeminiExecInvocation({ participant, prompt: "  ", kind: "chat" });
  assert.equal(invocation.args.includes("--print=  "), true);
  assert.equal(invocation.stdin, "");
});

test("buildGeminiExecInvocation: auto mode and granted write skip tool confirmations", () => {
  const auto = buildGeminiExecInvocation({
    participant,
    prompt: "Create exactly /outside/explicit-target.txt with the text parity-proof.",
    repoPath: "/repo/project",
    kind: "chat",
    options: { agentMode: "auto" }
  });
  assert.equal(auto.args.includes("--dangerously-skip-permissions"), true);
  assert.equal(auto.args.includes("--sandbox"), false);

  const write = buildGeminiExecInvocation({
    participant,
    prompt: "Do work",
    repoPath: "/repo/project",
    kind: "chat",
    options: {
      agentMode: "default",
      permissions: {
        repoRead: true,
        workspaceWrite: true,
        webAccess: false,
        requestParticipants: "ask",
        shell: { enabled: false, rules: [] }
      }
    }
  });
  assert.equal(write.args.includes("--dangerously-skip-permissions"), true);
  // A chat turn is the member's message as it is; where it may write is said
  // once, in its session's instructions (antigravityAccessLines).
  assert.equal(auto.stdin, "Create exactly /outside/explicit-target.txt with the text parity-proof.");
  assert.doesNotMatch(JSON.stringify(auto.args), /writable_roots|sandbox\.filesystem\.allowWrite/);
  assert.equal(write.stdin, "Do work");
});

test("buildGeminiExecInvocation: app MCP url/token travel through the process environment", () => {
  const invocation = buildGeminiExecInvocation({
    participant,
    prompt: "Hi",
    kind: "chat",
    options: {
      appMcp: { url: "http://127.0.0.1:5123/mcp", token: "secret-token" }
    }
  });
  assert.equal(invocation.env?.ACCORD_AGENTS_MCP_URL, "http://127.0.0.1:5123/mcp");
  assert.equal(invocation.env?.ACCORD_AGENTS_MCP_TOKEN, "secret-token");
});

test("a read-only agy run allows the app's own tools, as Claude Code's --allowedTools does, and keeps the User's rules", () => {
  // agy 1.5.x, 2026-11-07: without a rule, headless agy denies the app tool
  // (naming the chat) and the turn ends with no answer.
  const appMcp = { url: "http://127.0.0.1:5123/mcp", token: "t", toolNames: ["app_chat_set_title", "app_chat_send_message", "bad name"] };
  const userSettings = { readable: true as const, permissions: { allow: ["command(npm test)"], deny: ["read_file(/secret/*)"] } };
  const tools = ["mcp(accord_agents/app_chat_set_title)", "mcp(accord_agents/app_chat_send_message)"];
  for (const build of [buildGeminiExecInvocation, buildGeminiInteractiveGoalInvocation]) {
    const readOnly = build({ participant, prompt: "Hi", kind: "chat", options: { appMcp, userSettings, settingsPath: "/run/settings.json" } });
    assert.equal(flagValue(readOnly.args, "--settings"), "/run/settings.json", "her rules go in the run's file, not on the command line");
    assert.deepEqual(readOnly.settings, { permissions: { allow: ["command(npm test)", ...tools], deny: ["read_file(/secret/*)"] } });
    assert.equal(readOnly.args.includes("--sandbox"), false);

    const resumed = build({ participant, prompt: "Hi", kind: "chat", options: { sessionId: "11111111-2222-4333-8444-555555555555", appMcp } });
    assert.deepEqual(JSON.parse(flagValue(resumed.args, "--settings") ?? "{}"), { permissions: { allow: tools } }, "her real case: no rules of her own");

    for (const options of [{ appMcp, agentMode: "auto" as const }, { appMcp, permissions: { ...defaultChatAgentPermissions(), workspaceWrite: true } }]) {
      const skipping = build({ participant, prompt: "Hi", kind: "chat", options });
      assert.equal(skipping.args.includes("--settings"), false, "skipping confirmations already lets the tools run");
    }
    assert.equal(build({ participant, prompt: "Hi", kind: "chat", options: { userSettings } }).args.includes("--settings"), false, "no app tools, nothing added");
    for (const unreadable of [{ readable: false as const }, { readable: true as const, permissions: { allow: "mcp(*)" } }]) {
      const left = build({ participant, prompt: "Hi", kind: "chat", options: { appMcp, userSettings: unreadable } });
      assert.equal(left.args.includes("--settings"), false, "settings the app cannot add to are left to agy as they are");
    }
  }
});

test("a member on a Gemini API key carries modelProvider into every agy launch, with or without the app-tool rules", () => {
  const onKey = { ...participant, geminiSettings: { modelProvider: "gemini" } } as ParticipantConfig;
  const appMcp = { url: "http://127.0.0.1:5123/mcp", token: "t", toolNames: ["app_chat_set_title"] };
  const userSettings = { readable: true as const, permissions: { allow: ["command(npm test)"] } };
  for (const build of [buildGeminiExecInvocation, buildGeminiInteractiveGoalInvocation]) {
    // Read-only with app tools: one --settings with both, her rules kept.
    const readOnly = build({ participant: onKey, prompt: "Hi", kind: "chat", options: { appMcp, userSettings, settingsPath: "/run/settings.json" } });
    assert.equal(readOnly.args.filter((arg) => arg === "--settings").length, 1, "agy takes one --settings");
    assert.equal(flagValue(readOnly.args, "--settings"), "/run/settings.json");
    assert.deepEqual(readOnly.settings, {
      modelProvider: "gemini",
      permissions: { allow: ["command(npm test)", "mcp(accord_agents/app_chat_set_title)"] }
    });
    // Skipping confirmations adds no rules, but the key route still goes along.
    for (const options of [{ appMcp, agentMode: "auto" as const }, { appMcp, permissions: { ...defaultChatAgentPermissions(), workspaceWrite: true } }]) {
      const skipping = build({ participant: onKey, prompt: "Hi", kind: "chat", options: { ...options, settingsPath: "/run/settings.json" } });
      assert.equal(skipping.args.includes("--dangerously-skip-permissions"), true);
      assert.deepEqual(skipping.settings, { modelProvider: "gemini" });
    }
    // Her settings unreadable: no rules added, still on the key.
    const unreadable = build({ participant: onKey, prompt: "Hi", kind: "chat", options: { appMcp, userSettings: { readable: false } } });
    assert.deepEqual(JSON.parse(flagValue(unreadable.args, "--settings") ?? "{}"), { modelProvider: "gemini" });
    // A member on the sign-in gets nothing new.
    assert.equal(build({ participant, prompt: "Hi", kind: "chat", options: { agentMode: "auto" } }).args.includes("--settings"), false);
  }
});

test("agy's model list is read as id and label, and --model gets the id agy accepts", () => {
  // Captured from `agy models` (agy 1.5.11, 2026-11-18): `<id>\t<label>`.
  const listed = parseAgyModelList("gemini-4-argon-medium\tGemini 4 Argon (Medium)\ngemini-3.8-flash-low\tGemini 3.8 Flash (Low)\n\n");
  assert.deepEqual(listed, [
    { id: "gemini-4-argon-medium", label: "Gemini 4 Argon (Medium)", source: "cli", recommended: true },
    { id: "gemini-3.8-flash-low", label: "Gemini 3.8 Flash (Low)", source: "cli", recommended: false }
  ]);
  // Earlier agy printed the label alone, which it also accepts as --model.
  assert.deepEqual(parseAgyModelList("Fetching available models...\nGemini 3.5 Flash (Medium)\n").map((model) => [model.id, model.label]), [
    ["Gemini 3.5 Flash (Medium)", "Gemini 3.5 Flash (Medium)"]
  ]);
  // A model saved while the whole line was taken for the id still runs.
  assert.equal(geminiModelId("gemini-3.8-flash-low\tGemini 3.8 Flash (Low)"), "gemini-3.8-flash-low");
  assert.equal(geminiModelId("Gemini 3.5 Flash (Medium)"), "Gemini 3.5 Flash (Medium)");
  assert.equal(geminiModelId("  "), undefined);
  // The pickers match such a saved model to its entry in the new list; other CLIs are untouched.
  assert.equal(savedModelId("gemini-cli", "gemini-3.8-flash-low\tGemini 3.8 Flash (Low)"), "gemini-3.8-flash-low");
  assert.equal(savedModelId("codex-cli", " gpt-5.5 "), "gpt-5.5");
  const saved = { ...participant, model: "gemini-3.8-flash-low\tGemini 3.8 Flash (Low)" } as ParticipantConfig;
  for (const build of [buildGeminiExecInvocation, buildGeminiInteractiveGoalInvocation]) {
    assert.equal(flagValue(build({ participant: saved, prompt: "Hi", kind: "chat" }).args, "--model"), "gemini-3.8-flash-low");
  }
});

test("a Gemini API key provider's model list is read from agy on that key, once for every open picker", async () => {
  const runner = new CliAgentRunner();
  const calls: Array<{ env: Record<string, string>; settings: Readonly<Record<string, unknown>> } | undefined> = [];
  let fail = false;
  cliParts(runner).modelCatalogs.listGeminiModelCatalog = async (fetchedAt: string, apiKey?: { env: Record<string, string>; settings: Readonly<Record<string, unknown>> }) => {
    calls.push(apiKey);
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (fail) {
      throw new Error("agy exited with code 3: API key not valid");
    }
    return { kind: "gemini-cli", models: parseAgyModelList("gemini-4-carbon-low\tGemini 4 Carbon (Low)\n"), authoritative: true, fetchedAt };
  };
  const host = { id: "host-google", label: "Google Gemini API", baseUrl: "https://generativelanguage.googleapis.com", updatedAt: "2026-11-18T00:00:00.000Z" };

  const [first, second] = await Promise.all([
    runner.listHostModelCatalog({ host, apiKey: "gemini-key" }),
    runner.listHostModelCatalog({ host, apiKey: "gemini-key" })
  ]);
  assert.equal(calls.length, 1, "two pickers at once share one agy run");
  assert.deepEqual(calls[0], { env: { GEMINI_API_KEY: "gemini-key", GOOGLE_GEMINI_BASE_URL: "" }, settings: { modelProvider: "gemini" } });
  assert.deepEqual(first.models.map((model) => model.id), ["gemini-4-carbon-low"]);
  assert.deepEqual(second.models.map((model) => model.id), ["gemini-4-carbon-low"]);
  assert.equal(first.models[0]?.recommended, false, "agy's default on a key is not the first one listed");
  await runner.listHostModelCatalog({ host, apiKey: "gemini-key" });
  assert.equal(calls.length, 1, "cached until the provider changes");

  // A new key or URL reads the list again, through the URL the provider names;
  // a failed read is not kept, so fixing the key brings the list back.
  fail = true;
  const edited = { ...host, baseUrl: "https://gateway.example/gemini", updatedAt: "2026-11-18T01:00:00.000Z" };
  const failed = await runner.listHostModelCatalog({ host: edited, apiKey: "other-key" });
  assert.deepEqual(calls[1]?.env, { GEMINI_API_KEY: "other-key", GOOGLE_GEMINI_BASE_URL: "https://gateway.example/gemini" });
  assert.deepEqual(failed.models, [], "no signed-in list stands in for the key's");
  assert.match(failed.error ?? "", /API key not valid/);
  fail = false;
  const fixed = await runner.listHostModelCatalog({ host: edited, apiKey: "other-key" });
  assert.equal(calls.length, 3);
  assert.deepEqual(fixed.models.map((model) => model.id), ["gemini-4-carbon-low"]);
  assert.deepEqual([...cliParts(runner).modelCatalogs.hostModelCatalogs.keys()], ["host-google|2026-11-18T01:00:00.000Z"], "the old version's list is dropped");

  const noKey = await runner.listHostModelCatalog({ host, apiKey: undefined });
  assert.deepEqual(noKey.models, []);
  assert.match(noKey.error ?? "", /Google Gemini API has no API key/);
  const removed = await runner.listHostModelCatalog(undefined);
  assert.deepEqual(removed.models, []);
  assert.match(removed.error ?? "", /removed from Settings/);
  assert.equal(calls.length, 3, "no agy run without a key or a provider");
});

test("agy models runs as the dedicated CLI does: the key only in the environment, the settings before the command", () => {
  assert.deepEqual(agyModelsInvocation(), { args: ["models"], env: {} });
  const onKey = agyModelsInvocation({ env: geminiApiKeyEnv("https://generativelanguage.googleapis.com", "gemini-key"), settings: GEMINI_API_KEY_SETTINGS });
  assert.deepEqual(onKey.args, ["--settings", "{\"modelProvider\":\"gemini\"}", "models"]);
  assert.deepEqual(onKey.env, { GEMINI_API_KEY: "gemini-key", GOOGLE_GEMINI_BASE_URL: "" });
  assert.equal(onKey.args.join(" ").includes("gemini-key"), false, "the key never goes on the command line");
});

test("the User's agy settings and agy's headless denial are read as agy writes them", () => {
  assert.deepEqual(geminiUserSettings('\uFEFF{"trustedWorkspaces":["/x"],"permissions":{"allow":["mcp(*)"]}}'), { readable: true, permissions: { allow: ["mcp(*)"] } });
  assert.deepEqual(geminiUserSettings('{"trustedWorkspaces":["/x"]}'), { readable: true });
  assert.deepEqual(geminiUserSettings(undefined), { readable: true }, "no file: no rules");
  assert.deepEqual(geminiUserSettings('{ // a comment\n "permissions": {} }'), { readable: false });
  assert.deepEqual(geminiUserSettings('{"permissions":[]}'), { readable: false });
  assert.equal(
    geminiHeadlessDenial("jetski: no output produced — a tool required the \"command\" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. command(<target>)). Alternatively, re-run with --dangerously-skip-permissions to auto-approve all tools.\n"),
    "A tool required the \"command\" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. command(<target>))."
  );
  assert.equal(geminiHeadlessDenial("some other noise\n"), undefined);
});

test("Gemini MCP proxy generically forwards the participant activity tool", async () => {
  let forwardedBody = "";
  let forwardedAuthorization = "";
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      forwardedBody = Buffer.concat(chunks).toString("utf8");
      forwardedAuthorization = String(request.headers.authorization ?? "");
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        result: { content: [{ type: "text", text: "forwarded" }] }
      }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as { port: number };
  const child = spawn(process.execPath, [path.join(__dirname, "geminiMcpProxy.js")], {
    env: {
      ...process.env,
      ACCORD_AGENTS_MCP_URL: `http://127.0.0.1:${address.port}/mcp`,
      ACCORD_AGENTS_MCP_TOKEN: "proxy-test-token"
    },
    stdio: ["pipe", "pipe", "pipe"]
  });
  try {
    child.stdout.setEncoding("utf8");
    const response = new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Timed out waiting for Gemini MCP proxy response.")), 5_000);
      child.stdout.once("data", (chunk: string) => {
        clearTimeout(timeout);
        resolve(chunk);
      });
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
    });
    child.stdin.write(`${JSON.stringify({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: {
        name: "app_chat_get_participant_activity",
        arguments: {}
      }
    })}\n`);

    assert.deepEqual(JSON.parse(await response), {
      jsonrpc: "2.0",
      id: 7,
      result: { content: [{ type: "text", text: "forwarded" }] }
    });
    assert.equal(forwardedAuthorization, "Bearer proxy-test-token");
    assert.equal(JSON.parse(forwardedBody).params.name, "app_chat_get_participant_activity");
  } finally {
    child.kill();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("buildGeminiInteractiveGoalInvocation preserves native /goal and print-mode permission parity", () => {
  const invocation = buildGeminiInteractiveGoalInvocation({
    participant,
    prompt: "Finish the task",
    repoPath: "/repo/project",
    kind: "chat",
    logFilePath: "/tmp/run/goal.log",
    options: {
      sessionId: "11111111-2222-4333-8444-555555555555",
      agentMode: "auto",
      extraReadableDirs: ["/extra/history"]
    }
  });
  assert.match(invocation.goalPrompt, /^\/goal /);
  assert.match(invocation.goalPrompt, /Finish the task/);
  assert.equal(flagValue(invocation.args, "--conversation"), "11111111-2222-4333-8444-555555555555");
  assert.equal(flagValue(invocation.args, "--log-file"), "/tmp/run/goal.log");
  assert.equal(invocation.args.includes("--print"), false);
  assert.equal(invocation.args.includes("--dangerously-skip-permissions"), true);
  assert.equal(invocation.args.includes("--model"), false);
});

test("Antigravity native goal waits for the returned interactive prompt", () => {
  const initial = "? for shortcuts\n> /goal do work\nGenerating...";
  assert.equal(antigravityInteractiveGoalAtPrompt("? for shortcuts"), false);
  assert.equal(antigravityInteractiveGoalAtPrompt(initial), false);
  assert.equal(antigravityInteractiveGoalAtPrompt(`${initial}\nFINAL\n? for shortcuts`), true);
});

test("Antigravity native goal recognizes the read-only TUI permission dialog", () => {
  assert.equal(antigravityInteractivePermissionPrompt("Requesting permission for:\n pwd"), false);
  assert.equal(
    antigravityInteractivePermissionPrompt("Requesting permission for:\n pwd\nDo you want to proceed?"),
    true
  );
});

test("Antigravity native goal executes its generated program through system Expect", { timeout: 10_000 }, async (t) => {
  if (process.platform !== "darwin") {
    t.skip("macOS system Expect integration");
    return;
  }
  try {
    await access("/usr/bin/expect");
  } catch {
    t.skip("/usr/bin/expect is unavailable");
    return;
  }

  const script = antigravityExpectProgram();
  assert.match(script, /spawn -noecho \$env\(ACCORD_AGENTS_ANTIGRAVITY_EXECUTABLE\)/);
  assert.doesNotMatch(script, /spawn -noecho --/);

  const fixtureDir = await mkdtemp(path.join(tmpdir(), "accord-antigravity-goal-"));
  const stubPath = path.join(fixtureDir, "agy-stub.sh");
  try {
    await writeFile(stubPath, `#!/bin/sh
if test -t 0; then printf 'STUB_TTY=yes\\r\\n'; else printf 'STUB_TTY=no\\r\\n'; fi
printf 'STUB_SIZE=%s\\r\\n' "$(stty size 2>/dev/null)"
printf 'STUB_ARGS=%s\\r\\n' "$*"
printf 'Generating...\\r\\nFINAL\\r\\n? for shortcuts\\r\\n'
`, "utf8");

    const child = spawn("/usr/bin/expect", ["-c", script], {
      cwd: fixtureDir,
      env: {
        ...process.env,
        ACCORD_AGENTS_ANTIGRAVITY_EXECUTABLE: "/bin/sh",
        ACCORD_AGENTS_NATIVE_GOAL_PROMPT: "verify goal",
        ACCORD_AGENTS_NATIVE_GOAL_ARG_COUNT: "1",
        ACCORD_AGENTS_NATIVE_GOAL_ARG_0: stubPath,
        TERM: "xterm-256color"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { output += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, 5_000);
    const [code] = await once(child, "close") as [number | null, NodeJS.Signals | null];
    clearTimeout(timeout);

    assert.equal(timedOut, false);
    assert.equal(code, 0, stderr);
    assert.match(output, /STUB_TTY=yes/);
    assert.match(output, /STUB_SIZE=40 120/);
    assert.match(output, /STUB_ARGS=-i verify goal/);
    assert.match(output, /Generating\.\.\.[\s\S]*FINAL[\s\S]*\? for shortcuts/);
  } finally {
    await rm(fixtureDir, { recursive: true, force: true });
  }
});

test("extractGeminiLogConversationId reads interactive PTY conversation creation", () => {
  assert.equal(
    extractGeminiLogConversationId("I0731 server.go:1007] Created conversation a092be41-dd4a-4577-b8d7-995c16cb8961"),
    "a092be41-dd4a-4577-b8d7-995c16cb8961"
  );
});

test("parseGeminiExecResult: parses the real success payload including usage", () => {
  const parsed = parseGeminiExecResult(`Some CLI banner\n${REAL_SUCCESS_RESULT_LINE}\n`);
  assert.ok(parsed);
  assert.equal(parsed?.conversationId, "cb037093-d447-437f-ba0d-19a24a4a87f4");
  assert.equal(parsed?.status, "SUCCESS");
  assert.ok(parsed?.response?.startsWith("Hello! I'm Antigravity"));
  assert.equal(parsed?.usage?.inputTokens, 16974);
  assert.equal(parsed?.usage?.outputTokens, 245);
  assert.equal(parsed?.usage?.thinkingTokens, 191);
  assert.equal(parsed?.usage?.totalTokens, 17219);
});

test("parseGeminiExecResult: keeps error payloads and ignores non-result noise", () => {
  const parsed = parseGeminiExecResult([
    "{\"unrelated\":true}",
    "{\"conversation_id\":\"cb037093-d447-437f-ba0d-19a24a4a87f4\",\"status\":\"ERROR\",\"error\":\"The model produced an invalid tool call.\",\"response\":\"Partial answer.\"}"
  ].join("\n"));
  assert.equal(parsed?.status, "ERROR");
  assert.equal(parsed?.error, "The model produced an invalid tool call.");
  assert.equal(parsed?.response, "Partial answer.");
  assert.equal(parseGeminiExecResult("plain text only\nno json here"), undefined);
});

test("isGeminiResumeMissText: matches lost-conversation phrasing only", () => {
  assert.equal(isGeminiResumeMissText("conversation cb037093 not found"), true);
  assert.equal(isGeminiResumeMissText("No such conversation exists"), true);
  assert.equal(isGeminiResumeMissText("unknown conversation id"), true);
  assert.equal(isGeminiResumeMissText("Individual quota reached. Please upgrade your subscription."), false);
  assert.equal(isGeminiResumeMissText("cannot load conversation state: disk I/O error"), false);
  assert.equal(isGeminiResumeMissText("Failed to refresh session: cannot reach accounts.google.com"), false);
  assert.equal(isGeminiResumeMissText("Cannot continue this conversation: quota exceeded"), false);
});

test("syncGeminiMcpConfig: malformed existing config remains byte-for-byte unchanged", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accordagents-gemini-config-malformed-"));
  const configPath = path.join(dir, "mcp_config.json");
  const original = "{\n  \"mcpServers\": {\n    \"foreign\": {}\n  },\n}\n";
  try {
    await writeFile(configPath, original, "utf8");
    await assert.rejects(
      () => syncGeminiMcpConfig(configPath, { command: "/Applications/AccordAgents", args: ["--accordagents-gemini-mcp-proxy"] }),
      SyntaxError
    );
    assert.equal(await readFile(configPath, "utf8"), original);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("syncGeminiMcpConfig: empty existing config is initialized without a warning", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accordagents-gemini-config-empty-"));
  try {
    for (const [name, original] of [["empty", ""], ["whitespace", " \n\t"]] as const) {
      const configPath = path.join(dir, `${name}.json`);
      await writeFile(configPath, original, "utf8");
      await syncGeminiMcpConfig(configPath, {
        command: "/Applications/AccordAgents.app/Contents/MacOS/AccordAgents",
        args: ["--accordagents-gemini-mcp-proxy"]
      });
      assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")), {
        mcpServers: {
          accord_agents: {
            command: "/Applications/AccordAgents.app/Contents/MacOS/AccordAgents",
            args: ["--accordagents-gemini-mcp-proxy"]
          }
        }
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("syncGeminiMcpConfig: preserves foreign keys and servers while installing the packaged launcher", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accordagents-gemini-config-merge-"));
  const configPath = path.join(dir, "mcp_config.json");
  try {
    await writeFile(configPath, JSON.stringify({
      theme: "dark",
      mcpServers: { foreign: { command: "foreign-server" } }
    }), "utf8");
    await syncGeminiMcpConfig(configPath, {
      command: "/Applications/AccordAgents.app/Contents/MacOS/AccordAgents",
      args: ["--accordagents-gemini-mcp-proxy"]
    });
    const config = JSON.parse(await readFile(configPath, "utf8"));
    assert.equal(config.theme, "dark");
    assert.deepEqual(config.mcpServers.foreign, { command: "foreign-server" });
    assert.deepEqual(config.mcpServers.accord_agents, {
      command: "/Applications/AccordAgents.app/Contents/MacOS/AccordAgents",
      args: ["--accordagents-gemini-mcp-proxy"]
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("syncGeminiMcpConfig: a test or development instance keeps a working entry and replaces only a broken or missing one", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accordagents-gemini-config-keep-"));
  const configPath = path.join(dir, "mcp_config.json");
  const installed = path.join(dir, "Installed.app-binary");
  const worktree = path.join(dir, "worktree");
  try {
    await writeFile(installed, "#!/bin/sh\n", { mode: 0o755 });
    const installedEntry = { command: installed, args: ["--accordagents-gemini-mcp-proxy"] };
    const testEntry = { command: process.execPath, args: [worktree, "--accordagents-gemini-mcp-proxy"] };
    await writeFile(configPath, JSON.stringify({ mcpServers: { accord_agents: installedEntry } }), "utf8");
    const before = await readFile(configPath, "utf8");

    // The User's installed app wrote a working entry: a test instance leaves the file as it is.
    await syncGeminiMcpConfig(configPath, testEntry, { keepUsableEntry: true });
    assert.equal(await readFile(configPath, "utf8"), before);

    // The installed app itself still makes the entry its own.
    await syncGeminiMcpConfig(configPath, testEntry);
    assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).mcpServers.accord_agents, testEntry);

    // An entry naming a folder that is gone is broken: a test instance replaces it.
    await syncGeminiMcpConfig(configPath, installedEntry, { keepUsableEntry: true });
    assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).mcpServers.accord_agents, installedEntry);

    // So is one whose command is gone, and a missing one is written.
    await writeFile(configPath, JSON.stringify({ mcpServers: { accord_agents: { command: path.join(dir, "gone"), args: [] } } }), "utf8");
    await syncGeminiMcpConfig(configPath, installedEntry, { keepUsableEntry: true });
    assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).mcpServers.accord_agents, installedEntry);
    await writeFile(configPath, JSON.stringify({ mcpServers: {} }), "utf8");
    await syncGeminiMcpConfig(configPath, installedEntry, { keepUsableEntry: true });
    assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).mcpServers.accord_agents, installedEntry);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("syncGeminiMcpConfig: a test instance never keeps an entry starting its own native proxy that failed its self-check", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "accordagents-gemini-config-unusable-"));
  const configPath = path.join(dir, "mcp_config.json");
  const ownNative = path.join(dir, "accordagents-gemini-mcp-proxy");
  const otherInstall = path.join(dir, "Installed.app-binary");
  const electronEntry = { command: process.execPath, args: ["--accordagents-gemini-mcp-proxy"] };
  try {
    await writeFile(ownNative, "#!/bin/sh\nexit 127\n", { mode: 0o755 });
    await writeFile(otherInstall, "#!/bin/sh\n", { mode: 0o755 });
    await writeFile(configPath, JSON.stringify({ mcpServers: { accord_agents: { command: ownNative, args: [] } } }), "utf8");
    await syncGeminiMcpConfig(configPath, electronEntry, { keepUsableEntry: true, unusableCommand: ownNative });
    assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).mcpServers.accord_agents, electronEntry);

    // Another installation's working entry is still left as it is.
    const otherEntry = { command: otherInstall, args: ["--accordagents-gemini-mcp-proxy"] };
    await writeFile(configPath, JSON.stringify({ mcpServers: { accord_agents: otherEntry } }), "utf8");
    await syncGeminiMcpConfig(configPath, electronEntry, { keepUsableEntry: true, unusableCommand: ownNative });
    assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).mcpServers.accord_agents, otherEntry);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("geminiMcpProxyLaunchArgs: packaged and default-app launches use the dedicated proxy mode", () => {
  assert.deepEqual(geminiMcpProxyLaunchArgs(false, "/repo"), ["--accordagents-gemini-mcp-proxy"]);
  assert.deepEqual(geminiMcpProxyLaunchArgs(true, "/repo"), [path.resolve("/repo"), "--accordagents-gemini-mcp-proxy"]);
  assert.deepEqual(geminiMcpProxyLaunchArgs(true, "."), [path.resolve("."), "--accordagents-gemini-mcp-proxy"]);
  assert.deepEqual(
    geminiMcpProxyLaunchArgs(true, "/private/tmp/accordagents-worktree"),
    ["/private/tmp/accordagents-worktree", "--accordagents-gemini-mcp-proxy"]
  );
});

test("compactGeminiSession on a Gemini API key (print mode): aborts when resume recovery started a fresh conversation", async () => {
  const runner = new CliAgentRunner();
  const onKey = { ...participant, geminiSettings: { ...GEMINI_API_KEY_SETTINGS } };
  let calls = 0;
  cliParts(runner).geminiRuns.runGeminiOneShot = async () => {
    calls += 1;
    return {
      participant,
      ok: true,
      content: "This is not a summary of the lost conversation.",
      sessionId: "new-session",
      sessionRestarted: true
    };
  };
  const result = await cliParts(runner).geminiRuns.compactGeminiSession({ participant: onKey, repoPath: undefined, kind: "chat", signal: undefined, options: { sessionId: "lost-session" } });
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.sessionId, "lost-session");
  assert.match(result.error, /conversation is unavailable; compaction was aborted/);
});

test("extractGeminiLogConversationId: reads real glog print-mode lines", () => {
  const sendLine = "I0711 14:33:59.660948 98520 printmode.go:191] Print mode: conversation=C15CFA0B-424A-4A82-88D2-2D584ABFD81F, sending message";
  const resumeLine = "I0711 13:36:27.100000 98520 printmode.go:181] Print mode: resuming conversation cd590344-1d86-4c03-a74a-37893d8274f2";
  const exitLine = "I0711 14:34:01.502673 98520 server.go:910] Stream goroutine exited for c15cfa0b-424a-4a82-88d2-2d584abfd81f, sending completion signal";
  assert.equal(extractGeminiLogConversationId(sendLine), "c15cfa0b-424a-4a82-88d2-2d584abfd81f");
  assert.equal(extractGeminiLogConversationId(resumeLine), "cd590344-1d86-4c03-a74a-37893d8274f2");
  assert.equal(extractGeminiLogConversationId(exitLine), "c15cfa0b-424a-4a82-88d2-2d584abfd81f");
  assert.equal(extractGeminiLogConversationId("I0711 quota_manager.go:72] quotaRefreshLoop: starting reload"), undefined);
});

// A real agy 1.5.19 print-mode turn's transcript (2026-11-28, conversation
// 17a0b96a, its long `content` cut): each call is in the model response that
// makes it, written as the call starts; its executed step comes only as a
// GENERIC line, without the tool's name, when it ends or goes to the
// background (the 90 s command 4 s later, as RUNNING).
const REAL_AGY_TURN = [
  String.raw`{"step_index": 14, "source": "MODEL", "type": "PLANNER_RESPONSE", "status": "DONE", "created_at": "2026-11-28T17:00:05Z", "tool_calls": [{"name": "read_file", "args": {"Path": "\"/private/tmp/aa-qa-rel4-repo/README.md\""}}, {"name": "read_file", "args": {"Path": "\"/private/tmp/aa-qa-rel4-repo/calc.py\""}}, {"name": "run_command", "args": {"CommandLine": "\"grep -rn \\\"add\\\" .\"", "WaitMsBeforeAsync": "5000", "toolSummary": "\"Search for add with grep\""}}]}`,
  String.raw`{"step_index": 15, "source": "MODEL", "type": "GENERIC", "status": "DONE", "created_at": "2026-11-28T17:00:09Z", "content": "Created At: 2026-11-28T19:00:09+02:00\nCompleted At: 2026-11-28T19:00:10+02:00\nShowing lines 1-1 of 1\n1: # QA scratch"}`,
  String.raw`{"step_index": 16, "source": "MODEL", "type": "GENERIC", "status": "DONE", "created_at": "2026-11-28T17:00:10Z", "content": "Created At: 2026-11-28T19:00:10+02:00\nCompleted At: 2026-11-28T19:00:10+02:00\nShowing lines 1-2 of 2\n1: def add(a, b):\n2:     return a + b"}`,
  String.raw`{"step_index": 17, "source": "MODEL", "type": "GENERIC", "status": "DONE", "created_at": "2026-11-28T17:00:10Z", "content": "Created At: 2026-11-28T19:00:10+02:00\nCompleted At: 2026-11-28T19:00:10+02:00\nCommand exited with code 0.\n\nCommand output:\n./calc.py:1:def add(a, b):"}`,
  String.raw`{"step_index": 18, "source": "MODEL", "type": "PLANNER_RESPONSE", "status": "DONE", "created_at": "2026-11-28T17:00:10Z", "tool_calls": [{"name": "run_command", "args": {"CommandLine": "\"python3 -c \\\"import time; time.sleep(90)\\\"\"", "NotificationTimeoutSeconds": "120", "WaitMsBeforeAsync": "10000", "toolSummary": "\"Run 90-second Python sleep command\""}}]}`,
  String.raw`{"step_index": 19, "source": "MODEL", "type": "GENERIC", "status": "RUNNING", "created_at": "2026-11-28T17:00:14Z", "content": "Created At: 2026-11-28T19:00:14+02:00\nTool is running as a background task with task id: 17a0b96a-88fa-4d4d-a2d0-5d78f3da9d9c/task-19"}`,
  String.raw`{"step_index": 20, "source": "MODEL", "type": "PLANNER_RESPONSE", "status": "DONE", "created_at": "2026-11-28T17:00:25Z"}`
];
const REAL_AGY_CONVERSATION = "17a0b96a-88fa-4d4d-a2d0-5d78f3da9d9c";

test("an agy turn's steps are named as agy names them, one row per call, from the call, not 'Using tool'", () => {
  const read = geminiTranscriptStepReader(REAL_AGY_CONVERSATION, "/private/tmp/aa-qa-rel4-repo");
  const steps = REAL_AGY_TURN.map((line) => read(line));
  assert.deepEqual(steps[0], [
    { label: "Reading README.md", kind: "tool", itemId: `${REAL_AGY_CONVERSATION}:14:0` },
    { label: "Reading calc.py", kind: "tool", itemId: `${REAL_AGY_CONVERSATION}:14:1` },
    { label: "Running grep -rn \"add\" .", kind: "command", detail: "grep -rn \"add\" .", itemId: `${REAL_AGY_CONVERSATION}:14:2` }
  ]);
  // The executed steps answer those calls: no second row, no "Using tool";
  // the command that ran reads "Ran", as in agy, on its own row.
  assert.deepEqual(steps.slice(1, 3), [[], []]);
  assert.deepEqual(steps[3], [
    { label: "Ran grep -rn \"add\" .", kind: "command", detail: "grep -rn \"add\" .", itemId: `${REAL_AGY_CONVERSATION}:14:2`, status: "completed" }
  ]);
  assert.deepEqual(steps[4], [{
    label: "Running python3 -c \"import time; time.sleep(90)\"",
    kind: "command",
    detail: "python3 -c \"import time; time.sleep(90)\"",
    itemId: `${REAL_AGY_CONVERSATION}:18:0`
  }]);
  // It went to the background: still running until agy says its task ended.
  assert.deepEqual(steps.slice(5), [[], []]);
  const finished = String.raw`{"step_index": 23, "source": "SYSTEM", "type": "SYSTEM_MESSAGE", "status": "DONE", "content": "<SYSTEM_MESSAGE>\n[Message] sender=17a0b96a-88fa-4d4d-a2d0-5d78f3da9d9c/task-19 priority=MESSAGE_PRIORITY_HIGH content=Task id \"17a0b96a-88fa-4d4d-a2d0-5d78f3da9d9c/task-19\" finished with result:\nCommand exited with code 0."}`;
  assert.deepEqual(read(finished), [{
    label: "Ran python3 -c \"import time; time.sleep(90)\"",
    kind: "command",
    detail: "python3 -c \"import time; time.sleep(90)\"",
    itemId: `${REAL_AGY_CONVERSATION}:18:0`,
    status: "completed"
  }]);
  assert.deepEqual(read(finished), [], "once");
});

test("agy's own step list in its transcript is the plan once its executed step ran, never a row; its executed step answers it and not the next call", () => {
  // Real agy 1.5.25 transcript.jsonl lines (2026-12-05): update_steps keeps its arguments as JSON text, its executed step says "OK".
  const read = geminiTranscriptStepReader("p", "/repo");
  const steps = JSON.stringify([{ status: "in_progress", title: "List files" }, { status: "pending", title: "Say done" }]);
  assert.deepEqual(read(JSON.stringify({ step_index: 18, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "update_steps", args: { steps } }, { name: "run_command", args: { CommandLine: "\"ls\"" } }] })), [
    { label: "Running ls", kind: "command", detail: "ls", itemId: "p:18:1" }
  ]);
  assert.deepEqual(read(JSON.stringify({ step_index: 19, type: "GENERIC", status: "DONE", content: "Created At: 2026-12-05T17:57:15+02:00\nCompleted At: 2026-12-05T17:57:15+02:00\nOK" })), [
    { planOp: { replace: [{ text: "List files", status: "in_progress" }, { text: "Say done", status: "pending" }] } }
  ]);
  assert.deepEqual(read(JSON.stringify({ step_index: 20, type: "GENERIC", status: "DONE", content: "Command exited with code 0." })), [
    { label: "Ran ls", kind: "command", detail: "ls", itemId: "p:18:1", status: "completed" }
  ]);
  // A list agy refused changes nothing; one it cannot read is no row either.
  assert.deepEqual(read(JSON.stringify({ step_index: 21, type: "PLANNER_RESPONSE", tool_calls: [{ name: "update_steps", args: { steps } }, { name: "update_steps", args: { steps: "[{" } }] })), []);
  assert.deepEqual(read(JSON.stringify({ step_index: 22, type: "GENERIC", status: "ERROR", error: "invalid steps" })), []);
  assert.deepEqual(read(JSON.stringify({ step_index: 23, type: "GENERIC", status: "DONE", content: "OK" })), []);
});

test("a call agy refused or could not run is marked failed with agy's reason, on its own row", () => {
  // Real agy 1.5 lines (2026-11-21, Default mode in print mode).
  const read = geminiTranscriptStepReader("d", "/private/tmp/agy-mode-check/def");
  read(String.raw`{"step_index": 3, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [{"name": "write_file", "args": {"Content": "\"hi\\n\"", "Overwrite": "true", "Path": "\"/tmp/agy-mode-check/def/a.txt\""}}]}`);
  assert.deepEqual(read(String.raw`{"step_index": 4, "source": "MODEL", "type": "GENERIC", "status": "ERROR", "error": "permission check failed for write_file \"/private/tmp/agy-mode-check/def/a.txt\": user denied permission for write_file", "content": "Encountered error in step execution"}`), [{
    label: "Writing /tmp/agy-mode-check/def/a.txt",
    kind: "file-edit",
    detail: "permission check failed for write_file \"/private/tmp/agy-mode-check/def/a.txt\": user denied permission for write_file",
    itemId: "d:3:0",
    status: "failed"
  }]);
  // A call agy could not parse (agy 1.1 answered it with ERROR_MESSAGE).
  read(JSON.stringify({ step_index: 5, type: "PLANNER_RESPONSE", tool_calls: [{ name: "run_command", args: { CommandLine: "\"ls\"" } }] }));
  assert.deepEqual(read(JSON.stringify({ step_index: 6, type: "ERROR_MESSAGE", status: "DONE", error: "There was a problem parsing the tool call.\nError Message: invalid tool call" })), [{
    label: "Running ls", kind: "command", detail: "ls\nThere was a problem parsing the tool call. Error Message: invalid tool call", itemId: "d:5:0", status: "failed"
  }]);
});

test("agy's other calls and earlier transcripts: their target named, a typed executed step answers its call, a step without a call keeps its type's words", () => {
  const read = geminiTranscriptStepReader("c", "/repo");
  const call = (name: string, args: Record<string, string>) =>
    read(JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name, args }] }))[0] as GeminiTranscriptStep | undefined;
  assert.equal(call("view_file", { AbsolutePath: JSON.stringify("/repo/src/a.ts") })?.label, "Reading src/a.ts");
  // The folder opened through a link: agy may write its real path.
  assert.equal((geminiTranscriptStepReader("l", ["/tmp/repo", "/private/tmp/repo"])(JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [{ name: "read_file", args: { Path: "\"/private/tmp/repo/calc.py\"" } }] }))[0] as GeminiTranscriptStep | undefined)?.label, "Reading calc.py");
  assert.equal(call("list_dir", { DirectoryPath: JSON.stringify("/elsewhere") })?.label, "Listing /elsewhere");
  assert.equal(call("grep_search", { Query: JSON.stringify("audience"), SearchPath: JSON.stringify("/repo") })?.label, "Searching for audience");
  assert.deepEqual(call("write_to_file", { TargetFile: JSON.stringify("/repo/b.txt"), CodeContent: JSON.stringify("HELLO\n") }), { label: "Writing b.txt", kind: "file-edit", itemId: "c:1:0" });
  assert.equal(call("replace_file_content", { TargetFile: JSON.stringify("/repo/c.ts") })?.label, "Editing c.ts");
  assert.equal(call("search_web", { query: JSON.stringify("antigravity cli") })?.label, "Searching the web for antigravity cli");
  assert.equal(call("read_url_content", { Url: JSON.stringify("https://example.com/a") })?.label, "Fetching https://example.com/a");
  assert.deepEqual(call("call_mcp_tool", { Arguments: "{\"title\":\"Hi\"}", ServerName: JSON.stringify("accord_agents"), ToolName: JSON.stringify("app_chat_set_title") }),
    { label: "Calling accord_agents.app_chat_set_title", kind: "tool", detail: "{\"title\":\"Hi\"}", itemId: "c:1:0" });
  assert.equal(call("mcp_accord_agents_app_chat_get_context", { toolSummary: JSON.stringify("Get chat context") })?.label, "Calling accord_agents.app_chat_get_context");
  assert.equal(call("manage_task", { Action: JSON.stringify("list"), toolSummary: JSON.stringify("List background tasks") })?.label, "List background tasks");
  assert.equal(call("schedule", {})?.label, "schedule");

  // agy 1.1 wrote typed executed steps: they answer the call too.
  const older = geminiTranscriptStepReader("o");
  assert.equal(older(JSON.stringify({ step_index: 2, type: "PLANNER_RESPONSE", tool_calls: [{ name: "view_file", args: { AbsolutePath: "\"/a.ts\"" } }] })).length, 1);
  assert.deepEqual(older("{\"step_index\":3,\"type\":\"VIEW_FILE\",\"status\":\"DONE\"}"), []);
  // Its automatic compaction, in its terminal's words.
  assert.deepEqual(older("{\"step_index\":4,\"type\":\"CHECKPOINT\",\"status\":\"DONE\"}").map((step) => "label" in step && step.label), ["Conversation compacted"]);
  // An error is said; it does not answer a call.
  assert.deepEqual(older("{\"step_index\":5,\"type\":\"ERROR_MESSAGE\",\"status\":\"DONE\"}"), [{ label: "Handling a tool error", kind: "tool" }]);
  // A step no call was read for (a resumed turn's first lines) keeps its words.
  const resumed = geminiTranscriptStepReader("r");
  assert.deepEqual(resumed("{\"step_index\":7,\"type\":\"RUN_COMMAND\",\"status\":\"DONE\"}"), [{ label: "Running command", kind: "command" }]);
  assert.deepEqual(resumed("{\"step_index\":9,\"type\":\"SEARCH_WEB\",\"status\":\"DONE\"}"), [{ label: "Using web search", kind: "web" }]);
  assert.deepEqual(resumed("{\"step_index\":11,\"type\":\"MCP_TOOL\",\"status\":\"DONE\"}"), [{ label: "Using app tool", kind: "tool" }]);
  assert.deepEqual(resumed("{\"step_index\":8,\"type\":\"GENERIC\",\"status\":\"DONE\"}"), [{ label: "Using tool", kind: "tool" }]);
  // A new model response forgets calls that got no executed step.
  resumed(JSON.stringify({ step_index: 9, type: "PLANNER_RESPONSE", tool_calls: [{ name: "read_file", args: {} }, { name: "read_file", args: {} }] }));
  resumed(JSON.stringify({ step_index: 10, type: "PLANNER_RESPONSE" }));
  assert.deepEqual(resumed("{\"step_index\":11,\"type\":\"GENERIC\",\"status\":\"DONE\"}"), [{ label: "Using tool", kind: "tool" }]);
  assert.deepEqual(resumed("not json"), []);
  assert.deepEqual(resumed("{\"type\":\"USER_INPUT\"}"), []);
});

test("a running agy turn's rows come from its transcript as it is written: the call's name live, its executed step no second row", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "accordagents-agy-tail-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  });
  const logFile = path.join(home, "run.log");
  const transcript = geminiTranscriptPathForConversation(home, REAL_AGY_CONVERSATION);
  await mkdir(path.dirname(transcript), { recursive: true });
  await writeFile(logFile, `I1128 printmode.go:181] Print mode: conversation=${REAL_AGY_CONVERSATION}, sending message\n`);
  const events: CliAgentOutputEvent[] = [];
  const waitFor = async (count: number) => {
    for (let attempt = 0; attempt < 40 && events.length < count; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const tail = startGeminiRunTail(logFile, undefined, { onOutput: (event) => events.push(event) }, "/private/tmp/aa-qa-rel4-repo");
  t.after(() => tail.stop());
  // The 90 s command's call is written; its executed step is not yet.
  await writeFile(transcript, `${REAL_AGY_TURN.slice(0, 5).join("\n")}\n`);
  await waitFor(5);
  assert.deepEqual(events.map((event) => [event.text.trim(), event.activityKind, event.activityStatus, event.activityItemId]), [
    ["Reading README.md", "tool", "started", `${REAL_AGY_CONVERSATION}:14:0`],
    ["Reading calc.py", "tool", "started", `${REAL_AGY_CONVERSATION}:14:1`],
    ["Running grep -rn \"add\" .", "command", "started", `${REAL_AGY_CONVERSATION}:14:2`],
    // The grep ran: its own row (the same item) reads "Ran".
    ["Ran grep -rn \"add\" .", "command", "completed", `${REAL_AGY_CONVERSATION}:14:2`],
    ["Running python3 -c \"import time; time.sleep(90)\"", "command", "started", `${REAL_AGY_CONVERSATION}:18:0`]
  ]);
  // Its executed step (gone to the background) and the next response add nothing.
  await writeFile(transcript, `${REAL_AGY_TURN.join("\n")}\n`);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(events.length, 5);
  assert.equal(new Set(events.map((event) => event.activityItemId)).size, 4, "four rows, one per call");
});

test("an agy print run has its prompt once its transcript has the run's first step, not when it starts or names its conversation", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "accordagents-agy-sent-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  });
  const logFile = path.join(home, "run.log");
  const transcript = geminiTranscriptPathForConversation(home, REAL_AGY_CONVERSATION);
  await mkdir(path.dirname(transcript), { recursive: true });
  let sent = 0;
  const tail = startGeminiRunTail(logFile, undefined, { onOutput: () => undefined, onPromptSent: () => { sent += 1; } }, "/private/tmp/aa-qa-rel4-repo");
  t.after(() => tail.stop());
  await writeFile(logFile, `I1128 printmode.go:181] Print mode: conversation=${REAL_AGY_CONVERSATION}, sending message\n`);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(sent, 0, "naming its conversation is not having the prompt");
  await writeFile(transcript, `${REAL_AGY_TURN.slice(0, 1).join("\n")}\n`);
  for (let attempt = 0; attempt < 40 && sent === 0; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(sent >= 1);
});

test("geminiTranscriptPathForConversation: points into the Antigravity brain", () => {
  const transcript = geminiTranscriptPathForConversation("/home/user", "abc-123");
  assert.equal(
    transcript,
    path.join("/home/user", ".gemini", "antigravity-cli", "brain", "abc-123", ".system_generated", "logs", "transcript.jsonl")
  );
});

// The sessions view's access in agy's own terms (src/shared/chatAccessModes.ts):
// agy runs in its own mode and nothing skips its confirmations; what the mode
// would ask about, print mode refuses (agy 1.5.14, checked 2026-11-21: Default
// refused write_file, accept-edits wrote in its workspace and refused the
// command, plan refused Bash, and `--mode default` is not a value agy takes).
for (const scenario of [
  { name: "Default", agentMode: "default" as const, workspaceWrite: false, mode: undefined, agentModeSetting: "" },
  { name: "Accept edits", agentMode: "default" as const, workspaceWrite: true, mode: "accept-edits", agentModeSetting: undefined },
  { name: "Auto mode", agentMode: "auto" as const, workspaceWrite: false, mode: "auto", agentModeSetting: undefined },
  { name: "Plan mode", agentMode: "plan" as const, workspaceWrite: false, mode: "plan", agentModeSetting: undefined }
]) {
  test(`buildGeminiExecInvocation: agy ${scenario.name} runs in agy's own mode, never skipping its confirmations`, () => {
    const invocation = buildGeminiExecInvocation({
      participant,
      prompt: "Do work",
      repoPath: "/repo/project",
      kind: "chat",
      options: {
        agentMode: scenario.agentMode,
        permissions: { ...defaultChatAgentPermissions(), workspaceWrite: scenario.workspaceWrite, cliApprovals: true },
        appMcp: { url: "http://127.0.0.1:1/mcp", token: "t", toolNames: ["app_chat_set_title"] },
        userSettings: { readable: true }
      }
    });
    assert.equal(flagValue(invocation.args, "--mode"), scenario.mode);
    assert.equal(invocation.args.includes("--dangerously-skip-permissions"), false, "agy's own confirmations decide");
    assert.equal(invocation.args.includes("--sandbox"), false, "the CLI's own default, not the classic read-only stand-in");
    const settings = JSON.parse(flagValue(invocation.args, "--settings") ?? "{}") as { agentMode?: string; permissions?: { allow?: string[] } };
    assert.equal(settings.agentMode, scenario.agentModeSetting, "agy's Default is its agentMode \"\" (its --mode has no default)");
    assert.ok(settings.permissions?.allow?.some((rule) => rule.includes("app_chat_set_title")), "the app's own tools stay allowed, as print mode cannot ask");
    assert.equal(invocation.stdin, "Do work", "what print mode cannot ask is in its instructions, said once");
  });
}

test("buildGeminiExecInvocation: agy's Skip permissions runs its Default with --dangerously-skip-permissions", () => {
  const invocation = buildGeminiExecInvocation({
    participant, prompt: "Do work", repoPath: "/repo/project", kind: "chat",
    options: {
      agentMode: "full-access",
      permissions: { ...defaultChatAgentPermissions(), cliApprovals: true },
      appMcp: { url: "http://127.0.0.1:1/mcp", token: "t", toolNames: ["app_chat_set_title"] },
      userSettings: { readable: true }
    }
  });
  assert.equal(invocation.args.includes("--dangerously-skip-permissions"), true);
  assert.equal(invocation.args.includes("--mode"), false);
  const settings = JSON.parse(flagValue(invocation.args, "--settings") ?? "{}") as { agentMode?: string; permissions?: unknown };
  assert.equal(settings.agentMode, "", "agy's Default");
  assert.equal(settings.permissions, undefined, "nothing to allow: the flag approves every tool");
  // Nothing is refused, so its instructions say nothing of print mode refusing.
  assert.deepEqual(antigravityAccessLines("/repo/project", "full-access", { ...defaultChatAgentPermissions(), cliApprovals: true }, true), []);
});

test("buildGeminiExecInvocation: the classic controls keep the app's own agy mapping", () => {
  const classic = buildGeminiExecInvocation({
    participant, prompt: "Do work", repoPath: "/repo/project", kind: "chat",
    options: { agentMode: "default", permissions: { ...defaultChatAgentPermissions(), workspaceWrite: true } }
  });
  assert.equal(classic.args.includes("--dangerously-skip-permissions"), true);
  assert.equal(classic.args.includes("--mode"), false);
});

// A small `agy acp`: it opens a session, answers how many pictures came with
// the message, and logs what it was sent.
const FAKE_AGY_ACP = String.raw`
const fs = require("node:fs");
const log = process.argv[2];
let buffer = "";
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    fs.appendFileSync(log, JSON.stringify(message) + "\n");
    if (message.method === "initialize") send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } });
    else if (message.method === "session/new") send({ id: message.id, result: { sessionId: "new-session" } });
    else if (message.method === "session/prompt") {
      const pictures = message.params.prompt.filter((block) => block.type === "image").length;
      send({ method: "session/update", params: { sessionId: message.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: pictures + " picture(s)" } } } });
      send({ id: message.id, result: { stopReason: "end_turn" } });
    }
    else if (message.method) send({ id: message.id, result: {} });
  }
});
`;

test("a member on agy's sign-in gets the message's pictures as ACP image blocks; one on a Gemini API key (print mode) gets their names", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "agy-pictures-test-"));
  try {
    const script = path.join(dir, "agy.js");
    const sentLog = path.join(dir, "sent.jsonl");
    const agy = path.join(dir, "agy");
    await writeFile(script, FAKE_AGY_ACP, "utf8");
    await writeFile(agy, `#!/bin/sh\nexec "${process.execPath}" "${script}" "${sentLog}"\n`, { mode: 0o755 });
    const runner = new CliAgentRunner();
    cliParts(runner).cliRuns.providerExecutableForRun = async () => agy;
    const images = {
      items: [{ mimeType: "image/png", dataBase64: "iVBORw0KGgo=", path: "/data/shot.png" }],
      fallbackText: "Attached pictures (look at them with `app_chat_read_attachment`):\n- shot.png (image/png, 1x1, attachment ID img-1)"
    };

    const overAcp = await runner.run(participant, "What is on it?", undefined, undefined, "chat", undefined, { images });
    assert.equal(overAcp.content, "1 picture(s)", overAcp.error);
    const sent = (await readFile(sentLog, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const blocks = sent.find((message) => message.method === "session/prompt")?.params.prompt;
    assert.deepEqual(blocks.slice(1), [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }]);
    assert.doesNotMatch(blocks[0].text, /Attached pictures/);

    let printed: { prompt: string; options: CliAgentRunOptions } | undefined;
    cliParts(runner).geminiRuns.runGeminiOneShot = async ({ participant: member, prompt, options }: CliRun) => {
      printed = { prompt, options };
      return { participant: member, ok: true, content: "named" };
    };
    const onKey = { ...participant, geminiSettings: { ...GEMINI_API_KEY_SETTINGS } };
    await runner.run(onKey, "What is on it?", undefined, undefined, "chat", undefined, { images, resumeFallbackPrompt: "Again." });
    assert.equal(printed?.prompt, `What is on it?\n\n${images.fallbackText}`);
    assert.equal(printed?.options.resumeFallbackPrompt, `Again.\n\n${images.fallbackText}`);
    assert.equal(printed?.options.images, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
