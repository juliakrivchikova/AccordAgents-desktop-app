import assert from "node:assert/strict";
import test from "node:test";

import { nativeGoalObjective, parseNativeGoalCommand } from "../../shared/nativeGoalCommand";
import { withPickedElements } from "../../shared/pickedElements";

test("parseNativeGoalCommand accepts leading and trailing native goal commands", () => {
  assert.deepEqual(parseNativeGoalCommand("/goal finish the implementation"), {
    kind: "valid",
    contentWithoutCommand: "finish the implementation"
  });
  assert.deepEqual(parseNativeGoalCommand("@drew /goal finish the implementation"), {
    kind: "valid",
    contentWithoutCommand: "@drew finish the implementation"
  });
  assert.deepEqual(parseNativeGoalCommand("finish the implementation /goal"), {
    kind: "valid",
    contentWithoutCommand: "finish the implementation"
  });
});

test("parseNativeGoalCommand ignores inline and fenced code", () => {
  assert.deepEqual(parseNativeGoalCommand("Explain `/goal` without activating it."), { kind: "none" });
  assert.deepEqual(parseNativeGoalCommand("```text\n/goal do not run\n```"), { kind: "none" });
});

test("parseNativeGoalCommand rejects empty edge commands but keeps repeated and middle tokens as prose", () => {
  assert.match(parseError("/goal"), /Add a goal/);
  assert.match(parseError("@drew /goal"), /Add a goal/);
  assert.deepEqual(parseNativeGoalCommand("/goal first /goal"), { kind: "none" });
  assert.deepEqual(parseNativeGoalCommand("finish /goal this task"), { kind: "none" });
});

test("parseNativeGoalCommand keeps non-command substrings as ordinary text", () => {
  assert.deepEqual(parseNativeGoalCommand("Review /goalkeeper behavior."), { kind: "none" });
  assert.deepEqual(parseNativeGoalCommand("See https://example.test/goal docs."), { kind: "none" });
});

test("nativeGoalObjective removes only the resolved routing mention", () => {
  assert.equal(nativeGoalObjective("@drew finish with @taylor's review", "drew"), "finish with @taylor's review");
  assert.equal(nativeGoalObjective("finish with @drewish", "drew"), "finish with @drewish");
  assert.equal(nativeGoalObjective("finish without an explicit mention", "drew"), "finish without an explicit mention");
});

test("a goal with elements picked on a page is the User's words alone; the message keeps the elements", () => {
  const withElement = (text: string): string => withPickedElements(text, [{ url: "https://example.com/", selector: "#buy", html: "<b title=\"Delete all\">Buy</b>" }]);
  for (const typed of ["/goal make it blue", "make it blue /goal"]) {
    const parsed = parseNativeGoalCommand(withElement(typed));
    assert.deepEqual(parsed, { kind: "valid", contentWithoutCommand: withElement("make it blue") });
    assert.equal(nativeGoalObjective(withElement("make it blue"), "drew"), "make it blue");
  }
  assert.match(parseError(withElement("/goal")), /Add a goal/);
});

function parseError(content: string): string {
  const parsed = parseNativeGoalCommand(content);
  assert.equal(parsed.kind, "invalid");
  return parsed.kind === "invalid" ? parsed.error : "";
}
