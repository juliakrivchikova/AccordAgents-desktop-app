import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { compareSnapshots, snapshotForTarget } from "../../../../shared/sessionSnapshot";
import { SESSION_SNAPSHOT_FORMAT, type SessionExportResult, type SessionSnapshot, type SessionSnapshotItem, type SessionSnapshotPart } from "../../../../shared/types";
import { agyTranscriptAdapter } from "./agy";
import { fixtureItems, fixturePart, movePictures } from "./fixture.test-helpers";
import {
  CHAT_MODEL, ERROR_DETAILS, GENERATOR, GENERIC, GENERIC_RESULT, MEDIA, MEDIA_METADATA, PLANNER, PROMPT, PROMPT_SOURCE, STEP, STEP_METADATA, STEP_STATUS,
  STEP_TYPE, SYSTEM_MESSAGE, TEXT_OR_SCOPE, TOOL_CALL, USER_INPUT, WireMessage, WireWriter
} from "./agyProto";


/** agy 1.6.0's conversation schema: the statements in its binary, and its
 *  ORM's `steps` table (the adapter copies whatever agy's own file has). */
const AGY_SCHEMA = [
  "CREATE TABLE `steps` (`idx` integer,`step_type` integer NOT NULL DEFAULT 0,`status` integer NOT NULL DEFAULT 0,`has_subtrajectory` numeric NOT NULL DEFAULT false,`metadata` blob,`error_details` blob,`permissions` blob,`task_details` blob,`render_info` blob,`step_payload` blob,`step_format` integer NOT NULL DEFAULT 0,PRIMARY KEY (`idx`))",
  "CREATE INDEX `idx_steps_step_type` ON `steps`(`step_type`)",
  "CREATE TABLE IF NOT EXISTS trajectory_meta (\n\t\t\ttrajectory_id TEXT PRIMARY KEY,\n\t\t\tcascade_id TEXT,\n\t\t\ttrajectory_type INTEGER,\n\t\t\tsource INTEGER\n\t\t)",
  "CREATE TABLE IF NOT EXISTS trajectory_metadata_blob (\n\t\t\tid TEXT PRIMARY KEY DEFAULT 'main',\n\t\t\tdata BLOB\n\t\t)",
  "CREATE TABLE IF NOT EXISTS gen_metadata (\n\t\t\tidx INTEGER PRIMARY KEY,\n\t\t\tdata BLOB,\n\t\t\tsize INTEGER NOT NULL DEFAULT 0\n\t\t)",
  "CREATE TABLE IF NOT EXISTS executor_metadata (\n\t\t\tidx INTEGER PRIMARY KEY,\n\t\t\tdata BLOB\n\t\t)",
  "CREATE TABLE IF NOT EXISTS parent_references (\n\t\t\tidx INTEGER PRIMARY KEY,\n\t\t\tdata BLOB\n\t\t)",
  "CREATE TABLE IF NOT EXISTS battle_mode_infos (\n\t\t\tidx INTEGER PRIMARY KEY,\n\t\t\tdata BLOB\n\t\t)"
];
const TRAJECTORY_TYPE = 17;
const USER_VERSION = 5;

interface Place {
  env: NodeJS.ProcessEnv;
  agy: string;
  cwd: string;
}

async function inTempAgyHome(run: (place: Place) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "aa-agy-transcript-"));
  assert.notEqual(path.resolve(root), path.resolve(homedir()));
  try {
    await run({ env: { HOME: root }, agy: path.join(root, ".gemini", "antigravity-cli"), cwd: path.join(root, "project") });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const blob = (bytes: Buffer | undefined) => (bytes ? `X'${bytes.toString("hex")}'` : "NULL");

function sqlite(file: string, sql: string): string {
  return execFileSync("sqlite3", ["-batch", "-bail", file], { input: sql, encoding: "utf8" });
}

interface NativeStep {
  type: number;
  status?: number;
  body?: (step: WireWriter) => void;
}

/** A conversation as agy leaves it when it closes (WAL mode, no WAL file). */
async function writeAgyConversation(place: Place, steps: NativeStep[], generations: WireWriter[] = [], id = randomUUID()): Promise<string> {
  const folder = path.join(place.agy, "conversations");
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, `${id}.db`);
  const rows = steps.map((step, index) => {
    const status = step.status ?? STEP_STATUS.done;
    const metadata = new WireWriter().string(STEP_METADATA.executionId, "native").finish();
    const payload = new WireWriter().uint(STEP.type, step.type).uint(STEP.status, status).message(STEP.metadata, metadata);
    step.body?.(payload);
    return `INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (${index}, ${step.type}, ${status}, ${blob(metadata)}, ${blob(payload.finish())});`;
  });
  sqlite(file, [
    "PRAGMA page_size = 32768;",
    ...AGY_SCHEMA.map((sql) => `${sql};`),
    `PRAGMA user_version = ${USER_VERSION};`,
    "PRAGMA journal_mode = WAL;",
    `INSERT INTO trajectory_meta VALUES ('${randomUUID()}', '${id}', ${TRAJECTORY_TYPE}, 0);`,
    "INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', X'');",
    ...rows,
    ...generations.map((generation, index) => `INSERT INTO gen_metadata (idx, data) VALUES (${index}, ${blob(generation.finish())});`),
    "PRAGMA wal_checkpoint(TRUNCATE);"
  ].join("\n"));
  await rm(`${file}-wal`, { force: true });
  await rm(`${file}-shm`, { force: true });
  return id;
}

const userStep = (text: string): NativeStep => ({
  type: STEP_TYPE.userInput,
  body: (step) => step.message(STEP.userInput, new WireWriter().string(USER_INPUT.userResponse, text).message(USER_INPUT.items, new WireWriter().string(TEXT_OR_SCOPE.text, text)))
});
const responseStep = (text: string): NativeStep => ({ type: STEP_TYPE.plannerResponse, body: (step) => step.message(STEP.plannerResponse, new WireWriter().string(PLANNER.response, text)) });
const checkpointStep: NativeStep = { type: STEP_TYPE.checkpoint, body: (step) => step.message(STEP.checkpoint, new WireWriter().string(5, "summary")) };

function prompt(source: number, stepIdx: number, fill: (message: WireWriter) => void = () => undefined): WireWriter {
  const message = new WireWriter().uint(PROMPT.source, source).uint(PROMPT.stepIdx, stepIdx);
  fill(message);
  return message;
}

const toolCall = (id: string) => new WireWriter().string(TOOL_CALL.id, id).string(TOOL_CALL.name, "read_file").string(TOOL_CALL.argumentsJson, "{}");

/** A generation record: the steps it made, its model input and output. */
function generation(stepIndices: number[], prompts: WireWriter[]): WireWriter {
  const chatModel = new WireWriter().string(CHAT_MODEL.responseModel, "gemini-3.1-pro-preview");
  for (const message of prompts) chatModel.message(CHAT_MODEL.messagePrompts, message);
  return new WireWriter().message(GENERATOR.chatModel, chatModel).message(GENERATOR.stepIndices, Buffer.from(stepIndices));
}

function exported(result: SessionExportResult): SessionSnapshot {
  if (!result.ok) assert.fail(`export blocked: ${result.block.code} (${result.block.detail})`);
  return result.snapshot;
}

function blockCode(result: SessionExportResult): string | undefined {
  return result.ok ? undefined : result.block.code;
}

/** The step-0 fixture as a snapshot from another provider: its reasoning is
 *  that provider's, which the switch leaves out for agy (snapshotForTarget). */
async function fixtureSnapshot(): Promise<SessionSnapshot> {
  const items: SessionSnapshotItem[] = [];
  for (const item of await fixtureItems()) {
    if (item.type === "reasoning") items.push({ type: "reasoning", provider: "claude-code", native: { thinking: item.text } });
    if (item.type === "tool_call") items.push({ type: "tool_call", id: item.id ?? "", name: item.name ?? "", arguments: JSON.stringify(item.arguments) });
    if (item.type === "tool_result") {
      const content = (item.content ?? []).map((part): SessionSnapshotPart => ({ type: "text", text: part.text ?? "" }));
      items.push(item.isError ? { type: "tool_result", callId: item.callId ?? "", isError: true, content } : { type: "tool_result", callId: item.callId ?? "", content });
    }
    if (item.type === "message") items.push({ type: "message", role: item.role ?? "user", parts: await Promise.all((item.parts ?? []).map(fixturePart)) });
  }
  return { format: SESSION_SNAPSHOT_FORMAT, source: { kind: "claude-code", sessionId: "fixture" }, items };
}

function snapshotOf(items: SessionSnapshotItem[]): SessionSnapshot {
  return { format: SESSION_SNAPSHOT_FORMAT, source: { kind: "codex-cli", sessionId: "source" }, items };
}

test("agy: the step-0 fixture moves in and reads back the same, its parallel results in the order of their calls", async () => {
  await inTempAgyHome(async (place) => {
    await writeAgyConversation(place, [userStep("an older conversation of agy's own")]);
    const snapshot = snapshotForTarget(await fixtureSnapshot(), "gemini-cli");
    assert.equal(snapshot.items.some((item) => item.type === "reasoning"), false);

    const { sessionId } = await agyTranscriptAdapter.importSession({ snapshot, cwd: place.cwd, env: place.env, cliVersion: "1.6.0" });
    const database = path.join(place.agy, "conversations", `${sessionId}.db`);
    assert.match(sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(sqlite(database, "pragma user_version;").trim(), String(USER_VERSION));
    assert.equal(sqlite(database, "pragma page_size;").trim(), "32768");
    assert.equal(sqlite(database, "select cascade_id || ' ' || trajectory_type || ' ' || source from trajectory_meta;").trim(), `${sessionId} ${TRAJECTORY_TYPE} 0`);
    assert.equal(sqlite(database, "select count(*) from gen_metadata;").trim(), "0");
    assert.equal(sqlite(database, "select group_concat(step_type, ',') from (select step_type from steps order by idx);").trim(), "14,15,132,132,15,132,15,14,15");
    const resultCalls = sqlite(database, "select hex(step_payload) from steps where step_type = 132 order by idx;").trim().split("\n")
      .map((hex) => WireMessage.decode(Buffer.from(hex, "hex")).message(STEP.metadata)?.message(STEP_METADATA.toolCall)?.string(TOOL_CALL.id));
    assert.deepEqual(resultCalls, ["call_alpha_01", "call_beta_02", "call_question_03"]);

    const back = exported(await agyTranscriptAdapter.exportSession({ sessionId, cwd: place.cwd, env: place.env, cliVersion: "1.6.0" }));
    assert.equal(back.source.kind, "gemini-cli");
    assert.equal(compareSnapshots(snapshot, back, { parallelResultOrder: true }), undefined);
    assert.notEqual(compareSnapshots(snapshot, back), undefined, "agy keeps the results in the order of their calls");
  });
});

test("agy: pictures between texts move whole, after the text of their message or result, with words where each was", async () => {
  await inTempAgyHome(async (place) => {
    await writeAgyConversation(place, [userStep("an older conversation of agy's own")]);
    const [message, , , steps, only] = await movePictures("gemini-cli", place);
    const was = (number: number) => `\n[picture ${number} of 2 was here; the pictures follow this text in order]\n`;
    assert.deepEqual([message, steps].map((item) => (item.type === "message" ? item.parts : item.type === "tool_result" ? item.content : [])[0]), [
      { type: "text", text: `${was(1)}Compare it with${was(2)}please.` },
      { type: "text", text: `Step 1${was(1)}Step 2: no pictureStep 3${was(2)}` }
    ]);
    assert.equal(only.type === "tool_result" && only.content.length, 1, "a result that is only a picture");
  });
});

test("agy: its own reasoning and signatures go back as they were", async () => {
  await inTempAgyHome(async (place) => {
    await writeAgyConversation(place, [userStep("template")]);
    const native = { agyReasoning: 1, thinking: "Look first.", thinkingSignature: Buffer.from("claude-signature").toString("base64"), calls: [{ id: "c1", thinkingSignature: Buffer.from("gemini-signature").toString("base64") }] };
    const snapshot = snapshotOf([
      { type: "message", role: "user", parts: [{ type: "text", text: "Read it." }] },
      { type: "reasoning", provider: "gemini-cli", native },
      { type: "message", role: "assistant", parts: [{ type: "text", text: "Reading." }] },
      { type: "tool_call", id: "c1", name: "read_file", arguments: "{\"Path\":\"/a\"}" },
      { type: "tool_result", callId: "c1", content: [{ type: "text", text: "contents" }] },
      { type: "message", role: "assistant", parts: [{ type: "text", text: "Done." }] }
    ]);
    const { sessionId } = await agyTranscriptAdapter.importSession({ snapshot, cwd: place.cwd, env: place.env });
    const back = exported(await agyTranscriptAdapter.exportSession({ sessionId, cwd: place.cwd, env: place.env }));
    assert.equal(compareSnapshots(snapshot, back), undefined);
    assert.deepEqual(back.items[1], { type: "reasoning", provider: "gemini-cli", native });
  });
});

test("agy: what the model holds is its latest generation's input and output, then the steps after it", async () => {
  await inTempAgyHome(async (place) => {
    const picture = Buffer.from("pretend png");
    const sha256 = createHash("sha256").update(picture).digest("hex");
    const pictureMedia = (data?: Buffer) => new WireWriter().string(MEDIA.mimeType, "image/png").bytes(MEDIA.inlineData, data)
      .message(MEDIA.intrinsicMetadata, new WireWriter().string(MEDIA_METADATA.sha256, sha256));
    const resultStep: NativeStep = {
      type: STEP_TYPE.generic,
      body: (step) => {
        step.message(STEP.metadata, new WireWriter().message(STEP_METADATA.toolCall, new WireWriter().string(TOOL_CALL.id, "c1")));
        step.message(STEP.generic, new WireWriter().message(GENERIC.result, new WireWriter().string(GENERIC_RESULT.result, "alpha").message(GENERIC_RESULT.media, pictureMedia(picture))));
      }
    };
    const wrapped = "<USER_REQUEST>\nRead alpha\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-18T10:00:00+02:00.\n</ADDITIONAL_METADATA>";
    const call = new WireWriter().string(TOOL_CALL.id, "c1").string(TOOL_CALL.name, "read_file").string(TOOL_CALL.argumentsJson, "{\"Path\":\"/a\"}")
      .bytes(TOOL_CALL.thinkingSignature, Buffer.from("SIG"));
    const sessionId = await writeAgyConversation(place, [userStep("Read alpha"), responseStep(""), resultStep, responseStep("It says alpha."), userStep("And then?")], [
      generation([1], []),
      generation([3], [
        prompt(PROMPT_SOURCE.user, 0, (message) => message.string(PROMPT.prompt, wrapped)),
        prompt(PROMPT_SOURCE.system, 1, (message) => message.string(PROMPT.thinking, "Read it.").message(PROMPT.toolCalls, call).message(PROMPT.toolCalls, toolCall("c2"))),
        prompt(PROMPT_SOURCE.tool, 2, (message) => message.string(PROMPT.prompt, "alpha").string(PROMPT.toolCallId, "c1").message(PROMPT.media, pictureMedia())),
        prompt(PROMPT_SOURCE.tool, 2, (message) => message.string(PROMPT.prompt, "Encountered error in tool execution: gone").string(PROMPT.toolCallId, "c2").uint(PROMPT.toolResultIsError, 1)),
        prompt(PROMPT_SOURCE.system, 3, (message) => message.string(PROMPT.prompt, "It says alpha."))
      ])
    ]);
    const back = exported(await agyTranscriptAdapter.exportSession({ sessionId, cwd: place.cwd, env: place.env }));
    assert.equal(back.source.model, "gemini-3.1-pro-preview");
    assert.deepEqual(back.items, [
      { type: "message", role: "user", parts: [{ type: "text", text: wrapped }] },
      { type: "reasoning", provider: "gemini-cli", native: { agyReasoning: 1, thinking: "Read it.", calls: [{ id: "c1", thinkingSignature: Buffer.from("SIG").toString("base64") }] } },
      { type: "tool_call", id: "c1", name: "read_file", arguments: "{\"Path\":\"/a\"}" },
      { type: "tool_call", id: "c2", name: "read_file", arguments: "{}" },
      { type: "tool_result", callId: "c1", content: [{ type: "text", text: "alpha" }, { type: "image", mimeType: "image/png", dataBase64: picture.toString("base64") }] },
      { type: "tool_result", callId: "c2", isError: true, content: [{ type: "text", text: "Encountered error in tool execution: gone" }] },
      { type: "message", role: "assistant", parts: [{ type: "text", text: "It says alpha." }] },
      { type: "message", role: "user", parts: [{ type: "text", text: "And then?" }] }
    ]);
  });
});

test("agy: after a compaction, its summary and what follows; before agy's next turn, the switch waits", async () => {
  await inTempAgyHome(async (place) => {
    const summary = "<CONTEXT_SUMMARY>\nThe user asked for alpha.\n</CONTEXT_SUMMARY>";
    const steps = [userStep("Read alpha"), responseStep("alpha"), checkpointStep, userStep("Next"), responseStep("Sure.")];
    const summarizing = generation([2], [prompt(PROMPT_SOURCE.user, 0, (message) => message.string(PROMPT.prompt, "Read alpha")), prompt(PROMPT_SOURCE.system, 1, (message) => message.string(PROMPT.prompt, "alpha"))]);
    const after = generation([4], [
      prompt(PROMPT_SOURCE.user, 2, (message) => message.string(PROMPT.prompt, summary)),
      prompt(PROMPT_SOURCE.user, 3, (message) => message.string(PROMPT.prompt, "<USER_REQUEST>\nNext\n</USER_REQUEST>")),
      prompt(PROMPT_SOURCE.system, 4, (message) => message.string(PROMPT.prompt, "Sure."))
    ]);
    const compacted = await writeAgyConversation(place, steps, [summarizing, after]);
    assert.deepEqual(exported(await agyTranscriptAdapter.exportSession({ sessionId: compacted, cwd: place.cwd, env: place.env })).items, [
      { type: "message", role: "user", parts: [{ type: "text", text: summary }], compactionSummary: true },
      { type: "message", role: "user", parts: [{ type: "text", text: "<USER_REQUEST>\nNext\n</USER_REQUEST>" }] },
      { type: "message", role: "assistant", parts: [{ type: "text", text: "Sure." }] }
    ]);

    const pending = await writeAgyConversation(place, steps.slice(0, 3), [summarizing]);
    assert.equal(blockCode(await agyTranscriptAdapter.exportSession({ sessionId: pending, cwd: place.cwd, env: place.env })), "compaction-pending");
    const pendingWithoutGeneration = await writeAgyConversation(place, steps.slice(0, 3));
    assert.equal(blockCode(await agyTranscriptAdapter.exportSession({ sessionId: pendingWithoutGeneration, cwd: place.cwd, env: place.env })), "compaction-pending");
  });
});

test("agy: a kind the app does not know never stops the User's switch: it goes as text or is left out, counted, and named for its makers", async () => {
  await inTempAgyHome(async (place) => {
    const contextSource = 6;
    const newStep: NativeStep = { type: 777, body: (step) => step.message(STEP.error, new WireWriter().string(ERROR_DETAILS.shortError, "From a step.")) };
    const cancelled: NativeStep = { type: STEP_TYPE.generic, status: STEP_STATUS.cancelled, body: (step) => step.message(STEP.metadata, new WireWriter().message(STEP_METADATA.toolCall, toolCall("c2"))) };
    const failed: NativeStep = {
      type: STEP_TYPE.generic, status: STEP_STATUS.error,
      body: (step) => step.message(STEP.metadata, new WireWriter().message(STEP_METADATA.toolCall, toolCall("c1"))).message(STEP.error, new WireWriter().string(ERROR_DETAILS.shortError, "gone"))
    };
    const systemMessage: NativeStep = { type: STEP_TYPE.systemMessage, body: (step) => step.message(STEP.systemMessage, new WireWriter().string(SYSTEM_MESSAGE.message, "Be brief.")) };
    const drawn = Buffer.from("a picture");
    const drawing: NativeStep = {
      type: STEP_TYPE.plannerResponse,
      body: (step) => step.message(STEP.plannerResponse, new WireWriter().string(PLANNER.response, "Look.")
        .message(PLANNER.media, new WireWriter().string(MEDIA.mimeType, "image/png").bytes(MEDIA.inlineData, drawn)))
    };
    const sessionId = await writeAgyConversation(place, [userStep("hi"), failed, cancelled, responseStep(""), systemMessage, newStep, drawing, userStep("And?")], [
      generation([3], [
        prompt(contextSource, 0, (message) => message.string(PROMPT.prompt, "From a source.")),
        prompt(PROMPT_SOURCE.user, 0, (message) => message.string(PROMPT.prompt, "hi")),
        prompt(PROMPT_SOURCE.system, 3, (message) => message.message(PROMPT.toolCalls, toolCall("c1")).message(PROMPT.toolCalls, toolCall("c2")).message(PROMPT.toolCalls, toolCall("c3")))
      ])
    ]);
    const base = { sessionId, cwd: place.cwd, env: place.env, cliVersion: "1.6.0" };
    const asText = await agyTranscriptAdapter.exportSession({ ...base, inserts: "text" });
    const dropped = await agyTranscriptAdapter.exportSession({ ...base, inserts: "drop" });
    const mark = "[Moved from Antigravity, not word for word]";
    const what = (kind: string) => `${mark} Antigravity keeps something here of a kind this app does not know (${kind})`;
    const message = (...texts: string[]): SessionSnapshotItem => ({ type: "message", role: "user", parts: texts.map((text) => ({ type: "text", text })) });
    const calls = ["c1", "c2", "c3"].map((id): SessionSnapshotItem => ({ type: "tool_call", id, name: "read_file", arguments: "{}" }));
    const result = (callId: string, ...texts: string[]): SessionSnapshotItem => ({ type: "tool_result", callId, content: texts.map((text) => ({ type: "text", text })) });
    const look: SessionSnapshotItem = { type: "message", role: "assistant", parts: [{ type: "text", text: "Look." }] };
    const gone: SessionSnapshotItem = { type: "tool_result", callId: "c1", isError: true, content: [{ type: "text", text: "gone" }] };
    assert.deepEqual(exported(asText).items, [
      message(`${what("source 6")}:\nFrom a source.`), message("hi"), ...calls, gone,
      result("c2", `${mark} This call was cancelled before it finished.`),
      result("c3", `${mark} This call has no result in Antigravity's record: it was stopped, or its result was not kept.`),
      message(`${mark} A message Antigravity gave its model itself:\nBe brief.`),
      message(`${what("step 777")}:\nFrom a step.`),
      look,
      { type: "message", role: "user", parts: [{ type: "text", text: `${mark} A picture Antigravity's record holds here, not sent by the user.` }, { type: "image", mimeType: "image/png", dataBase64: drawn.toString("base64") }] },
      message("And?")
    ]);
    assert.deepEqual(exported(dropped).items, [message("hi"), ...calls, gone, result("c2"), result("c3"), look, message("And?")]);
    for (const moved of [asText, dropped]) {
      assert.ok(moved.ok);
      assert.deepEqual([moved.inserts?.counts, moved.inserts?.approximate], [{ note: 6 }, ["note"]]);
      assert.deepEqual(moved.unknownKinds, ["source.6", "step.777"].map((kind) => ({ kind, cliVersion: "1.6.0" })));
    }
  });
});

test("agy: a step or message of a kind the switch does not know stops an export nobody chose for; a missing conversation is missing", async () => {
  await inTempAgyHome(async (place) => {
    const systemMessage: NativeStep = { type: STEP_TYPE.systemMessage, body: (step) => step.message(STEP.systemMessage, new WireWriter().string(SYSTEM_MESSAGE.message, "note")) };
    const unknownStep = await writeAgyConversation(place, [userStep("hi"), systemMessage]);
    assert.equal(blockCode(await agyTranscriptAdapter.exportSession({ sessionId: unknownStep, cwd: place.cwd, env: place.env })), "unsupported-item");
    const unfinished = await writeAgyConversation(place, [userStep("hi"), { ...responseStep("half"), status: 8 }]);
    assert.equal(blockCode(await agyTranscriptAdapter.exportSession({ sessionId: unfinished, cwd: place.cwd, env: place.env })), "unsupported-item");
    const contextSource = 6;
    const unknownSource = await writeAgyConversation(place, [userStep("hi"), responseStep("ok")], [
      generation([1], [prompt(contextSource, 0, (message) => message.string(PROMPT.prompt, "context")), prompt(PROMPT_SOURCE.system, 1, (message) => message.string(PROMPT.prompt, "ok"))])
    ]);
    assert.equal(blockCode(await agyTranscriptAdapter.exportSession({ sessionId: unknownSource, cwd: place.cwd, env: place.env })), "unsupported-item");

    assert.equal(blockCode(await agyTranscriptAdapter.exportSession({ sessionId: randomUUID(), cwd: place.cwd, env: place.env })), "session-missing");
    assert.equal(blockCode(await agyTranscriptAdapter.exportSession({ sessionId: "../../outside", cwd: place.cwd, env: place.env })), "session-missing");
  });
});

test("agy: an import is refused for what agy would not send as given, and without a conversation of agy's own to copy its format from", async () => {
  await inTempAgyHome(async (place) => {
    const user: SessionSnapshotItem = { type: "message", role: "user", parts: [{ type: "text", text: "Go." }] };
    const call: Extract<SessionSnapshotItem, { type: "tool_call" }> = { type: "tool_call", id: "c1", name: "apply_patch", arguments: "{\"input\":\"x\"}" };
    const import_ = (items: SessionSnapshotItem[]) => agyTranscriptAdapter.importSession({ snapshot: snapshotOf(items), cwd: place.cwd, env: place.env });
    await assert.rejects(import_([user, call, { type: "tool_result", callId: "c1", content: [] }]), /record format/);
    await writeAgyConversation(place, [userStep("template")]);
    await assert.rejects(import_([user, { type: "reasoning", provider: "claude-code", native: {} }]), /another provider/);
    await assert.rejects(import_([user, call, user]), /no result/);
    await assert.rejects(import_([user, { ...call, arguments: "*** Begin Patch" }, { type: "tool_result", callId: "c1", content: [] }]), /JSON/);
    await assert.rejects(import_([user, { type: "tool_result", callId: "nope", content: [] }]), /answers no call/);
  });
});

test("agy: discarding an import removes its conversation, its brain folder and its summary rows, and can be repeated", async () => {
  await inTempAgyHome(async (place) => {
    const kept = await writeAgyConversation(place, [userStep("template")]);
    const { sessionId } = await agyTranscriptAdapter.importSession({
      snapshot: snapshotOf([{ type: "message", role: "user", parts: [{ type: "text", text: "Hello." }] }]), cwd: place.cwd, env: place.env
    });
    const summaries = path.join(place.agy, "conversation_summaries.db");
    sqlite(summaries, [
      "create table conversation_summaries (conversation_id text, title text);",
      "create table conversation_parents (conversation_id text primary key, parent_id text not null) without rowid;",
      `insert into conversation_summaries values ('${sessionId}', 'imported'), ('${kept}', 'kept');`,
      `insert into conversation_parents values ('${sessionId}', '${kept}');`
    ].join("\n"));
    await mkdir(path.join(place.agy, "brain", sessionId, ".system_generated"), { recursive: true });

    const location = { sessionId, cwd: place.cwd, env: place.env };
    await agyTranscriptAdapter.discardSession(location);
    await agyTranscriptAdapter.discardSession(location);
    assert.equal(existsSync(path.join(place.agy, "conversations", `${sessionId}.db`)), false);
    assert.equal(existsSync(path.join(place.agy, "brain", sessionId)), false);
    assert.equal(existsSync(path.join(place.agy, "conversations", `${kept}.db`)), true);
    assert.equal(sqlite(summaries, "select group_concat(conversation_id) from conversation_summaries;").trim(), kept);
    assert.equal(sqlite(summaries, "select count(*) from conversation_parents;").trim(), "0");
    assert.equal(blockCode(await agyTranscriptAdapter.exportSession(location)), "session-missing");
    await assert.rejects(agyTranscriptAdapter.discardSession({ ...location, sessionId: "../conversations" }), /id agy does not make/);
  });
});

test("agy: a database layout other than the one checked closes the move into it; an import is no sample of agy's own", async () => {
  await inTempAgyHome(async (place) => {
    assert.equal(await agyTranscriptAdapter.formatChanged!(place.env), undefined);
    const own = await writeAgyConversation(place, [userStep("own")]);
    assert.match(await agyTranscriptAdapter.formatChanged!(place.env) ?? "", /another layout \(version 5\)/);
    const move = () => agyTranscriptAdapter.importSession({ snapshot: snapshotOf([{ type: "message", role: "user", parts: [{ type: "text", text: "Hi" }] }]), cwd: place.cwd, env: place.env });
    await move().then(() => rm(path.join(place.agy, "conversations", `${own}.db`)));
    assert.equal(await agyTranscriptAdapter.formatChanged!(place.env), undefined);
    await assert.rejects(move(), /no conversation of its own/);
    sqlite(path.join(place.agy, "conversations", `${randomUUID()}.db`), "create table other (id integer); pragma user_version = 7;");
    assert.match(await agyTranscriptAdapter.formatChanged!(place.env) ?? "", /version 7/, "its newest decide, whatever their layout");
  });
});
