import assert from "node:assert/strict";
import test from "node:test";
import { hubTurnRunId } from "../../shared/hubOps";
import { turnOf } from "./operations";

const members = [{ id: "p-1" }, { id: "p-1-2" }];

test("a turn is known by its row, or by the name of its run", () => {
  const runId = hubTurnRunId("m1", "p-1-2");
  const turn = { runId, rowRunId: runId, messageId: "m1", participantId: "p-1-2" };
  assert.deepEqual(turnOf({ runId }, members), turn);
  assert.deepEqual(turnOf({ runId: "own", sourceMessageId: "m2", participantId: "p-1" }, members), { runId: "turn-own", rowRunId: "own", messageId: "m2", participantId: "p-1" });
  assert.equal(turnOf({ runId: "own" }, members), undefined);
});
