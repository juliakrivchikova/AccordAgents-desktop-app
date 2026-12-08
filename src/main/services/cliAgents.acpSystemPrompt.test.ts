import assert from "node:assert/strict";
import test from "node:test";
import { acpSystemPromptParams, acpSystemPromptWay, newSessionWithInstructions } from "./cliAgents/acp/acpSystemPrompt";

/**
 * How an ACP agent takes a member's instructions, in the User's order
 * (2026-12-06): ACP's own systemPrompt first, then the agent's own field,
 * then the first message.
 */

test("ACP's own systemPrompt comes first; else Antigravity's declared field, Grok's rules from 1.0.104; else none", () => {
  const standard = { agentCapabilities: { sessionCapabilities: { systemPrompt: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } } };
  assert.equal(acpSystemPromptWay(standard, "antigravity"), "acp");
  assert.equal(acpSystemPromptWay({ ...standard, _meta: { agentVersion: "1.0.104" } }, "grok"), "acp");
  assert.equal(acpSystemPromptWay({ agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } } }, "antigravity"), "antigravity");
  assert.equal(acpSystemPromptWay({ agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: false } } } } }, "antigravity"), undefined);
  assert.equal(acpSystemPromptWay({ protocolVersion: 1 }, "antigravity"), undefined);
  for (const [version, way] of [["1.0.104", "grok-rules"], ["1.0.105-beta.1", "grok-rules"], ["1.1.0", "grok-rules"], ["2.0.0", "grok-rules"], ["1.0.103", undefined], ["0.9.200", undefined], ["dev", undefined]] as const) {
    assert.equal(acpSystemPromptWay({ _meta: { agentVersion: version } }, "grok"), way, version);
  }
  assert.equal(acpSystemPromptWay(undefined, "grok"), undefined);
});

test("each way's params for session/new", () => {
  assert.deepEqual(acpSystemPromptParams("acp", "I"), { params: { systemPrompt: { mode: "append", content: [{ type: "text", text: "I" }] } }, meta: {} });
  assert.deepEqual(acpSystemPromptParams("antigravity", "I"), { params: {}, meta: { antigravity: { systemPrompt: { append: "I" } } } });
  assert.deepEqual(acpSystemPromptParams("grok-rules", "I"), { params: {}, meta: { rules: "I" } });
});

test("a session refused with its instructions as params (-32602) is made again without them; any other failure is the session's", async () => {
  const asked: unknown[] = [];
  const refusedWith: unknown[] = [];
  const refusing = async (given?: unknown) => {
    asked.push(given);
    if (given) throw Object.assign(new Error("Invalid params"), { code: -32602 });
    return "session";
  };
  assert.deepEqual(await newSessionWithInstructions(refusing, "antigravity", "I", (error) => refusedWith.push(error)), { opened: "session", took: false });
  assert.equal(asked.length, 2);
  assert.equal(refusedWith.length, 1);

  const failing = async () => { throw Object.assign(new Error("down"), { code: -32603 }); };
  await assert.rejects(newSessionWithInstructions(failing, "antigravity", "I", () => undefined), /down/);

  const plain: unknown[] = [];
  const open = async (given?: unknown) => { plain.push(given); return "session"; };
  assert.deepEqual(await newSessionWithInstructions(open, undefined, "I", () => undefined), { opened: "session", took: false });
  assert.deepEqual(await newSessionWithInstructions(open, "grok-rules", "  ", () => undefined), { opened: "session", took: false });
  assert.deepEqual(await newSessionWithInstructions(open, "grok-rules", "I", () => undefined), { opened: "session", took: true });
  assert.deepEqual(plain, [undefined, undefined, { params: {}, meta: { rules: "I" } }]);
});
