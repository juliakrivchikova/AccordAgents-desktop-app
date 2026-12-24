import assert from "node:assert/strict";
import test from "node:test";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../shared/agentPermissions";
import { answeredThroughGoOnLines, buildSessionsViewIndex, memberSessionMessages, sessionsAnsweredMemberOf } from "../../shared/mainSession";
import type { ChatMessage } from "../../shared/types";
import { chatParts } from "./chat/test/chatParts";
import { chatParticipant, selfCompactingChat, waitFor } from "./chat/test/compactionFixtures";

const ASKS = { permissions: normalizeChatAgentPermissions({ ...defaultChatAgentPermissions(), requestParticipants: "allow", requestCompaction: "allow" }) };

/** nimo asks the main session; `joined`: the User writes to it while it
 *  answers; `compacts`: it compacts its own context before its last words. */
async function answered(options: { joined: boolean; compacts: boolean }) {
  let release = (): void => undefined;
  let finish = (): void => undefined;
  const held = new Promise<void>((resolve) => { finish = resolve; });
  const compactsOn = options.compacts ? (options.joined ? 2 : 1) : 0;
  const lastCall = 1 + Number(options.joined) + Number(options.compacts);
  const chat = selfCompactingChat({
    participant: { id: "main", handle: "main", kind: "claude-code", ...ASKS },
    others: [chatParticipant({ id: "nimo", handle: "nimo", ...ASKS })],
    turn: async ({ participantId, actor, service, call, options: { warm } }) => {
      if (participantId === "nimo") {
        if (call === 1) await service.requestParticipantsFromTool(actor, { requests: [{ target: "main", prompt: "What about #280?" }] });
        return "Asked.";
      }
      if (call === 1 && options.joined) {
        await new Promise<void>((resolve) => { release = resolve; });
        return { content: "Looking at #280.", turnContinues: true };
      }
      if (call === compactsOn) {
        // The CLI took the message: the member's tools act for its reply.
        (warm as { onReplyStarted?: () => void } | undefined)?.onReplyStarted?.();
        const grant = chatParts(service).appMcpGrants.lastAppMcpGrants.get(`${chat.conversation.id}:main`);
        await service.requestSelfCompactionFromTool({ ...actor, ...grant, capabilities: actor.capabilities }, { instructions: "Go on." });
        return "Compacting first.";
      }
      await held;
      return "It does not look like one of us.";
    }
  });
  const mainPrompts = (): number => chat.prompts.filter((item) => item.participantId === "main").length;
  const view = () => {
    const messages: ChatMessage[] = chat.storage.current.messages;
    const index = buildSessionsViewIndex(messages, "main");
    const reply = messages.filter((message) => message.role === "participant" && message.participantId === "main").at(-1)!;
    const request = messages.find((message) => message.metadata?.participantRequest)!.metadata!.participantRequest!;
    // The phone's copy: the lines the app wrote for the member are not on it.
    const phone = messages.filter((message) => message.role !== "system").map((message) => {
      const answersMessageId = answeredThroughGoOnLines(messages, message);
      return answersMessageId ? { ...message, metadata: { ...message.metadata, answersMessageId } } as ChatMessage : message;
    });
    return {
      status: reply.status, content: reply.content, closesRequest: request.items[0]!.replyMessageId === reply.id,
      foldedFor: sessionsAnsweredMemberOf(reply, index),
      foldedForOnPhone: sessionsAnsweredMemberOf(phone.find((message) => message.id === reply.id)!, buildSessionsViewIndex(phone, "main")),
      inNimosSession: memberSessionMessages(messages, "nimo", index).some((message) => message.id === reply.id)
    };
  };
  await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "ask-run", content: "@nimo ask main" });
  if (options.joined) {
    await waitFor(() => mainPrompts() === 1, 5_000);
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@main whose IP is this?" });
    await waitFor(() => mainPrompts() === 2, 5_000);
    release();
    await waitFor(() => chat.replies().some((message) => message.content === "Looking at #280."), 5_000);
  }
  await waitFor(() => mainPrompts() === lastCall, 5_000);
  const during = view();
  finish();
  await waitFor(() => chat.storage.current.metadata.running === false, 8_000);
  return { during, after: view() };
}

for (const compacts of [false, true]) {
  const how = compacts ? ", through a compaction of its own" : "";
  test(`the main session's reply to the User that joined its answer to a member stays whole on the main timeline once it ends${how}`, async () => {
    const { during, after } = await answered({ joined: true, compacts });
    assert.deepEqual([during.status, during.foldedFor, during.foldedForOnPhone], ["pending", undefined, undefined]);
    assert.deepEqual(after, {
      status: "done", content: "It does not look like one of us.", closesRequest: true, foldedFor: undefined, foldedForOnPhone: undefined, inNimosSession: true
    });
  });
}

test("the main session's answer to a member alone is a Replied row from its first token after a compaction of its own too", async () => {
  const { during, after } = await answered({ joined: false, compacts: true });
  assert.deepEqual([during.status, during.foldedFor, during.foldedForOnPhone, during.inNimosSession], ["pending", "nimo", "nimo", true]);
  assert.deepEqual([after.status, after.closesRequest, after.foldedFor, after.foldedForOnPhone], ["done", true, "nimo", "nimo"]);
});

/** The main session gives nimo three tasks to take now, one after another,
 *  while it works: one turn takes them all, compacts its own context, asks
 *  the main session and ends. `joinedAgain`: the User writes to nimo while it
 *  goes on with the answer. */
for (const joinedAgain of [false, true]) {
  const how = joinedAgain ? ", and a message of the User's joined the turn its answer resumed" : "";
  test(`tasks delivered now that one turn took all end once their member is done, through a compaction and a question of its own${how}`, async () => {
    const gates = [1, 2, 3].map(() => { let open = (): void => undefined; return { opened: new Promise<void>((resolve) => { open = resolve; }), open: () => open() }; });
    const nimoPrompts = (): number => chat.prompts.filter((item) => item.participantId === "nimo").length;
    let answering = (): void => undefined;
    const chat = selfCompactingChat({
      participant: { id: "nimo", handle: "nimo", kind: "claude-code", ...ASKS },
      others: [chatParticipant({ id: "main", handle: "main", ...ASKS })],
      turn: async ({ participantId, prompt, actor, service, call, options: { warm } }) => {
        if (participantId === "main") {
          if (call > 1) return /Which PR/.test(prompt) ? "#280." : "Noted.";
          for (const [index, prompt] of ["Review it.", "Look at the tests too.", "No review request."].entries()) {
            await service.requestParticipantsFromTool({ ...actor }, { requests: [{ target: "nimo", prompt }], deliver: "now" });
            await waitFor(() => nimoPrompts() === index + 1, 5_000);
          }
          return "Asked.";
        }
        (warm as { onReplyStarted?: () => void } | undefined)?.onReplyStarted?.();
        const grant = chatParts(service).appMcpGrants.lastAppMcpGrants.get(`${chat.conversation.id}:nimo`);
        if (call < 3) {
          await gates[call - 1]!.opened;
          return { content: `Part ${call}.`, turnContinues: true };
        }
        if (call === 3) {
          await service.requestSelfCompactionFromTool({ ...actor, ...grant, capabilities: actor.capabilities }, { instructions: "Go on." });
          return "Compacting first.";
        }
        if (call === 4) {
          await service.requestParticipantsFromTool({ ...actor, ...grant, capabilities: actor.capabilities }, { requests: [{ target: "main", prompt: "Which PR?" }] });
          return "I asked which PR.";
        }
        if (call === 5 && joinedAgain) {
          await new Promise<void>((resolve) => { answering = resolve; });
          return { content: "On #280.", turnContinues: true };
        }
        return "Done with #280.";
      }
    });
    chat.storage.current.metadata.mainSessionParticipantId = "main";
    const tasks = () => (chat.storage.current.messages as ChatMessage[]).flatMap((message) => message.metadata?.participantRequest?.requesterParticipantId === "main" ? message.metadata.participantRequest.items : []);
    const said = (id: string | undefined) => (chat.storage.current.messages as ChatMessage[]).find((message) => message.id === id)?.content;
    await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "ask-run", content: "@main have it reviewed" });
    await waitFor(() => nimoPrompts() === 3, 8_000);
    gates.forEach((gate) => gate.open());
    if (joinedAgain) {
      await waitFor(() => nimoPrompts() === 5, 8_000);
      await chat.service.sendMessage({ conversationId: chat.conversation.id, runId: "user-run", content: "@nimo mind the note" });
      await waitFor(() => nimoPrompts() === 6, 8_000);
      answering();
    }
    await waitFor(() => tasks().length === 3 && chat.replies().some((message) => message.content === "Done with #280.") && chat.storage.current.metadata.running === false, 8_000);
    await waitFor(() => tasks().every((item) => item.status !== "running"), 3_000).catch(() => undefined);
    assert.deepEqual(tasks().map((item) => [item.status, said(item.replyMessageId)]), [
      ["answered", "I asked which PR."], ["answered", "I asked which PR."], ["answered", "Done with #280."]
    ]);
    assert.equal(chatParts(chat.service).requestSettling.waitingTaskCount(), 0);
  });
}
