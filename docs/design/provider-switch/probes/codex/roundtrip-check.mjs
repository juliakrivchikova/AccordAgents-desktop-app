// Round trip: fixture -> inject into Codex -> rollout -> export (neutral view) -> fixture terms.
//
//   node roundtrip-check.mjs <export-*.neutral.json from an import run>
//
// Codex's own preamble (provider_context) and the items of later turns are set aside; the
// imported part must equal the fixture item by item (reasoning is reported separately,
// since Codex cannot carry another provider's reasoning: see step0-codex.md).
import fs from "node:fs";
import { FIXTURE } from "./fixture-items.mjs";
import { canonical } from "./compare.mjs";

const exported = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const conversation = exported.filter((item) => item.type !== "provider_context");
const expected = FIXTURE.items.filter((item) => item.type !== "reasoning").map((item) => {
  if (item.type === "message") return { type: "message", role: item.role, parts: item.parts.map((part) => part.type === "image" ? { type: "image" } : { type: "text", text: part.text }) };
  if (item.type === "tool_call") return { type: "tool_call", id: item.id, name: item.name, arguments: item.arguments };
  if (item.type === "tool_result") return { type: "tool_result", callId: item.callId, content: item.content.map((part) => ({ type: "text", text: part.text })) };
  return item;
});
const actual = conversation.slice(0, expected.length).map((item) => {
  if (item.type === "message") return { ...item, parts: item.parts.map((part) => part.type === "image" ? { type: "image" } : part) };
  if (item.type === "tool_result") return { type: "tool_result", callId: item.callId, content: item.content };
  return item;
});
const mismatches = expected.map((item, index) => canonical(item) === canonical(actual[index]) ? null : { index, expected: item, actual: actual[index] }).filter(Boolean);
console.log(JSON.stringify({
  importedItems: expected.length,
  equal: mismatches.length === 0,
  mismatches,
  lostFromFixture: { isErrorFlag: FIXTURE.items.filter((item) => item.isError).length, reasoning: FIXTURE.items.filter((item) => item.type === "reasoning").length },
  afterImport: conversation.slice(expected.length).map((item) => `${item.type}${item.role ? `:${item.role}` : ""}`)
}, null, 2));
