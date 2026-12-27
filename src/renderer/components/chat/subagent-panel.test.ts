import assert from "node:assert/strict";
import test from "node:test";

import type { SessionsMemberRow } from "../../../shared/mainSessionView";
import type { AgentHealth, ChatParticipant, ChatProviderKind, CliProviderHost, SubagentProviderEntry } from "../../../shared/types";
import { subagentPanelProviders, subagentReadiness } from "./subagent-panel";

const row = (id: string, kind: ChatProviderKind, status: SessionsMemberRow["status"]): SessionsMemberRow =>
  ({ participant: { id, handle: id, kind, roleConfigId: "generic" } as ChatParticipant, status });

test("the side panel lists the ready CLIs, groups the sessions under them and counts the ones at work", () => {
  const current = [row("a", "codex-cli", "running"), row("b", "gemini-cli", "waiting"), row("c", "codex-cli", "done")];
  const cases: Array<[string, Parameters<typeof subagentPanelProviders>[0], SessionsMemberRow[], Array<[ChatProviderKind, string[], number, number, boolean]>]> = [
    ["a new chat: every ready CLI, with no session yet", { ready: ["claude-code", "codex-cli"] }, [],
      [["claude-code", [], 0, 0, false], ["codex-cli", [], 0, 0, false]]],
    ["sessions under their CLI; one taken out of the chat stays while it has sessions", { ready: ["gemini-cli", "claude-code", "codex-cli"], thread: { entries: [{ kind: "gemini-cli", removed: true }] } }, current,
      [["claude-code", [], 0, 0, false], ["codex-cli", ["a", "c"], 1, 0, false], ["gemini-cli", ["b"], 0, 1, true]]],
    ["none ready and no sessions", { ready: [] }, [], []]
  ];
  for (const [name, list, rows, expected] of cases) {
    const providers = subagentPanelProviders(list, rows);
    assert.deepEqual(providers.map((provider) => [provider.kind, provider.rows.map((item) => item.participant.id), provider.running, provider.waiting, provider.offList]), expected, name);
  }
});

test("a CLI only its named model keeps from being ready stays in the list as needing sign-in, never among the ready ones", () => {
  const health = (kind: ChatProviderKind, authentication: string): AgentHealth =>
    ({ kind, label: kind, installed: true, detection: "detected", runnable: "ready", authentication }) as AgentHealth;
  const sonnet = { kind: "claude-code" as const, model: "sonnet" };
  const removed = { kind: "claude-code" as const, removed: true };
  type Case = [string, string, SubagentProviderEntry[], SubagentProviderEntry[], string | undefined, Array<[ChatProviderKind, boolean]>];
  const cases: Case[] = [
    ["the chat names a model", "required", [], [sonnet], "zai", [["claude-code", true], ["codex-cli", false]]],
    ["Settings names one", "required", [sonnet], [], "zai", [["claude-code", true], ["codex-cli", false]]],
    ["the sign-in could not be checked", "unknown", [], [sonnet], "zai", [["claude-code", true], ["codex-cli", false]]],
    ["no model: it runs on the added provider", "required", [], [], "zai", [["claude-code", false], ["codex-cli", false]]],
    ["signed in", "ready", [], [sonnet], "zai", [["claude-code", false], ["codex-cli", false]]],
    ["taken out of the chat", "required", [sonnet], [removed], "zai", [["codex-cli", false]]],
    ["no added provider: signed out without its model too", "required", [], [sonnet], undefined, [["codex-cli", false]]]
  ];
  for (const [name, authentication, defaults, entries, hostId, expected] of cases) {
    const layers = { defaults, thread: { entries } };
    const { ready, needsSignIn } = subagentReadiness({
      agents: [health("claude-code", authentication), health("codex-cli", "ready"), health("gemini-cli", "required")], providers: [],
      hosts: [{ id: "zai", cli: "claude-code", hasApiKey: true, label: "Z.ai" } as CliProviderHost], main: { kind: "claude-code", hostId }, ...layers,
      machines: { machines: [], status: [] }
    });
    const providers = subagentPanelProviders({ ready, needsSignIn, ...layers }, []);
    assert.deepEqual(providers.map((provider) => [provider.kind, provider.needsSignIn]), expected, name);
    assert.deepEqual(providers.filter((provider) => provider.needsSignIn && ready.includes(provider.kind)), [], `${name}: not ready for tasks`);
  }
});
