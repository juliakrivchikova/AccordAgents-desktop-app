import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { compareSnapshots } from "../../../../shared/sessionSnapshot";
import { SESSION_SNAPSHOT_FORMAT, type SessionSnapshot, type SessionSnapshotItem } from "../../../../shared/types";
import { CODEX_TOOL_RESULT_MEMORY_LIMIT_BYTES, CODEX_UNKNOWN_MODEL_TOOL_RESULT_MEMORY_LIMIT_BYTES, codexTranscriptAdapter } from "./codex";
import { codexInjectItems } from "./codexItems";

// Codex 0.177.4 rollouts, written the way step 0 found them
// (docs/design/provider-switch/step0-codex.md) into a temporary CODEX_HOME:
// never the User's ~/.codex. The import test runs the real `codex app-server`
// there, signed out: thread/start and thread/inject_items make no model call.

type Json = Record<string, unknown>;

const THREAD_ID = "01a287e9-988a-7b72-8c3f-eaf3097964e7";
const MODEL = "gpt-6.3-astra";
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const ENCRYPTED_REASONING: Json = { type: "reasoning", id: "rs_01", summary: [], encrypted_content: "gAAAAB-opaque" };

// probes/fixture.json in the snapshot's terms: what any CLI's export of it holds.
const FIXTURE: SessionSnapshotItem[] = [
  { type: "message", role: "user", parts: [{ type: "text", text: "<<<APP 1a2b3c4d>>>\nApp note seen by the member. Marker M-APP-1-Q7X2\n<<<END APP 1a2b3c4d>>>\nPlease look at two files and tell me what is in them. Marker M-USER-1-K9F3" }] },
  { type: "message", role: "assistant", parts: [{ type: "text", text: "I will read both files at once. Marker M-ASSIST-1-W7H2" }] },
  { type: "tool_call", id: "call_alpha_01", name: "Read", arguments: JSON.stringify({ file_path: "/tmp/provider-switch-probe/alpha-M-ARG-1-T5N6.txt" }) },
  { type: "tool_call", id: "call_beta_02", name: "Read", arguments: JSON.stringify({ file_path: "/tmp/provider-switch-probe/beta-M-ARG-2-J8R1.txt" }) },
  { type: "tool_result", callId: "call_beta_02", isError: true, content: [{ type: "text", text: "File does not exist. Marker M-ERR-2-Z3V9" }] },
  { type: "tool_result", callId: "call_alpha_01", content: [{ type: "text", text: "alpha contents line one. Marker M-RESULT-1-C6L4" }] },
  {
    type: "tool_call",
    id: "call_question_03",
    name: "AskUserQuestion",
    arguments: JSON.stringify({ questions: [{ question: "Which file should I open next? Marker M-QUESTION-1-H2B7", header: "Next file", options: [{ label: "gamma", description: "Option marker M-OPTION-1-R3E5" }, { label: "delta", description: "Option marker M-OPTION-2-V8M1" }], multiSelect: false }] })
  },
  { type: "tool_result", callId: "call_question_03", content: [{ type: "text", text: "User answered: delta. Marker M-ANSWER-1-Y5K8" }] },
  { type: "message", role: "assistant", parts: [{ type: "text", text: "alpha has one line; beta is missing; you chose delta. Marker M-ASSIST-2-N1Q6" }] },
  { type: "message", role: "user", parts: [{ type: "text", text: "Here is a picture too. Marker M-USER-2-D4S3" }, { type: "image", mimeType: "image/png", dataBase64: PNG_BASE64 }] },
  { type: "message", role: "assistant", parts: [{ type: "text", text: "It is a solid pink square. Marker M-ASSIST-3-G9U2" }] }
];

/** The fixture as Codex stores it (probes/codex/fixture-items.mjs): Codex keeps no error flag. */
function fixtureAsCodexItems(): Json[] {
  return FIXTURE.map((item): Json => {
    switch (item.type) {
      case "message":
        return {
          type: "message",
          role: item.role,
          content: item.parts.map((part) => part.type === "image"
            ? { type: "input_image", image_url: `data:${part.mimeType};base64,${part.dataBase64}`, detail: "original" }
            : { type: item.role === "assistant" ? "output_text" : "input_text", text: part.text })
        };
      case "tool_call":
        return { type: "function_call", name: item.name, arguments: item.arguments, call_id: item.id };
      case "tool_result":
        return { type: "function_call_output", call_id: item.callId, output: item.content.map((part) => (part.type === "text" ? part.text : "")).join("\n") };
      default:
        throw new Error("the fixture holds no other item");
    }
  });
}

/** The 6 items Codex puts first in every new thread. */
const PREAMBLE: Json[] = [
  { type: "additional_tools", role: "developer", tools: [{ type: "function", name: "exec" }] },
  ...["<permissions instructions>read-only</permissions instructions>", "<collaboration_mode>default</collaboration_mode>", "<skills_instructions>none</skills_instructions>", "Codex instructions"]
    .map((text) => ({ type: "message", role: "developer", content: [{ type: "input_text", text }] })),
  {
    type: "message",
    role: "user",
    content: [
      { type: "input_text", text: "# AGENTS.md instructions for /work\n\n<INSTRUCTIONS>\nBe brief.\n</INSTRUCTIONS>" },
      { type: "input_text", text: "<environment_context>\n  <cwd>/work</cwd>\n</environment_context>" }
    ]
  }
];

const line = (type: string, payload: unknown, metadata?: Json): Json => ({ timestamp: "2026-12-18T00:00:00.000Z", type, payload, ...(metadata ? { metadata } : {}) });
const responseLines = (items: Json[]): Json[] => items.map((item) => line("response_item", item));
const sessionStart = (): Json[] => [
  line("session_meta", { id: THREAD_ID, cwd: "/work", cli_version: "0.177.4", model_provider: "openai" }),
  ...responseLines(PREAMBLE),
  line("turn_context", { cwd: "/work", model: MODEL })
];

interface CodexHome {
  root: string;
  home: string;
  env: NodeJS.ProcessEnv;
}

async function codexHomeWith(t: test.TestContext, options: { catalog?: boolean } = {}): Promise<CodexHome> {
  const root = await mkdtemp(path.join(tmpdir(), "codex-transcript-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "codex-home");
  await mkdir(path.join(root, "home"), { recursive: true });
  await mkdir(home, { recursive: true });
  if (options.catalog !== false) {
    await writeFile(path.join(home, "models_cache.json"), JSON.stringify({ models: [{ slug: MODEL, truncation_policy: { mode: "tokens", limit: 10_000 } }] }));
  }
  return { root, home, env: { PATH: process.env.PATH, HOME: path.join(root, "home"), CODEX_HOME: home } };
}

async function writeRollout(codex: CodexHome, lines: Json[], options: { compressed?: boolean } = {}): Promise<string> {
  const dir = path.join(codex.home, "sessions", "2026", "12", "18");
  await mkdir(dir, { recursive: true });
  const text = `${lines.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
  const file = path.join(dir, `rollout-2026-12-18T00-00-00-${THREAD_ID}.jsonl${options.compressed ? ".zst" : ""}`);
  const compress = (zlib as unknown as { zstdCompressSync?: (data: Buffer) => Buffer }).zstdCompressSync;
  await writeFile(file, options.compressed && compress ? compress(Buffer.from(text)) : text);
  return file;
}

async function exported(codex: CodexHome) {
  return codexTranscriptAdapter.exportSession({ sessionId: THREAD_ID, cwd: "/work", env: codex.env, cliVersion: "0.177.4" });
}

async function blockOf(codex: CodexHome): Promise<string | undefined> {
  const result = await exported(codex);
  return result.ok ? undefined : result.block.code;
}

test("export: the fixture as Codex holds it, without Codex's preamble, its own reasoning kept as written", async (t) => {
  const codex = await codexHomeWith(t);
  const items = fixtureAsCodexItems();
  await writeRollout(codex, [
    ...sessionStart(),
    ...responseLines([items[0], ENCRYPTED_REASONING, { type: "configuration_update", reasoning: { effort: "low" } }, ...items.slice(1)])
  ]);
  const result = await exported(codex);
  assert.ok(result.ok);
  assert.deepEqual(result.snapshot.source, { kind: "codex-cli", sessionId: THREAD_ID, model: MODEL, cliVersion: "0.177.4" });
  const expected: SessionSnapshotItem[] = [
    FIXTURE[0],
    { type: "reasoning", provider: "codex-cli", native: ENCRYPTED_REASONING },
    ...FIXTURE.slice(1).map((item) => (item.type === "tool_result" ? { type: item.type, callId: item.callId, content: item.content } : item))
  ];
  assert.deepEqual(result.snapshot.items, expected);
  const fixture: SessionSnapshot = { format: SESSION_SNAPSHOT_FORMAT, source: { kind: "claude-code", sessionId: "fixture" }, items: FIXTURE };
  assert.equal(compareSnapshots(fixture, { ...result.snapshot, items: result.snapshot.items.filter((item) => item.type !== "reasoning") }, { resultErrorFlag: true }), undefined);
});

test("export: a cold rollout compressed with zstd reads the same", async (t) => {
  if (!(zlib as unknown as { zstdCompressSync?: unknown }).zstdCompressSync) {
    t.skip("this Node.js has no zstd");
    return;
  }
  const codex = await codexHomeWith(t);
  await writeRollout(codex, [...sessionStart(), ...responseLines(fixtureAsCodexItems())], { compressed: true });
  const result = await exported(codex);
  assert.ok(result.ok);
  assert.equal(result.snapshot.items.length, FIXTURE.length);
});

test("export: a native freeform call and its parts result, empty texts, a context update and an interrupted turn's note", async (t) => {
  const codex = await codexHomeWith(t);
  await writeRollout(codex, [
    ...sessionStart(),
    ...responseLines([
      { type: "message", role: "user", content: [{ type: "input_text", text: "Run it. M-1" }, { type: "input_text", text: "" }] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "" }] },
      { type: "custom_tool_call", call_id: "call_x", name: "exec", namespace: "tools", input: "console.log(1)" },
      { type: "custom_tool_call_output", call_id: "call_x", output: [{ type: "input_text", text: "1" }, { type: "input_text", text: "" }, { type: "input_image", image_url: `data:image/png;base64,${PNG_BASE64}` }] },
      { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>\n  <cwd>/other</cwd>\n</environment_context>" }] },
      { type: "message", role: "user", content: [{ type: "input_text", text: "<turn_aborted>The user interrupted.</turn_aborted>" }] }
    ])
  ]);
  const result = await exported(codex);
  assert.ok(result.ok);
  assert.deepEqual(result.snapshot.items, [
    { type: "message", role: "user", parts: [{ type: "text", text: "Run it. M-1" }] },
    { type: "tool_call", id: "call_x", name: "tools.exec", arguments: "console.log(1)" },
    { type: "tool_result", callId: "call_x", content: [{ type: "text", text: "1" }, { type: "image", mimeType: "image/png", dataBase64: PNG_BASE64 }] },
    { type: "message", role: "user", parts: [{ type: "text", text: "<turn_aborted>The user interrupted.</turn_aborted>" }] }
  ]);
});

test("export: after a compaction, its replacement history and what came after it", async (t) => {
  const codex = await codexHomeWith(t);
  const kept = { type: "message", role: "user", content: [{ type: "input_text", text: "Kept by the compaction. M-KEPT" }] };
  await writeRollout(codex, [
    ...sessionStart(),
    ...responseLines([{ type: "message", role: "user", content: [{ type: "input_text", text: "Pushed out. M-OUT" }] }]),
    line("compacted", { message: "", replacement_history: [...PREAMBLE, { item: kept, metadata: { history_sequence: 1 } }] }),
    ...responseLines([{ type: "message", role: "assistant", content: [{ type: "output_text", text: "After it. M-AFTER" }] }])
  ]);
  const result = await exported(codex);
  assert.ok(result.ok);
  assert.deepEqual(result.snapshot.items, [
    { type: "message", role: "user", parts: [{ type: "text", text: "Kept by the compaction. M-KEPT" }] },
    { type: "message", role: "assistant", parts: [{ type: "text", text: "After it. M-AFTER" }] }
  ]);
});

test("export: an encrypted compaction blocks, whether in the replacement history or inherited", async (t) => {
  const codex = await codexHomeWith(t);
  const compaction = { type: "compaction", encrypted_content: "gAAAAB-opaque" };
  await writeRollout(codex, [...sessionStart(), line("compacted", { message: "", replacement_history: [...PREAMBLE, compaction] })]);
  assert.equal(await blockOf(codex), "compaction-encrypted");
  await writeRollout(codex, [...sessionStart(), ...responseLines([compaction])]);
  assert.equal(await blockOf(codex), "compaction-encrypted");
  await writeRollout(codex, [...sessionStart(), line("compacted", { message: "Summary." })]);
  assert.equal(await blockOf(codex), "unsupported-item");
});

test("export: a result Codex holds cut short blocks, by the model's budget or the one Codex stored", async (t) => {
  const call = { type: "function_call", name: "Read", arguments: "{}", call_id: "call_big" };
  const output = (text: unknown, metadata?: Json): Json[] => [...sessionStart(), ...responseLines([call]), line("response_item", { type: "function_call_output", call_id: "call_big", output: text }, metadata)];
  const codex = await codexHomeWith(t);

  await writeRollout(codex, output("x".repeat(CODEX_TOOL_RESULT_MEMORY_LIMIT_BYTES)));
  assert.equal(await blockOf(codex), undefined);
  await writeRollout(codex, output("x".repeat(CODEX_TOOL_RESULT_MEMORY_LIMIT_BYTES + 1)));
  assert.equal(await blockOf(codex), "truncated-result");
  await writeRollout(codex, output("é".repeat(CODEX_TOOL_RESULT_MEMORY_LIMIT_BYTES / 2 + 1)));
  assert.equal(await blockOf(codex), "truncated-result", "the budget is in UTF-8 bytes");
  await writeRollout(codex, output("x".repeat(4_001), { fallback_token_limit_override: 1_000 }));
  assert.equal(await blockOf(codex), "truncated-result", "the limit Codex stored with the result wins");
  const parts = [{ type: "input_text", text: "x".repeat(24_000) }, { type: "input_text", text: "y".repeat(24_001) }];
  await writeRollout(codex, output(parts));
  assert.equal(await blockOf(codex), "truncated-result", "parts spend one budget");

  const unknownModel = await codexHomeWith(t, { catalog: false });
  await writeRollout(unknownModel, output("x".repeat(CODEX_UNKNOWN_MODEL_TOOL_RESULT_MEMORY_LIMIT_BYTES)));
  assert.equal(await blockOf(unknownModel), undefined);
  await writeRollout(unknownModel, output("x".repeat(CODEX_UNKNOWN_MODEL_TOOL_RESULT_MEMORY_LIMIT_BYTES + 1)));
  assert.equal(await blockOf(unknownModel), "truncated-result", "a model Codex does not know gets its fallback budget");

  await writeFile(path.join(codex.home, "config.toml"), "[profiles.small]\ntool_output_token_limit = 1_000\n");
  await writeRollout(codex, output("x".repeat(4_801)));
  assert.equal(await blockOf(codex), "truncated-result", "a stricter configured limit counts");
});

test("export: what this switch does not know stops an export nobody chose for", async (t) => {
  const codex = await codexHomeWith(t);
  const user = { type: "message", role: "user", content: [{ type: "input_text", text: "Hi" }] };
  const cases: Array<[string, Json[], string]> = [
    ["an unknown item", [...sessionStart(), ...responseLines([{ type: "brand_new_item" }])], "unsupported-item"],
    ["an unknown record", [...sessionStart(), line("brand_new_record", {})], "unsupported-item"],
    ["a rollback", [...sessionStart(), ...responseLines([user]), line("event_msg", { type: "thread_rolled_back", num_turns: 1 })], "unsupported-item"],
    ["a web search", [...sessionStart(), ...responseLines([{ type: "web_search_call", status: "completed", action: { type: "search", query: "q" } }])], "unsupported-item"],
    ["a call without its result", [...sessionStart(), ...responseLines([{ type: "function_call", name: "Read", arguments: "{}", call_id: "call_open" }])], "unsupported-item"],
    ["a remote picture", [...sessionStart(), ...responseLines([{ type: "message", role: "user", content: [{ type: "input_image", image_url: "https://example.com/a.png" }] }])], "unsupported-item"]
  ];
  for (const [name, lines, code] of cases) {
    await writeRollout(codex, lines);
    assert.equal(await blockOf(codex), code, name);
  }
});

test("export: a kind the app does not know never stops the User's switch: it goes as text or is left out, counted, and named for its makers", async (t) => {
  const codex = await codexHomeWith(t);
  await writeRollout(codex, [
    ...sessionStart(),
    ...responseLines([
      { type: "message", role: "user", content: [{ type: "input_text", text: "Hi" }, { type: "input_sound", sound_id: "s1", words: "la la" }, { type: "input_image", image_url: "https://example.com/a.png" }] },
      { type: "brand_new_item", id: "b1", text: "From an item.", encrypted_content: "x".repeat(300) },
      { type: "function_call", name: "Read", arguments: "{}", call_id: "call_open" },
      { type: "function_call", name: "Read", arguments: "{}", call_id: "call_1" },
      { type: "function_call_output", call_id: "call_1", output: "one" },
      { type: "function_call", name: "Read", arguments: "{}", call_id: "call_2" },
      { type: "function_call_output", call_id: "call_2", output: "two" },
      { type: "image_generation_call", id: "ig_1", status: "completed", revised_prompt: "a cat", result: "iVBORw0KGgo=" }
    ]),
    line("brand_new_record", { message: "From a line." }),
    ...responseLines([{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }, { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=" }] }])
  ]);
  const base = { sessionId: THREAD_ID, cwd: "/work", env: codex.env, cliVersion: "9.9.9" };
  const mark = "[Moved from Codex, not word for word]";
  const what = (kind: string) => `${mark} Codex keeps something here of a kind this app does not know (${kind})`;
  const message = (...texts: string[]): SessionSnapshotItem => ({ type: "message", role: "user", parts: texts.map((text) => ({ type: "text", text })) });
  const call = (id: string): SessionSnapshotItem => ({ type: "tool_call", id, name: "Read", arguments: "{}" });
  const result = (callId: string, ...texts: string[]): SessionSnapshotItem => ({ type: "tool_result", callId, content: texts.map((text) => ({ type: "text", text })) });
  const reply: SessionSnapshotItem = { type: "message", role: "assistant", parts: [{ type: "text", text: "Done." }] };
  const asText = await codexTranscriptAdapter.exportSession({ ...base, inserts: "text" });
  const dropped = await codexTranscriptAdapter.exportSession({ ...base, inserts: "drop" });
  if (!asText.ok || !dropped.ok) assert.fail("blocked");
  assert.deepEqual(asText.snapshot.items, [
    message("Hi", `${what("part input_sound")}:\n{"words":"la la"}`, `${mark} An attachment (input_image) was here; it could not move:\n{"image_url":"https://example.com/a.png"}`),
    message(`${what("item brand_new_item")}:\n{"text":"From an item.","encrypted_content":"[300 characters of data]"}`),
    call("call_open"), call("call_1"), result("call_1", "one"),
    result("call_open", `${mark} This call has no result in Codex's record: it was stopped, or its result was not kept.`),
    call("call_2"), result("call_2", "two"),
    { type: "message", role: "user", parts: [{ type: "text", text: `${mark} A picture Codex made:\na cat` }, { type: "image", mimeType: "image/png", dataBase64: "iVBORw0KGgo=" }] },
    message(`${what("record brand_new_record")}:\nFrom a line.`),
    reply,
    { type: "message", role: "user", parts: [{ type: "text", text: `${mark} A picture Codex's record holds here, not sent by the user.` }, { type: "image", mimeType: "image/png", dataBase64: "iVBORw0KGgo=" }] }
  ]);
  assert.deepEqual(dropped.snapshot.items, [
    message("Hi"), call("call_open"), call("call_1"), result("call_1", "one"), result("call_open"), call("call_2"), result("call_2", "two"), reply
  ]);
  for (const result of [asText, dropped]) {
    assert.deepEqual([result.inserts?.counts, result.inserts?.approximate], [{ note: 6, attachment: 1 }, ["attachment", "note"]]);
    const kinds = ["part.input_sound", "item.brand_new_item", "record.brand_new_record"];
    assert.deepEqual(result.unknownKinds, kinds.map((kind) => ({ kind, cliVersion: "0.177.4" })));
  }
});

test("export: Codex's own inserts go as what its record keeps, marked where that is less than its model got, or are left out; counted either way", async (t) => {
  const codex = await codexHomeWith(t);
  const user = { type: "message", role: "user", content: [{ type: "input_text", text: "Look it up" }] };
  const reply = { type: "message", role: "assistant", content: [{ type: "output_text", text: "Found it" }] };
  const answer = "Message Type: FINAL_ANSWER\nTask name: /root\nSender: /root/check\nPayload:\nAll green.";
  const task = "Message Type: NEW_TASK\nTask name: /root/check\nSender: /root\nPayload:\n";
  await writeRollout(codex, [...sessionStart(), ...responseLines([
    user,
    { type: "web_search_call", id: "ws_1", status: "completed", action: { type: "search", query: "q" } },
    { type: "tool_search_call", call_id: "ts_1", arguments: { query: "x" } },
    { type: "tool_search_output", call_id: "ts_1", tools: [{ type: "namespace", name: "mcp__x", tools: [{ type: "function", name: "y" }] }] },
    { type: "agent_message", author: "/root", recipient: "/root/check", content: [{ type: "input_text", text: task }, { type: "encrypted_content", encrypted_content: "opaque" }] },
    { type: "agent_message", author: "/root/check", recipient: "/root", content: [{ type: "input_text", text: answer }] },
    reply
  ])]);
  const base = { sessionId: THREAD_ID, cwd: "/work", env: codex.env, cliVersion: "0.177.4" };
  const strict = await codexTranscriptAdapter.exportSession(base);
  assert.equal(strict.ok ? undefined : strict.block.code, "unsupported-item");
  const asText = await codexTranscriptAdapter.exportSession({ ...base, inserts: "text" });
  if (!asText.ok) assert.fail(asText.block.code);
  const marked = "[Moved from Codex, not word for word]";
  assert.deepEqual(asText.snapshot.items, [
    { type: "message", role: "user", parts: [{ type: "text", text: "Look it up" }] },
    { type: "tool_call", id: "ws_1", name: "web_search", arguments: JSON.stringify({ type: "search", query: "q" }) },
    { type: "tool_result", callId: "ws_1", content: [{ type: "text", text: `${marked} Searched the web for: q. Codex did not keep what it returned.` }] },
    { type: "tool_call", id: "ts_1", name: "tool_search", arguments: JSON.stringify({ query: "x" }) },
    { type: "tool_result", callId: "ts_1", content: [{ type: "text", text: "Tools it loaded (names only): mcp__x.y." }] },
    { type: "message", role: "user", parts: [{ type: "text", text: `[A message between Codex's agents, from /root to /root/check]\n${task}\n${marked} Codex encrypted the rest of this message; it is not here.` }] },
    { type: "message", role: "user", parts: [{ type: "text", text: `[A message between Codex's agents, from /root/check to /root]\n${answer}` }] },
    { type: "message", role: "assistant", parts: [{ type: "text", text: "Found it" }] }
  ]);
  const dropped = await codexTranscriptAdapter.exportSession({ ...base, inserts: "drop" });
  if (!dropped.ok) assert.fail(dropped.block.code);
  assert.deepEqual(dropped.snapshot.items, [
    { type: "message", role: "user", parts: [{ type: "text", text: "Look it up" }] },
    { type: "message", role: "assistant", parts: [{ type: "text", text: "Found it" }] }
  ]);
  assert.deepEqual(dropped.inserts?.counts, { "web-search": 1, "loaded-tool": 1, "agent-message": 2 });
  assert.deepEqual(dropped.inserts?.approximate, ["agent-message", "web-search"], "a plain agent message and the tools' names are word for word");
  assert.equal(asText.inserts?.fingerprint, dropped.inserts?.fingerprint);
  assert.match(dropped.inserts?.fingerprint ?? "", /^[0-9a-f]{32}$/);
});

test("export: a missing or unreadable rollout blocks", async (t) => {
  const codex = await codexHomeWith(t);
  assert.equal(await blockOf(codex), "session-missing");
  const file = await writeRollout(codex, sessionStart());
  await writeFile(file, "{\"type\":\"session_meta\"\n");
  assert.equal(await blockOf(codex), "unreadable");
});

test("import items: calls by their arguments' kind, results of the same kind, ids kept linked", () => {
  const items = codexInjectItems([
    { type: "tool_call", id: "toolu_1", name: "Read", arguments: "{\"file_path\":\"/a\"}" },
    { type: "tool_result", callId: "toolu_1", content: [] },
    { type: "tool_call", id: "call_x", name: "exec", arguments: "console.log(1)" },
    { type: "tool_result", callId: "call_x", content: [{ type: "text", text: "1" }, { type: "image", mimeType: "image/png", dataBase64: PNG_BASE64 }] },
    { type: "tool_call", id: "toolu_1", name: "Read", arguments: "{}" },
    { type: "tool_result", callId: "toolu_1", isError: true, content: [{ type: "text", text: "failed" }] },
    { type: "reasoning", provider: "codex-cli", native: ENCRYPTED_REASONING }
  ]);
  assert.deepEqual(items, [
    { type: "function_call", call_id: "toolu_1", name: "Read", arguments: "{\"file_path\":\"/a\"}" },
    { type: "function_call_output", call_id: "toolu_1", output: "" },
    { type: "custom_tool_call", call_id: "call_x", name: "exec", input: "console.log(1)" },
    { type: "custom_tool_call_output", call_id: "call_x", output: [{ type: "input_text", text: "1" }, { type: "input_image", image_url: `data:image/png;base64,${PNG_BASE64}` }] },
    { type: "function_call", call_id: "toolu_1-2", name: "Read", arguments: "{}" },
    { type: "function_call_output", call_id: "toolu_1-2", output: "failed" },
    ENCRYPTED_REASONING
  ]);
});

test("import items: what Codex would change or could not carry is refused", () => {
  const call: SessionSnapshotItem = { type: "tool_call", id: "c", name: "Read", arguments: "{}" };
  const refused: Array<[string, SessionSnapshotItem[]]> = [
    ["a result without its call", [{ type: "tool_result", callId: "c", content: [] }]],
    ["a call without its result", [call]],
    ["another provider's reasoning", [{ type: "reasoning", provider: "claude-code", native: { type: "thinking" } }]],
    ["Codex reasoning without encrypted content", [{ type: "reasoning", provider: "codex-cli", native: { type: "reasoning", summary: [], content: [{ type: "reasoning_text", text: "t" }] } }]],
    ["a picture in an assistant message", [{ type: "message", role: "assistant", parts: [{ type: "image", mimeType: "image/png", dataBase64: PNG_BASE64 }] }]]
  ];
  for (const [name, items] of refused) {
    assert.throws(() => codexInjectItems(items), Error, name);
  }
});

const codexAvailable = spawnSync("codex", ["--version"], { encoding: "utf8" });

test("import: the real codex app-server takes the fixture into a new thread with no turn; discard removes it", {
  skip: codexAvailable.status === 0 ? false : "codex is not installed",
  timeout: 180_000
}, async (t) => {
  const codex = await codexHomeWith(t, { catalog: false });
  const cwd = path.join(codex.root, "work");
  await mkdir(cwd, { recursive: true });
  const snapshot: SessionSnapshot = { format: SESSION_SNAPSHOT_FORMAT, source: { kind: "claude-code", sessionId: "fixture" }, items: FIXTURE };

  const { sessionId } = await codexTranscriptAdapter.importSession({ snapshot, cwd, env: codex.env });
  const readBack = await codexTranscriptAdapter.exportSession({ sessionId, cwd, env: codex.env });
  assert.ok(readBack.ok, readBack.ok ? "" : readBack.block.code);
  assert.equal(compareSnapshots(snapshot, readBack.snapshot, { resultErrorFlag: true }), undefined);
  const sessionFiles = await readdir(path.join(codex.home, "sessions"), { recursive: true });
  assert.ok(sessionFiles.some((name) => String(name).includes(sessionId)));

  await codexTranscriptAdapter.discardSession({ sessionId, cwd, env: codex.env });
  assert.equal((await codexTranscriptAdapter.exportSession({ sessionId, cwd, env: codex.env })).ok, false);
  await codexTranscriptAdapter.discardSession({ sessionId, cwd, env: codex.env });
});
