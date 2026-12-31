import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { compareSnapshots, snapshotForTarget } from "../../../../shared/sessionSnapshot";
import { SESSION_SNAPSHOT_FORMAT, type SessionExportResult, type SessionSnapshot, type SessionSnapshotItem, type SessionSnapshotPart } from "../../../../shared/types";
import { fixtureItems, fixturePart, movePictures, PICTURES_BETWEEN_TEXTS } from "./fixture.test-helpers";
import { GROK_MAX_REQUEST_BYTES, grokCwdFolder, grokDropsPictures, grokTranscriptAdapter } from "./grok";

interface Place {
  env: NodeJS.ProcessEnv;
  home: string;
  cwd: string;
}

async function inTempGrokHome(run: (place: Place) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "aa-grok-transcript-"));
  const home = path.join(root, "grok-home");
  assert.notEqual(home, path.join(homedir(), ".grok"));
  try {
    await run({ env: { GROK_HOME: home, HOME: root }, home, cwd: path.join(root, "project (one)") });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function sessionFolder(place: Place, sessionId: string): string {
  return path.join(place.home, "sessions", grokCwdFolder(place.cwd), sessionId);
}

async function writeSession(place: Place, sessionId: string, entries: unknown[], summary: Record<string, unknown> = { chat_format_version: 1, current_model_id: "grok-4.7" }): Promise<string> {
  const folder = sessionFolder(place, sessionId);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "chat_history.jsonl"), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  await writeFile(path.join(folder, "summary.json"), JSON.stringify(summary));
  return folder;
}

function exported(result: SessionExportResult): SessionSnapshot {
  if (!result.ok) assert.fail(`export blocked: ${result.block.code}`);
  return result.snapshot;
}

async function historyLines(folder: string): Promise<Array<Record<string, unknown>>> {
  return (await readFile(path.join(folder, "chat_history.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** The step-0 fixture as a Grok member's snapshot: its reasoning is one Grok
 *  wrote (encrypted), so it must come back unchanged. */
async function fixtureSnapshot(): Promise<SessionSnapshot> {
  const items: SessionSnapshotItem[] = [];
  for (const item of await fixtureItems()) {
    if (item.type === "message") items.push({ type: "message", role: item.role ?? "user", parts: await Promise.all((item.parts ?? []).map(fixturePart)) });
    if (item.type === "reasoning") {
      const native = { type: "reasoning", id: "rs_fixture_1", summary: [{ type: "summary_text", text: item.text }], encrypted_content: "ENC-M-REASON-1-OPAQUE", status: "completed" };
      items.push({ type: "reasoning", provider: "grok-cli", native });
    }
    if (item.type === "tool_call") items.push({ type: "tool_call", id: item.id ?? "", name: item.name ?? "", arguments: JSON.stringify(item.arguments) });
    if (item.type === "tool_result") {
      const content = await Promise.all((item.content ?? []).map(fixturePart));
      items.push({ type: "tool_result", callId: item.callId ?? "", ...(item.isError ? { isError: true as const } : {}), content });
    }
  }
  return { format: SESSION_SNAPSHOT_FORMAT, source: { kind: "claude-code", sessionId: "fixture" }, items };
}

test("the step-0 fixture written as a Grok session reads back item for item, call ids linked", async () => {
  await inTempGrokHome(async (place) => {
    const snapshot = await fixtureSnapshot();
    const foreignReasoning: SessionSnapshotItem = { type: "reasoning", provider: "claude-code", native: { thinking: "x", signature: "s" } };
    const given = snapshotForTarget({ ...snapshot, items: [foreignReasoning, ...snapshot.items] }, "grok-cli");
    const { sessionId } = await grokTranscriptAdapter.importSession({ snapshot: given, cwd: place.cwd, env: place.env, model: "grok-4.7-build-fast" });
    assert.match(sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    const folder = sessionFolder(place, sessionId);
    assert.ok(grokCwdFolder(place.cwd).endsWith("project%20%28one%29"), "Python's quote(cwd, safe='') as Grok names the folder");
    assert.equal(await readFile(path.join(folder, "updates.jsonl"), "utf8"), "");
    const summary = JSON.parse(await readFile(path.join(folder, "summary.json"), "utf8")) as Record<string, unknown>;
    assert.deepEqual([summary.info, summary.chat_format_version, summary.current_model_id, summary.num_chat_messages, summary.grok_home], [{ id: sessionId, cwd: place.cwd }, 1, "grok-4.7-build-fast", 10, place.home]);

    const lines = await historyLines(folder);
    assert.deepEqual(lines.map((line) => line.type), ["user", "reasoning", "assistant", "tool_result", "tool_result", "assistant", "tool_result", "assistant", "user", "assistant"], "the entries grok_session.py import writes");
    assert.deepEqual((lines[2].tool_calls as Array<{ id: string }>).map((call) => call.id), ["call_alpha_01", "call_beta_02"], "parallel calls in the assistant entry before them");
    assert.deepEqual([lines[3].tool_call_id, lines[4].tool_call_id, lines[5].content, lines[8].prompt_index], ["call_beta_02", "call_alpha_01", "", 1]);
    const reasoning = snapshot.items[1];
    assert.ok(reasoning.type === "reasoning");
    assert.deepEqual(lines[1], reasoning.native, "Grok's own reasoning goes back as it was");
    assert.ok(!lines.some((line) => line.type === "system"), "Grok writes its own system prompt on resume");

    const first = exported(await grokTranscriptAdapter.exportSession({ sessionId, cwd: place.cwd, env: place.env, cliVersion: "1.0.112" }));
    assert.deepEqual(first.source, { kind: "grok-cli", sessionId, model: "grok-4.7-build-fast", cliVersion: "1.0.112" });
    assert.equal(compareSnapshots(given, first, { resultErrorFlag: true }), undefined);
    assert.deepEqual(compareSnapshots(given, first), { index: 5, what: "tool_result-differs" }, "Grok keeps no error flag: only it differs");
    assert.deepEqual(first.items.filter((item) => item.type === "tool_call").map((item) => item.type === "tool_call" && item.id), ["call_alpha_01", "call_beta_02", "call_question_03"]);
    assert.deepEqual(first.items[1], given.items[1]);

    const resumed = [{ type: "system", content: "Grok's own system prompt, made again on resume" }, ...lines,
      { type: "user", content: [{ type: "text", text: "<user_query>\nProbe marker C-USER-1-Q1W2.\n</user_query>" }], prompt_index: 2 },
      { type: "assistant", content: "OK. Marker C-ASSIST-1-E4R5", model_id: "grok-4.7" }];
    await writeFile(path.join(folder, "chat_history.jsonl"), resumed.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
    const second = exported(await grokTranscriptAdapter.exportSession({ sessionId, cwd: place.cwd, env: place.env }));
    assert.deepEqual(second.items.slice(0, first.items.length), first.items, "a turn after resume adds to the end; the system prompt is never part of it");
    assert.equal(second.items.length, first.items.length + 2);
  });
});

test("after Grok's /compact the export is what the rewritten history holds, its summary marked", async () => {
  await inTempGrokHome(async (place) => {
    const picture = "iVBORw0KGgo=";
    const nativeReasoning = { type: "reasoning", id: "rs_n_1", summary: [], encrypted_content: "ENC-N-REASON-2-OPAQUE", status: "completed" };
    const folder = await writeSession(place, "0f4f7a52-3a39-4c1e-9b1b-5d6f0c1c2a11", [
      { type: "system", content: "Grok's system prompt" },
      { type: "user", content: [{ type: "text", text: "<user_info>\nOS: darwin\n</user_info>" }], synthetic_reason: "compaction_meta" },
      { type: "user", content: [{ type: "text", text: "<image_files>\n/tmp/a.png\n</image_files>" }, { type: "image", url: `data:image/png;base64,${picture}` }, { type: "text", text: "<user_query>\nN-USER-2-D9S4\n</user_query>" }], prompt_index: 1, prior_turn_interrupt: false },
      { type: "user", content: [{ type: "text", text: "This session is being continued from a previous conversation. N-SUMMARY-1-Z8K3" }], synthetic_reason: "compaction_meta" },
      { type: "user", content: [{ type: "text", text: "<system_reminder>skills</system_reminder>" }], synthetic_reason: "system_reminder" },
      { type: "user", content: [{ type: "text", text: "<user_query>\nN-USER-3-P3L7\n</user_query>" }], prompt_index: 2 },
      nativeReasoning,
      { type: "assistant", content: "", tool_calls: [{ id: "call_a", name: "read_file", arguments: "{\"target_file\": \"alpha.txt\"}" }, { id: "call_b", name: "read_file", arguments: "{}" }], model_id: "grok-4.7" },
      { type: "tool_result", tool_call_id: "call_b", content: "Error: beta.txt does not exist" },
      { type: "tool_result", tool_call_id: "call_a", content: "alpha" },
      { type: "assistant", content: "OK. N-ASSIST-4-T1T1", model_id: "grok-4.7" }
    ]);
    await mkdir(path.join(folder, "compaction_requests"));
    await writeFile(path.join(folder, "compaction_requests", "c1.json"), JSON.stringify({ chat_history: [{ type: "user", content: [{ type: "text", text: "N-USER-1-K2F8 pushed out" }] }] }));
    await mkdir(path.join(folder, "compaction_checkpoints"));
    await writeFile(path.join(folder, "compaction_checkpoints", "c1.json"), JSON.stringify({ prompt_index_at_compaction: 1 }));

    const snapshot = exported(await grokTranscriptAdapter.exportSession({ sessionId: path.basename(folder), cwd: place.cwd, env: place.env }));
    const user = (text: string, extra: Partial<{ compactionSummary: true }> = {}): SessionSnapshotItem => ({ type: "message", role: "user", parts: [{ type: "text", text }], ...extra });
    assert.deepEqual(snapshot.items, [
      user("<user_info>\nOS: darwin\n</user_info>"),
      { type: "message", role: "user", parts: [{ type: "text", text: "<image_files>\n/tmp/a.png\n</image_files>" }, { type: "image", mimeType: "image/png", dataBase64: picture }, { type: "text", text: "<user_query>\nN-USER-2-D9S4\n</user_query>" }] },
      user("This session is being continued from a previous conversation. N-SUMMARY-1-Z8K3", { compactionSummary: true }),
      user("<system_reminder>skills</system_reminder>"),
      user("<user_query>\nN-USER-3-P3L7\n</user_query>"),
      { type: "reasoning", provider: "grok-cli", native: nativeReasoning },
      { type: "tool_call", id: "call_a", name: "read_file", arguments: "{\"target_file\": \"alpha.txt\"}" },
      { type: "tool_call", id: "call_b", name: "read_file", arguments: "{}" },
      { type: "tool_result", callId: "call_b", content: [{ type: "text", text: "Error: beta.txt does not exist" }] },
      { type: "tool_result", callId: "call_a", content: [{ type: "text", text: "alpha" }] },
      { type: "message", role: "assistant", parts: [{ type: "text", text: "OK. N-ASSIST-4-T1T1" }] }
    ]);
    assert.ok(!JSON.stringify(snapshot).includes("N-USER-1-K2F8"), "what the compaction pushed out is not carried");
    assert.equal(snapshot.source.model, "grok-4.7");

    const { sessionId } = await grokTranscriptAdapter.importSession({ snapshot, cwd: place.cwd, env: place.env });
    const back = await historyLines(sessionFolder(place, sessionId));
    assert.equal(back[2].synthetic_reason, "compaction_meta", "the summary is written as Grok writes its own");
    assert.equal(compareSnapshots(snapshot, exported(await grokTranscriptAdapter.exportSession({ sessionId, cwd: place.cwd, env: place.env }))), undefined);
  });
});

test("a kind the app does not know never stops the User's switch: it goes as text or is left out, counted, and named for its makers", async () => {
  await inTempGrokHome(async (place) => {
    const sessionId = "00000000-0000-4000-8000-0000000000aa";
    const folder = await writeSession(place, sessionId, []);
    await writeFile(path.join(folder, "chat_history.jsonl"), [
      { type: "user", content: [{ type: "text", text: "hello" }, { type: "audio", words: "la la" }], prompt_index: 0 },
      { type: "branch_marker", id: "b1", text: "From an entry." },
      { type: "user", content: [{ type: "text", text: "Be brief." }, { type: "image", url: `data:image/png;base64,${"A".repeat(300)}` }], synthetic_reason: "something_new" },
      { type: "assistant", content: "", tool_calls: [{ id: "c1", name: "ls", arguments: "{}" }], model_id: "m" },
      { type: "user", content: [{ type: "text", text: "Go on" }], prompt_index: 1, prior_turn_interrupt: true }
    ].map((entry) => `${JSON.stringify(entry)}\n`).join(""));
    const base = { sessionId, cwd: place.cwd, env: place.env, cliVersion: "1.2.3" };
    const asText = await grokTranscriptAdapter.exportSession({ ...base, inserts: "text" });
    const dropped = await grokTranscriptAdapter.exportSession({ ...base, inserts: "drop" });
    const mark = "[Moved from Grok, not word for word]";
    const what = (kind: string) => `${mark} Grok keeps something here of a kind this app does not know (${kind})`;
    const message = (...texts: string[]): SessionSnapshotItem => ({ type: "message", role: "user", parts: texts.map((text) => ({ type: "text", text })) });
    const call: SessionSnapshotItem = { type: "tool_call", id: "c1", name: "ls", arguments: "{}" };
    assert.deepEqual(exported(asText).items, [
      message("hello", `${what("part audio")}:\n{"words":"la la"}`),
      message(`${what("entry branch_marker")}:\nFrom an entry.`),
      message(`${what("reason something_new")}:\n["Be brief.",{"url":"[322 characters of data]"}]`),
      call,
      { type: "tool_result", callId: "c1", content: [{ type: "text", text: `${mark} This call has no result in Grok's record: it was stopped, or its result was not kept.` }] },
      message(`${mark} The turn before this message was stopped before it finished.`),
      message("Go on")
    ]);
    assert.deepEqual(exported(dropped).items, [message("hello"), call, { type: "tool_result", callId: "c1", content: [] }, message("Go on")]);
    for (const result of [asText, dropped]) {
      assert.ok(result.ok);
      assert.deepEqual([result.inserts?.counts, result.inserts?.approximate], [{ note: 5 }, ["note"]]);
      assert.deepEqual(result.unknownKinds, ["part.audio", "entry.branch_marker", "reason.something_new"].map((kind) => ({ kind, cliVersion: "1.2.3" })));
    }
  });
});

test("a Grok record the switch does not know stops an export nobody chose for, and a broken one stops any", async () => {
  await inTempGrokHome(async (place) => {
    const prompt = { type: "user", content: [{ type: "text", text: "hello" }], prompt_index: 0 };
    const cases: Array<[string, unknown[], string, Record<string, unknown>?]> = [
      ["an unknown entry type", [prompt, { type: "branch_marker", id: "b1" }], "unsupported-item"],
      ["an unknown message part", [{ type: "user", content: [{ type: "audio", data: "..." }], prompt_index: 0 }], "unsupported-item"],
      ["an unknown kind of Grok's own user entry", [{ ...prompt, synthetic_reason: "something_new" }], "unsupported-item"],
      ["a turn after an interrupted one", [{ ...prompt, prior_turn_interrupt: true }], "unsupported-item"],
      ["a picture outside the record", [{ type: "user", content: [{ type: "image", url: "file:///tmp/a.png" }], prompt_index: 0 }], "unsupported-item"],
      ["a tool result in parts", [{ type: "tool_result", tool_call_id: "c", content: [{ type: "text", text: "x" }] }], "unsupported-item"],
      ["a broken line", [prompt, "{ half written"], "unreadable"],
      ["another record format", [prompt], "unreadable", { chat_format_version: 2 }]
    ];
    for (const [index, [what, entries, code, summary]] of cases.entries()) {
      const sessionId = `00000000-0000-4000-8000-00000000000${index}`;
      const folder = await writeSession(place, sessionId, [], summary);
      await writeFile(path.join(folder, "chat_history.jsonl"), entries.map((entry) => `${typeof entry === "string" ? entry : JSON.stringify(entry)}\n`).join(""));
      const result = await grokTranscriptAdapter.exportSession({ sessionId, cwd: place.cwd, env: place.env });
      assert.equal(result.ok ? "exported" : result.block.code, code, what);
      assert.ok(result.ok || (result.block.detail && !result.block.detail.includes("hello")), "the reason never quotes the session");
    }
  });
});

test("a session Grok does not keep for the member's folder blocks as missing", async () => {
  await inTempGrokHome(async (place) => {
    const missing = (sessionId: string, cwd = place.cwd) => grokTranscriptAdapter.exportSession({ sessionId, cwd, env: place.env }).then((result) => (result.ok ? "exported" : result.block.code));
    assert.equal(await missing("6d1f0c55-0000-4000-8000-000000000001"), "session-missing");
    await mkdir(sessionFolder(place, "6d1f0c55-0000-4000-8000-000000000002"), { recursive: true });
    assert.equal(await missing("6d1f0c55-0000-4000-8000-000000000002"), "session-missing", "a folder without its history");
    assert.equal(await missing("../6d1f0c55"), "session-missing");
    await writeSession(place, "6d1f0c55-0000-4000-8000-000000000003", [{ type: "user", content: [{ type: "text", text: "hi" }], prompt_index: 0 }]);
    assert.equal(await missing("6d1f0c55-0000-4000-8000-000000000003", path.join(place.cwd, "other")), "session-missing", "Grok keeps sessions per cwd");
    const extra = await grokTranscriptAdapter.exportSession({ sessionId: "6d1f0c55-0000-4000-8000-000000000003", cwd: path.join(place.cwd, "other"), extraCwds: [place.cwd], env: place.env });
    assert.equal(extra.ok, true, "found under a folder the member also runs from");
  });
});

test("pictures between texts move whole: in the user's message where they stood, in a tool's result after its text with words where each was", async () => {
  await inTempGrokHome(async (place) => {
    const items = await movePictures("grok-cli", place);
    assert.deepEqual(items[0], PICTURES_BETWEEN_TEXTS[0]);
    assert.deepEqual(items[4], PICTURES_BETWEEN_TEXTS[4], "a result that is only a picture");
  });
});

test("a picture a tool gave Grok's model is read with its result; one kept elsewhere is named, and counted", async () => {
  await inTempGrokHome(async (place) => {
    const url = "data:image/png;base64,iVBORw0KGgo=";
    await writeSession(place, "3c4d5e6f-0000-4000-8000-000000000001", [
      { type: "assistant", content: "", tool_calls: [{ id: "c", name: "read_file", arguments: "{}" }] },
      { type: "tool_result", tool_call_id: "c", content: "Read image file: a.png", images: [{ type: "image", url }, { type: "image", url: "file:///tmp/b.png" }] },
      { type: "assistant", content: "", tool_calls: [{ id: "d", name: "run", arguments: "{}" }] },
      { type: "tool_result", tool_call_id: "d", content: "" }
    ]);
    const result = await grokTranscriptAdapter.exportSession({ sessionId: "3c4d5e6f-0000-4000-8000-000000000001", cwd: place.cwd, env: place.env, inserts: "text" });
    const [, item, , empty] = exported(result).items;
    assert.deepEqual(empty, { type: "tool_result", callId: "d", content: [{ type: "text", text: "" }] }, "as moves made before pictures did read it: their way back compares it");
    assert.deepEqual(item.type === "tool_result" && item.content, [
      { type: "text", text: "Read image file: a.png" }, { type: "image", mimeType: "image/png", dataBase64: "iVBORw0KGgo=" },
      { type: "text", text: "[Moved from Grok, not word for word] An attachment (image) was here; it could not move:\n{\"url\":\"file:///tmp/b.png\"}" }
    ]);
    assert.deepEqual(result.ok && result.inserts?.counts, { attachment: 1 });
  });
});

test("discarding an import removes only its folder and can be repeated", async () => {
  await inTempGrokHome(async (place) => {
    const neighbour = await writeSession(place, "1a2b3c4d-0000-4000-8000-000000000001", [{ type: "user", content: [{ type: "text", text: "keep me" }], prompt_index: 0 }]);
    const snapshot: SessionSnapshot = { format: SESSION_SNAPSHOT_FORMAT, source: { kind: "codex-cli", sessionId: "t" }, items: [{ type: "message", role: "user", parts: [{ type: "text", text: "hi" }] }] };
    const { sessionId } = await grokTranscriptAdapter.importSession({ snapshot, cwd: place.cwd, env: place.env });
    const location = { sessionId, cwd: place.cwd, env: place.env };
    assert.ok(existsSync(sessionFolder(place, sessionId)));
    await grokTranscriptAdapter.discardSession(location);
    await grokTranscriptAdapter.discardSession(location);
    assert.ok(!existsSync(sessionFolder(place, sessionId)));
    assert.ok(existsSync(path.join(neighbour, "chat_history.jsonl")));
    assert.equal((await grokTranscriptAdapter.exportSession(location)).ok, false);
    await assert.rejects(grokTranscriptAdapter.discardSession({ ...location, sessionId: ".." }));
    assert.ok(existsSync(neighbour));

    const homeOnly = { HOME: path.dirname(place.home) };
    const underHome = await grokTranscriptAdapter.importSession({ snapshot, cwd: place.cwd, env: homeOnly });
    const homeFolder = path.join(path.dirname(place.home), ".grok", "sessions", grokCwdFolder(place.cwd), underHome.sessionId);
    assert.ok(existsSync(path.join(homeFolder, "chat_history.jsonl")), "no GROK_HOME: .grok in the member's HOME");
    await grokTranscriptAdapter.discardSession({ sessionId: underHome.sessionId, cwd: place.cwd, env: homeOnly });
    assert.ok(!existsSync(homeFolder));
  });
});

test("what Grok cannot hold whole is refused before anything is written", async () => {
  await inTempGrokHome(async (place) => {
    const snapshot = (items: SessionSnapshotItem[]): SessionSnapshot => ({ format: SESSION_SNAPSHOT_FORMAT, source: { kind: "claude-code", sessionId: "t" }, items });
    const picture: SessionSnapshotPart = { type: "image", mimeType: "image/png", dataBase64: "iVBORw0KGgo=" };
    const refused = [
      snapshot([{ type: "reasoning", provider: "claude-code", native: { thinking: "x" } }]),
      snapshot([{ type: "message", role: "assistant", parts: [picture] }]),
      snapshot([{ type: "message", role: "user", parts: [picture, { type: "text", text: "x".repeat(GROK_MAX_REQUEST_BYTES) }] }]),
      snapshot([{ type: "message", role: "user", parts: [{ ...picture, mimeType: "image/gif" }] }])
    ];
    for (const given of refused) await assert.rejects(grokTranscriptAdapter.importSession({ snapshot: given, cwd: place.cwd, env: place.env }));
    const group = path.join(place.home, "sessions", grokCwdFolder(place.cwd));
    assert.deepEqual(existsSync(group) ? await readdir(group) : [], []);
    assert.deepEqual(refused.slice(2).map(grokDropsPictures), [true, true]);
    assert.equal(grokDropsPictures(snapshot([{ type: "message", role: "user", parts: [{ type: "text", text: "x".repeat(GROK_MAX_REQUEST_BYTES) }] }])), false, "Grok drops only pictures");

    const big = { type: "image", url: `data:image/png;base64,${"A".repeat(GROK_MAX_REQUEST_BYTES)}` };
    const call = { type: "assistant", content: "", tool_calls: [{ id: "c", name: "Read", arguments: "{}" }] };
    for (const entries of [[{ type: "user", content: [big], prompt_index: 0 }], [call, { type: "tool_result", tool_call_id: "c", content: "", images: [big] }]]) {
      await writeSession(place, "2b3c4d5e-0000-4000-8000-000000000001", entries);
      const result = await grokTranscriptAdapter.exportSession({ sessionId: "2b3c4d5e-0000-4000-8000-000000000001", cwd: place.cwd, env: place.env });
      assert.equal(result.ok ? "exported" : result.block.code, "truncated-result", "Grok's model no longer holds every picture its record keeps");
    }
  });
});

test("Grok's format is the record format its last made session of its own names; the app's imports aside", async () => {
  await inTempGrokHome(async (place) => {
    assert.equal(await grokTranscriptAdapter.formatChanged!(place.env), undefined, "no session of its own: nothing says it changed");
    await writeSession(place, randomUUID(), [], { chat_format_version: 2, created_at: "2026-12-20T10:00:00.000001Z" });
    const snapshot: SessionSnapshot = { format: SESSION_SNAPSHOT_FORMAT, source: { kind: "grok-cli", sessionId: "s" }, items: [{ type: "message", role: "user", parts: [{ type: "text", text: "Hi" }] }] };
    await grokTranscriptAdapter.importSession({ snapshot, cwd: place.cwd, env: place.env });
    assert.match(await grokTranscriptAdapter.formatChanged!(place.env) ?? "", /record format 2, not 1/);
    for (const [version, made] of [[1, "11"], [0, "09"]]) await writeSession(place, randomUUID(), [], { chat_format_version: version, created_at: `2026-12-20T${made}:00:00Z` });
    assert.equal(await grokTranscriptAdapter.formatChanged!(place.env), undefined, "the session it made last names its format; an older one it resumes keeps its own");
  });
});
