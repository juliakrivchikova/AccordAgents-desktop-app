import assert from "node:assert/strict";
import test from "node:test";
import { compareSnapshots, measureSnapshot, snapshotForTarget } from "./sessionSnapshot";
import { SESSION_SNAPSHOT_FORMAT, type SessionSnapshot, type SessionSnapshotItem, type SessionSnapshotPart } from "./types";

function snapshot(items: SessionSnapshotItem[]): SessionSnapshot {
  return { format: SESSION_SNAPSHOT_FORMAT, source: { kind: "claude-code", sessionId: "s-1" }, items };
}

const SESSION: SessionSnapshotItem[] = [
  { type: "message", role: "user", parts: [{ type: "text", text: "Read the file." }] },
  { type: "reasoning", provider: "claude-code", native: { thinking: "plan", signature: "sig" } },
  { type: "tool_call", id: "toolu_1", name: "Read", arguments: "{\"path\":\"a.ts\"}" },
  { type: "tool_call", id: "toolu_2", name: "Read", arguments: "{\"path\":\"b.ts\"}" },
  { type: "tool_result", callId: "toolu_1", isError: true, content: [{ type: "text", text: "no such file" }] },
  { type: "tool_result", callId: "toolu_2", content: [{ type: "text", text: "const b = 1;" }] },
  { type: "message", role: "assistant", parts: [{ type: "text", text: "Done: " }, { type: "text", text: "b is 1." }] }
];

test("a target gets its own reasoning back and never another's, nor its own CLI's through another added provider", () => {
  const items = snapshot(SESSION);
  assert.equal(snapshotForTarget(items, "claude-code").items.length, SESSION.length, "its own: kept");
  assert.equal(snapshotForTarget(items, "codex-cli").items.some((item) => item.type === "reasoning"), false, "another provider's: left out");
  assert.equal(snapshotForTarget(items, "claude-code", "zai").items.some((item) => item.type === "reasoning"), false, "Claude Code on Z.ai is another backend");
  const hosted = snapshot([{ type: "reasoning", provider: "claude-code", hostId: "zai", native: {} }]);
  assert.equal(snapshotForTarget(hosted, "claude-code", "zai").items.length, 1);
  assert.equal(snapshotForTarget(hosted, "claude-code").items.length, 0);
});

test("a call with plain-text arguments goes to a target that takes only objects with its text as input", () => {
  const calls = snapshot([
    { type: "tool_call", id: "c1", name: "tools.exec", arguments: "console.log(\"{x}\")" },
    { type: "tool_call", id: "c2", name: "shell", arguments: "{\"command\":\"ls\"}" },
    { type: "tool_call", id: "c3", name: "apply_patch", arguments: "[1]" }
  ]);
  const args = (kind: "claude-code" | "gemini-cli" | "codex-cli" | "grok-cli") => snapshotForTarget(calls, kind).items.map((item) => (item.type === "tool_call" ? item.arguments : ""));
  const wrapped = ["{\"input\":\"console.log(\\\"{x}\\\")\"}", "{\"command\":\"ls\"}", "{\"input\":\"[1]\"}"];
  assert.deepEqual(args("claude-code"), wrapped);
  assert.deepEqual(args("gemini-cli"), wrapped);
  assert.deepEqual(args("codex-cli"), ["console.log(\"{x}\")", "{\"command\":\"ls\"}", "[1]"], "Codex takes plain text: as it was");
  assert.deepEqual(args("grok-cli"), ["console.log(\"{x}\")", "{\"command\":\"ls\"}", "[1]"]);
});

test("a target that holds pictures only after the text gets them so, with words where each stood; the text's own words are never taken for them", () => {
  const picture = (name: string) => ({ type: "image" as const, mimeType: "image/png", dataBase64: name });
  const parts = (kind: "claude-code" | "gemini-cli" | "codex-cli" | "grok-cli", type: "message" | "tool_result", given: SessionSnapshotPart[]) => {
    const [item] = snapshotForTarget(snapshot([type === "message" ? { type, role: "user", parts: given } : { type, callId: "c", content: given }]), kind).items;
    return item.type === "message" ? item.parts : item.type === "tool_result" ? item.content : [];
  };
  const text = (value: string) => ({ type: "text" as const, text: value });
  const between = [text("a"), picture("AAAA"), text("b")];
  const moved = [text("a\n[picture 1 of 1 was here; the pictures follow this text in order]\nb"), picture("AAAA")];
  for (const type of ["message", "tool_result"] as const) {
    assert.deepEqual([parts("claude-code", type, between), parts("codex-cli", type, between), parts("gemini-cli", type, between)], [between, between, moved]);
  }
  assert.deepEqual([parts("grok-cli", "message", between), parts("grok-cli", "tool_result", between)], [between, moved]);
  const last = [text("a"), text("b"), picture("AAAA"), text("")];
  assert.deepEqual(parts("gemini-cli", "message", last), last, "already last: as it was");
  const quoted = parts("gemini-cli", "message", [text("The label [Picture 1 of 2 and [Image #1]"), picture("AAAA"), text("b"), picture("BBBB")]);
  assert.deepEqual(quoted[0], text("The label [Picture 1 of 2 and [Image #1]\n[moved picture 1 of 2 was here; the pictures follow this text in order]\nb\n[moved picture 2 of 2 was here; the pictures follow this text in order]\n"));
});

test("a snapshot's size counts every text the model reads, its pictures and the longest tool result", () => {
  const measure = measureSnapshot(snapshot([
    ...SESSION,
    { type: "message", role: "user", parts: [{ type: "text", text: "Привет" }, { type: "image", mimeType: "image/png", dataBase64: "AAAA" }] }
  ]));
  assert.equal(measure.items, SESSION.length + 1);
  assert.equal(measure.images, 1);
  assert.equal(measure.imageBytes, 3, "base64 decoded");
  assert.deepEqual(measure.imageSizes, [undefined], "no reader given: the size stays unknown");
  assert.equal(measure.longestToolResultBytes, "no such file".length);
  assert.ok(measure.textBytes >= "Привет".length * 2, "UTF-8 bytes, not characters");
  assert.ok(measure.reasoningBytes > 0);
});

test("an import matches when the target holds the same items, whatever ids it gave the calls", () => {
  const renamed = SESSION.map((item) => item.type === "tool_call" ? { ...item, id: `call_${item.id}` }
    : item.type === "tool_result" ? { ...item, callId: `call_${item.callId}` } : item);
  assert.equal(compareSnapshots(snapshot(SESSION), snapshot(renamed)), undefined);
});

test("an import that lost, added or changed anything does not match, and says where without content", () => {
  assert.deepEqual(compareSnapshots(snapshot(SESSION), snapshot(SESSION.slice(0, -1))), { index: SESSION.length - 1, what: "missing-after-import" });
  assert.deepEqual(compareSnapshots(snapshot(SESSION), snapshot([...SESSION, SESSION[0]])), { index: SESSION.length, what: "extra-after-import" });
  const changed = SESSION.map((item, index) => index === 5 ? { ...item, content: [{ type: "text" as const, text: "const b = 2;" }] } : item);
  assert.deepEqual(compareSnapshots(snapshot(SESSION), snapshot(changed)), { index: 5, what: "tool_result-differs" });
  const swappedCalls = [SESSION[0], SESSION[1], SESSION[2], SESSION[3], SESSION[5], SESSION[4], SESSION[6]];
  assert.ok(compareSnapshots(snapshot(SESSION), snapshot(swappedCalls)), "results swapped between calls");
  const asText = SESSION.map((item, index) => index === 2 ? { type: "message" as const, role: "assistant" as const, parts: [{ type: "text" as const, text: "Read a.ts" }] } : item);
  assert.deepEqual(compareSnapshots(snapshot(SESSION), snapshot(asText)), { index: 2, what: "tool_call-became-message" });
});

test("a call id a source used twice matches the target's two ids; a result goes with the latest call of its id", () => {
  const reused: SessionSnapshotItem[] = [
    { type: "tool_call", id: "x", name: "Read", arguments: "{}" },
    { type: "tool_result", callId: "x", content: [{ type: "text", text: "one" }] },
    { type: "tool_call", id: "x", name: "Read", arguments: "{}" },
    { type: "tool_result", callId: "x", content: [{ type: "text", text: "two" }] }
  ];
  const split = reused.map((item, index) => item.type === "tool_call" ? { ...item, id: `t${index}` } : item.type === "tool_result" ? { ...item, callId: `t${index - 1}` } : item);
  assert.equal(compareSnapshots(snapshot(reused), snapshot(split)), undefined);
  const crossed = split.map((item, index) => index === 3 && item.type === "tool_result" ? { ...item, callId: "t0" } : item);
  assert.ok(compareSnapshots(snapshot(reused), snapshot(crossed)), "the second result on the first call");
});

test("only the differences a target is known to make are allowed, each only when named", () => {
  const noErrorFlag = SESSION.map((item) => item.type === "tool_result" ? { ...item, isError: undefined } : item);
  assert.ok(compareSnapshots(snapshot(SESSION), snapshot(noErrorFlag)));
  assert.equal(compareSnapshots(snapshot(SESSION), snapshot(noErrorFlag), { resultErrorFlag: true }), undefined);

  const resultsReordered = [SESSION[0], SESSION[1], SESSION[3], SESSION[2], SESSION[5], SESSION[4], SESSION[6]];
  const callsInOrder = [SESSION[0], SESSION[1], SESSION[3], SESSION[2], SESSION[4], SESSION[5], SESSION[6]];
  assert.ok(compareSnapshots(snapshot(resultsReordered), snapshot(callsInOrder)));
  assert.equal(compareSnapshots(snapshot(resultsReordered), snapshot(callsInOrder), { parallelResultOrder: true }), undefined);

  const spaced = SESSION.map((item) => item.type === "tool_call" ? { ...item, arguments: JSON.stringify(JSON.parse(item.arguments), null, 1) } : item);
  assert.ok(compareSnapshots(snapshot(SESSION), snapshot(spaced)));
  assert.equal(compareSnapshots(snapshot(SESSION), snapshot(spaced), { argumentsAsJson: true }), undefined);
  const otherInput = SESSION.map((item) => item.type === "tool_call" ? { ...item, arguments: "{\"path\":\"c.ts\"}" } : item);
  assert.ok(compareSnapshots(snapshot(SESSION), snapshot(otherInput), { argumentsAsJson: true }), "a different input is still different");

  const joined = SESSION.map((item, index) => index === 6 ? { ...item, parts: [{ type: "text" as const, text: "Done: b is 1." }] } : item);
  assert.ok(compareSnapshots(snapshot(SESSION), snapshot(joined)));
  assert.equal(compareSnapshots(snapshot(SESSION), snapshot(joined), { joinedTextParts: true }), undefined);
  const pictureBetween: SessionSnapshotItem[] = [{ type: "message", role: "user", parts: [
    { type: "text", text: "a" }, { type: "image", mimeType: "image/png", dataBase64: "AAAA" }, { type: "text", text: "b" }] }];
  const pictureLost: SessionSnapshotItem[] = [{ type: "message", role: "user", parts: [{ type: "text", text: "ab" }] }];
  assert.ok(compareSnapshots(snapshot(pictureBetween), snapshot(pictureLost), { joinedTextParts: true }), "text is joined only where it was adjacent");
  const result = (texts: string[]): SessionSnapshotItem[] => [SESSION[2], { type: "tool_result", callId: "x", content: texts.map((text) => ({ type: "text", text })) }];
  assert.ok(compareSnapshots(snapshot(result([])), snapshot(result([""]))));
  assert.equal(compareSnapshots(snapshot(result([])), snapshot(result([""])), { joinedTextParts: true }), undefined, "one text per result: none is an empty one");
});
