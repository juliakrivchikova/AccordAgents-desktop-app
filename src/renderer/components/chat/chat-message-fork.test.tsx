import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { FORK_FROM_HERE_COMPACTED, FORK_FROM_HERE_OUTDATED_MACHINE } from "../../../shared/forkToNewChat";
import type { ChatMessage, Conversation } from "../../../shared/types";
import { ChatMessageForkButton, ChatMessageForkContext, type ChatMessageFork } from "./chat-message-fork";
import { messageForkCheck } from "./use-fork-to-new-chat";

const line = (id: string, role: string, metadata?: object): ChatMessage =>
  ({ id, role, content: id, createdAt: "2026-12-18T00:00:00.000Z", status: "done", ...(role === "participant" ? { participantId: "m" } : {}), metadata }) as ChatMessage;

test("Fork from here: under her message to one member and a reply that ended a turn; refused at a Claude Code turn compacted after; a button disabled with why", async () => {
  const to = (ids: string[]) => ({ deliveryTargets: ids });
  const messages = [line("u1", "user", to(["m"])), line("r1", "participant", { workedMs: 1 }), line("c1", "system", { compaction: { participantId: "m", outcome: "completed" } }),
    line("u2", "user", to(["m"])), line("r2", "participant", { workedMs: 1 }), line("u3", "user", to(["m", "x"]))];
  const chat = { id: "c", kind: "chat", messages, metadata: { participants: [{ id: "m", handle: "main", roleConfigId: "r", kind: "claude-code" }], participantSessions: [{ participantId: "m", sessionId: "s" }] } } as unknown as Conversation;
  const check = (id: string) => messageForkCheck(chat, messages.find((message) => message.id === id)!, [], {} as never, new Map());
  assert.deepEqual(["u1", "r1", "u2", "r2", "u3", "c1"].map(check), [
    { participantId: "m", kind: "user" }, { participantId: "m", kind: "reply", reason: FORK_FROM_HERE_COMPACTED },
    { participantId: "m", kind: "user", reason: FORK_FROM_HERE_COMPACTED }, { participantId: "m", kind: "reply" }, undefined, undefined
  ]);
  const continued = [...messages.slice(0, 4), line("r2", "participant", { turnContinues: true, sessionCut: { sessionId: "s", at: "a" } }), line("u4", "user", to(["m"])), line("r4", "participant", { workedMs: 1 })];
  assert.deepEqual(["r2", "r4"].map((id) => messageForkCheck({ ...chat, messages: continued }, continued.find((message) => message.id === id)!, [], {} as never, new Map())),
    [undefined, { participantId: "m", kind: "reply" }], "not under a part of a turn that went on in the next reply; under the one that ended it");
  const boxed = { ...chat, metadata: { ...chat.metadata, participants: [{ id: "m", handle: "main", roleConfigId: "r", kind: "codex-cli", homeMachineId: "box" }] } } as Conversation;
  const onBox = (exactCut: string, id: string) => messageForkCheck(boxed, messages.find((message) => message.id === id)!, [], {} as never, new Map([["box", { forkToNewChatSupported: true, exactForkCutSupported: exactCut === "supported" }]]))?.reason;
  assert.deepEqual([onBox("outdated", "u1"), onBox("outdated", "r2"), onBox("supported", "r2")], [FORK_FROM_HERE_OUTDATED_MACHINE, FORK_FROM_HERE_OUTDATED_MACHINE, undefined],
    "a machine whose program would copy past the message: on every message of its member");
  const forked: string[] = [];
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (reason?: string) => act(async () => {
    const fork: ChatMessageFork = { check: () => ({ participantId: "m", kind: "reply", ...(reason ? { reason } : {}) }), fork: (message) => { forked.push(message.id); } };
    root.render(<ChatMessageForkContext.Provider value={fork}><ChatMessageForkButton message={messages[4]!} /></ChatMessageForkContext.Provider>);
  });
  await render(FORK_FROM_HERE_COMPACTED);
  const button = () => container.querySelector<HTMLButtonElement>("[data-testid='message-fork']")!;
  assert.deepEqual([button().getAttribute("aria-label"), button().disabled], ["Fork from here", true]);
  await render();
  await act(async () => { button().click(); });
  assert.deepEqual(forked, ["r2"]);
  await act(async () => { root.unmount(); });
});
