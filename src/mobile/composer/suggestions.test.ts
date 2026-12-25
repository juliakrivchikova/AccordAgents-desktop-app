import assert from "node:assert/strict";
import test from "node:test";
import type { ChatSkillMention } from "../../shared/types";
import { skillsStillNamed, tokenAt } from "./suggestions";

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

test("a skill goes with the message while its whole name stands in it", () => {
  const skill = (frontmatterName: string) => ({ frontmatterName }) as ChatSkillMention;
  const named = (text: string): string[] => skillsStillNamed([skill("review"), skill("ship")], text).map(({ frontmatterName }) => frontmatterName);
  assert.deepEqual(named("please /review\nand /ship"), ["review", "ship"]);
  assert.deepEqual(named("/reviews or a/ship"), []);
});
