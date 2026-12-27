import assert from "node:assert/strict";
import test from "node:test";

import { accordLaunchCardForMessage } from "../../shared/accordLaunchCard";
import type { ChatMessage, ChatParticipantSession, Conversation } from "../../shared/types";
import {
  accordSkills, GENERIC_ROLE, mainSession, mainSessionChat, member, participantsOf, testService, waitFor
} from "./chat/test/mainSessionFixtures";

// Reported 2026-11-26: Codex was in the side panel's Agents list, yet Accord
// asked for "at least two members". An Accord the User starts may name an
// Agents-list CLI with no member yet; the member is made as the main
// session's member for a delegated task, then the Accord starts with it.

const REPO = "/work/app";

function chatWithAgents(extra: ReturnType<typeof member>[] = []): Conversation {
  const conversation = mainSessionChat([mainSession("claude-code"), ...extra], {
    subagentProviders: { entries: [{ kind: "codex-cli", model: "gpt-6.2-astra", reasoningEffort: "high" }] }
  });
  return { ...conversation, repoPath: REPO };
}

test("an Accord with an Agents-list CLI makes its member as for a delegated task, then asks the facilitator with it", async () => {
  const { service, storage, runs } = testService({ conversation: chatWithAgents(), userSkills: accordSkills() });
  const started = await service.startAccord({
    conversationId: "conversation-1",
    facilitatorParticipantId: "main-id",
    targetParticipantIds: [],
    targetProviderKinds: ["codex-cli"],
    subject: "Pick the database."
  });

  const added = participantsOf(storage.current).filter((participant) => participant.id !== "main-id");
  assert.equal(added.length, 1, "one member for the CLI");
  const [codex] = added;
  assert.equal(codex.kind, "codex-cli");
  assert.equal(codex.model, "gpt-6.2-astra", "the model set for it in the Agents list");
  assert.equal(codex.reasoningEffort, "high", "and its effort");
  assert.equal(codex.roleConfigId, GENERIC_ROLE.id);
  assert.equal(codex.delegatedByParticipantId, "main-id", "held to the main session, as a delegated member is");
  const sessions = storage.current.metadata.participantSessions as ChatParticipantSession[];
  assert.ok(sessions.some((session) => session.participantId === codex.id), "with its own new CLI session");

  const launch = storage.current.messages.find((message: ChatMessage) => message.id === started.sourceMessageId)!;
  assert.equal(launch.role, "user", "the User's launch");
  assert.deepEqual(accordLaunchCardForMessage(launch), { facilitator: "main", members: [codex.handle], subject: "Pick the database." });
  assert.ok(storage.current.messages.some((message: ChatMessage) => message.role === "system" && message.content === `Added @${codex.handle} to the chat for the Accord.`));
  assert.equal(storage.current.metadata.appToolApprovals, undefined, "no member request of the main session's is recorded: the User added it");
  await waitFor(() => runs.some((run) => run.participant.id === "main-id" && run.prompt.includes("/accord")));
});

test("a launch that is refused adds nobody, and a CLI that has a member by now is not added again", async () => {
  const noSubject = testService({ conversation: chatWithAgents(), userSkills: accordSkills() });
  await assert.rejects(noSubject.service.startAccord({
    conversationId: "conversation-1", facilitatorParticipantId: "main-id", targetParticipantIds: [], targetProviderKinds: ["codex-cli"], subject: "  "
  }), /Accord subject is required/);
  assert.equal(participantsOf(noSubject.storage.current).length, 1);

  const codexMember = member("codex-id", "codex", { delegatedByParticipantId: "main-id" });
  const taken = testService({ conversation: chatWithAgents([codexMember]), userSkills: accordSkills() });
  await assert.rejects(taken.service.startAccord({
    conversationId: "conversation-1", facilitatorParticipantId: "main-id", targetParticipantIds: [], targetProviderKinds: ["codex-cli"], subject: "Pick it."
  }), /Codex is not in this chat's Agents list, or it has a member here already/);
  assert.deepEqual(participantsOf(taken.storage.current).map((participant) => participant.id), ["main-id", "codex-id"]);
  assert.equal(taken.storage.current.messages.length, 1, "no launch");
});

// The User, 2026-12-03: a new agent's model and effort chosen in the Accord
// window are what its member runs on; the others as for a delegated task.
test("an Accord's new agents run on the model and effort chosen for them in the window, the CLI's own default for \"\"", async () => {
  const { service, storage } = testService({
    conversation: mainSessionChat([mainSession("claude-code", { reasoningEffort: "xhigh" })], {}),
    userSkills: accordSkills()
  });
  await service.startAccord({
    conversationId: "conversation-1",
    facilitatorParticipantId: "main-id",
    targetParticipantIds: [],
    targetProviderKinds: ["claude-code", "codex-cli", "gemini-cli"],
    targetProviderChoices: [
      { kind: "claude-code", model: "claude-fable-5-2", reasoningEffort: "high" },
      { kind: "codex-cli", model: "", reasoningEffort: "" }
    ],
    subject: "Pick the database."
  });
  const byKind = new Map(participantsOf(storage.current).filter((participant) => participant.id !== "main-id").map((participant) => [participant.kind, participant]));
  assert.equal(byKind.get("claude-code")?.model, "claude-fable-5-2", "the model chosen for the main session's own CLI");
  assert.equal(byKind.get("claude-code")?.reasoningEffort, "high", "and its effort");
  assert.equal(byKind.get("codex-cli")?.model, undefined, "Default: the CLI's own model");
  assert.equal(byKind.get("codex-cli")?.reasoningEffort, undefined, "and its own effort");
  assert.ok(byKind.has("gemini-cli"), "an agent with nothing chosen joins as for a delegated task");
});

test("a model chosen for an agent the Accord does not add, or an effort its CLI lacks, refuses the launch and adds nobody", async () => {
  for (const choice of [
    { kind: "grok-cli" as const, model: "grok-4.7", reasoningEffort: "" as const },
    { kind: "gemini-cli" as const, model: "", reasoningEffort: "high" as const }
  ]) {
    const { service, storage } = testService({ conversation: chatWithAgents(), userSkills: accordSkills() });
    const before = storage.current.messages.length;
    await assert.rejects(service.startAccord({
      conversationId: "conversation-1", facilitatorParticipantId: "main-id", targetParticipantIds: [],
      targetProviderKinds: ["codex-cli", "gemini-cli"], targetProviderChoices: [choice], subject: "Pick it."
    }), /does not add|effort/);
    assert.equal(participantsOf(storage.current).length, 1, "nobody added");
    assert.equal(storage.current.messages.length, before, "no launch");
  }
});

test("+ on an Agents-list CLI's row adds a member on it that waits for the User, as many as she adds; a CLI taken out of the list adds none", async () => {
  const { service, storage, runs } = testService({ conversation: chatWithAgents() });
  await service.addParticipant({ conversationId: "conversation-1", agent: "codex-cli" });
  await service.addParticipant({ conversationId: "conversation-1", agent: "codex-cli" });

  const added = participantsOf(storage.current).filter((participant) => participant.id !== "main-id");
  assert.equal(added.length, 2, "each + adds one, a CLI with a member already included");
  for (const codex of added) {
    assert.equal(codex.kind, "codex-cli");
    assert.equal(codex.model, "gpt-6.2-astra", "the row's model");
    assert.equal(codex.reasoningEffort, "high", "and its effort");
    assert.equal(codex.delegatedByParticipantId, "main-id", "held to the main session, as its members are");
    assert.ok(storage.current.messages.some((message: ChatMessage) => message.role === "system" && message.content === `Added @${codex.handle} to the chat.`));
  }
  assert.notEqual(added[0].handle, added[1].handle);
  assert.equal(storage.current.messages.some((message: ChatMessage) => message.metadata?.participantRequest), false, "nothing was asked of them");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(runs.length, 0, "nothing runs until she writes to one");

  const takenOut = mainSessionChat([mainSession("claude-code")], { subagentProviders: { entries: [{ kind: "codex-cli", removed: true }] } });
  const other = testService({ conversation: { ...takenOut, repoPath: REPO } });
  await assert.rejects(other.service.addParticipant({ conversationId: "conversation-1", agent: "codex-cli" }));
  assert.equal(participantsOf(other.storage.current).length, 1, "nobody added");
});
