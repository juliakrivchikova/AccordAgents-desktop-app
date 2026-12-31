import assert from "node:assert/strict";
import test from "node:test";
import { create } from "react-test-renderer";

import { setActiveLocale } from "../../../shared/i18n";
import { ChatSessionsActivityRow } from "./chat-activity-rows";
import { activity, hasClass, textOf } from "./chat-sessions-activity-fixtures.test";

test("in Chinese a step's command or description stays as its agent wrote it, in the row and in its tooltip; the app's own step is translated", () => {
  const shown = (label: string, detail?: string): string[] => {
    const root = create(<ChatSessionsActivityRow event={activity("a1", detail ? "command" : "tool", label, 0, detail)} />).root;
    const row = root.find(hasClass("chat-sessions-activity-row"));
    return [textOf(row), row.props.title];
  };
  try {
    for (const locale of ["zh-CN", "zh-TW"] as const) {
      setActiveLocale(locale);
      for (const words of ["Create the output folder", "Ran mkdir folder", "Clear cache", "Settings"]) assert.deepEqual(shown("Running command", words), [words, words]);
      assert.deepEqual(shown("Create the output folder"), ["Create the output folder", "Create the output folder"]);
      assert.match(shown("Thinking")[0]!, /\p{Script=Han}/u);
    }
  } finally {
    setActiveLocale("en");
  }
});
