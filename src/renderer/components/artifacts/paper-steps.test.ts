import assert from "node:assert/strict";
import test from "node:test";

import type { ChatComment } from "../../../shared/types";
import { dropPaperStep, lastPaperStep, recordComments } from "./paper-steps";

const conversationId = "chat";
const comment = (paper: string, id: string, text = "Why?"): ChatComment => ({
  id, to: "main", text, createdAt: "2027-01-01T10:00:00.000Z",
  place: { kind: "artifact", artifactId: paper, name: "Plan", version: 1, passage: { from: 0, to: 4, quote: "Text", before: "", after: "" } }
});

test("⌘Z goes back over each change of a waiting comment, and over none once they are sent", () => {
  const [first, reworded] = [comment("a", "1"), comment("a", "1", "Why so?")];
  recordComments({ conversationId, action: "save", comment: first }, [], { waiting: [first], sent: [] });
  recordComments({ conversationId, action: "save", comment: reworded }, [first], { waiting: [reworded], sent: [] });
  recordComments({ conversationId, action: "save", comment: reworded }, [reworded], { waiting: [reworded], sent: [] });
  const shown = { ...reworded, images: [{ id: "picture" }] as ChatComment["images"] };
  recordComments({ conversationId, action: "save", comment: shown }, [reworded], { waiting: [shown], sent: [] });
  dropPaperStep("a", lastPaperStep("a")!);
  assert.deepEqual(lastPaperStep("a"), { kind: "comment", before: first, after: reworded }, "a picture put on it is a change too");
  recordComments({ conversationId, action: "remove", id: "1" }, [reworded], { waiting: [], sent: [] });
  for (const [before, after] of [[reworded, undefined], [first, reworded], [undefined, first]]) {
    const step = lastPaperStep("a")!;
    assert.deepEqual(step, { kind: "comment", before, after });
    dropPaperStep("a", step);
  }
  assert.equal(lastPaperStep("a"), undefined);
});

test("only what was really sent ends the steps, in its own paper", () => {
  const [here, there] = [comment("b", "2"), comment("c", "3")];
  for (const one of [here, there]) recordComments({ conversationId, action: "save", comment: one }, [], { waiting: [one], sent: [] });
  // Send all where she did not confirm one of them: nothing went.
  recordComments({ conversationId, action: "send", runId: "r", batch: "b" }, [here, there], { waiting: [here, there], sent: [] });
  assert.ok(lastPaperStep("b") && lastPaperStep("c"));
  recordComments({ conversationId, action: "send", runId: "r", comment: here }, [here, there], { waiting: [there], sent: [here] });
  assert.deepEqual([lastPaperStep("b"), lastPaperStep("c")?.kind], [undefined, "comment"]);
});

test("a comment she deletes while another batch goes out is one step", () => {
  const [here, there] = [comment("d", "4"), comment("e", "5")];
  recordComments({ conversationId, action: "remove", id: "4" }, [here, there], { waiting: [there], sent: [] });
  const step = lastPaperStep("d")!;
  recordComments({ conversationId, action: "send", runId: "r", batch: "e" }, [here, there], { waiting: [], sent: [there] });
  assert.equal(lastPaperStep("d"), step);
});
