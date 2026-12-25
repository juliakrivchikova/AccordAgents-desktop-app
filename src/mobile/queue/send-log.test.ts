import assert from "node:assert/strict";
import test from "node:test";
import type { Chat } from "../protocol/chats";
import { memoryDatabase, memoryLocal, settled } from "../storage/memory.test-helpers";
import type { NewEntry } from "./entry";
import { createSendLog, KEPT_FAILURES, type SendFailure } from "./send-log";

const UNREACHED = { cause: "network", reason: "Could not reach your server." } as const;
const REFUSED = { cause: "refused", reason: "This chat was removed." } as const;

const message = (eventId: string): NewEntry =>
  ({ eventId, conversationId: "chat-1", createdAt: "", kind: "message.created", payload: { content: eventId } });

/** The rows of the log as told now, and as another start of the app tells them. */
const logOver = (database = memoryDatabase(), chat?: Partial<Chat>) => {
  const deps = { database, local: memoryLocal(), chatOf: () => chat as Chat | undefined };
  const log = createSendLog(deps);
  const said = ({ text, count, cause }: SendFailure): string => `${text} ${count ?? 1} ${cause}`;
  return {
    log,
    now: () => log.failures.get().map(said),
    afterStart: async () => {
      await settled();
      const next = createSendLog(deps);
      await next.load();
      return next.failures.get().map(said);
    }
  };
};

test("what fails again and again is one row that stays where it was, and pushes no refusal out", async () => {
  const { log, now, afterStart } = logOver();
  log.note(message("lost"), REFUSED);
  for (let round = 0; round < KEPT_FAILURES; round += 1) for (const name of ["a", "b"]) log.note(message(name), UNREACHED);
  const expected = [`b ${KEPT_FAILURES} network`, `a ${KEPT_FAILURES} network`, "lost 1 refused"];
  assert.deepEqual(now(), expected);
  assert.deepEqual(await afterStart(), expected);
});

test("the tries today's app wrote one by one are one row too", async () => {
  const database = memoryDatabase();
  const one = { kind: "message.created", conversationId: "chat-1", ...UNREACHED } as const;
  await database.write(["sendFailures"], (transaction) => {
    for (const [index, text] of ["a", "b", "a", "b", "a"].entries()) transaction.put("sendFailures", { ...one, entryId: text, text, at: `2026-12-25T10:0${index}:00.000Z` });
  });
  const { log, now } = logOver(database);
  await log.load();
  assert.deepEqual(now(), ["b 2 network", "a 3 network"]);
  assert.deepEqual(log.failures.get().map(({ firstAt, at }) => [firstAt?.slice(14, 16), at.slice(14, 16)]), [["01", "03"], ["00", "04"]]);
});

test("a chat with a main session names nobody by a handle", () => {
  const members = [{ id: "m1", handle: "main" }, { id: "m2", handle: "codex-2", taskTitle: "Billing tests" }] as Chat["members"];
  const stop = (participantId: string): NewEntry =>
    ({ eventId: participantId, conversationId: "chat-1", createdAt: "", kind: "turn.stop", payload: { runId: "r", messageId: "m", participantId } });
  const textsIn = (chat: Partial<Chat>): string[] => {
    const { log } = logOver(memoryDatabase(), chat);
    ["m1", "m2"].forEach((id) => log.note(stop(id), REFUSED));
    return log.failures.get().map(({ text }) => text);
  };
  assert.deepEqual(textsIn({ members, mainSessionParticipantId: "m1" }), ["Stop Billing tests", "Stop"]);
  assert.deepEqual(textsIn({ members }), ["Stop @codex-2", "Stop @main"]);
});
