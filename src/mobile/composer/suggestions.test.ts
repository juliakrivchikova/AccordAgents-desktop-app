import assert from "node:assert/strict";
import test from "node:test";
import type { ChatSkillMention } from "../../shared/types";
import type { Member } from "../protocol/chats";
import { commandsOffered, membersNamed, offeredNow, skillsStillNamed, tokenAt } from "./suggestions";

test("a token begins a word and ends at the caret", () => {
  const cases: Array<[string, ReturnType<typeof tokenAt>]> = [
    ["/|", { sign: "/", query: "", start: 0 }],
    ["ask @cla| now", { sign: "@", query: "cla", start: 4 }],
    ["line\n/comp|act", { sign: "/", query: "comp", start: 5 }],
    ["a/b|", undefined],
    ["me@home|", undefined],
    ["/compact |", undefined],
    ["src/@x/y|", undefined]
  ];
  for (const [written, expected] of cases) assert.deepEqual(tokenAt(written.replace("|", ""), written.indexOf("|")), expected, written);
});

test("members are offered by any part of their handle or name, and stand in the message by the handle they are written to by", () => {
  const taylor: Member = { id: "p-taylor", handle: "taylor-claude-engineer", mentionHandle: "taylor-claude-engineer", displayName: "@taylor-claude-engineer", roleLabel: "Software Engineer", kind: "claude-code" };
  const assistant: Member = { id: "p-admin", handle: "admin", mentionHandle: "assistant", displayName: "Chat Assistant", roleLabel: "Administrator", kind: "codex-cli", isAssistant: true };
  const cases: Array<[string, string[]]> = [
    ["", ["@taylor-claude-engineer ", "@assistant "]],
    ["TAY", ["@taylor-claude-engineer "]],
    ["engineer", ["@taylor-claude-engineer "]],
    ["chat", ["@assistant "]],
    ["adm", ["@assistant "]],
    ["nobody", []]
  ];
  for (const [query, expected] of cases) assert.deepEqual(membersNamed([taylor, assistant], query).map(({ words }) => words), expected, `@${query}`);
});

test("\"/\" offers commands, then saved prompts, then skills", () => {
  const offers = commandsOffered({
    skills: [{ skillId: "s", frontmatterName: "review" } as ChatSkillMention], prompts: [{ id: "p", label: "Standup", trigger: "standup", body: " What did you do? " }],
    commands: [{ id: "compact", label: "/compact", description: "" }, { id: "goal", label: "/goal", description: "" }]
  });
  assert.deepEqual(offers.map(({ title, words }) => [title, words]), [["/compact", "/compact "], ["/goal", "/goal "], ["/standup", "What did you do?"], ["/review", "/review "]]);
});

test("until the server has answered these letters for these members, only what it would offer them too is under her finger", () => {
  const suggestions = commandsOffered({
    commands: [{ id: "compact", label: "/compact", description: "Shorten the conversation" }, { id: "goal", label: "/goal", description: "Keep at it until the goal is met" }],
    prompts: [], skills: []
  });
  const answer = { query: "", audience: "@alex", suggestions };
  const cases: Array<[string, Parameters<typeof offeredNow>, string]> = [
    ["the answer to them", [{ query: "", audience: "@alex" }, answer, true], "ready /compact /goal"],
    ["letters that begin one", [{ query: "Go", audience: "@alex" }, answer, true], "ready /goal"],
    ["letters that only its description has", [{ query: "the", audience: "@alex" }, answer, true], "asking"],
    ["fewer letters than were asked about", [{ query: "", audience: "@alex" }, { ...answer, query: "go" }, true], "asking"],
    ["another member", [{ query: "", audience: "@bob" }, answer, true], "asking"],
    ["nothing asked before", [{ query: "", audience: "@alex" }, undefined, true], "asking"],
    ["no connection", [{ query: "", audience: "@alex" }, answer, false], "unreachable"],
    ["an answer that failed", [{ query: "", audience: "@alex" }, { ...answer, suggestions: undefined }, true], "unreachable"]
  ];
  for (const [name, args, expected] of cases) {
    const offered = offeredNow(...args);
    assert.equal([offered.state, ...offered.state === "ready" ? offered.suggestions.map(({ title }) => title) : []].join(" "), expected, name);
  }
});

test("a skill goes with the message while its whole name stands in it", () => {
  const skill = (frontmatterName: string) => ({ frontmatterName }) as ChatSkillMention;
  const named = (text: string): string[] => skillsStillNamed([skill("review"), skill("ship")], text).map(({ frontmatterName }) => frontmatterName);
  assert.deepEqual(named("please /review\nand /ship"), ["review", "ship"]);
  assert.deepEqual(named("/reviews or a/ship"), []);
});
