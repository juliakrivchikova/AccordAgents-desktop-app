import type { ChatSkillMention } from "../../shared/types";
import type { ComposerAnswer } from "../protocol/answers";
import type { Member } from "../protocol/chats";

/** A word that begins with "@" or "/" and ends at the caret. */
export interface Token {
  sign: "@" | "/";
  query: string;
  start: number;
}

export const tokenAt = (text: string, caret: number): Token | undefined => {
  const [, sign, query = ""] = /(?:^|\s)([@/])([\w-]*)$/.exec(text.slice(0, caret)) ?? [];
  return sign ? { sign: sign as Token["sign"], query, start: caret - query.length - 1 } : undefined;
};

export interface Suggestion {
  id: string;
  group: "Members" | "Commands" | "Saved prompts" | "Skills";
  title: string;
  note: string;
  /** What takes the token's place. */
  words: string;
  member?: Member;
  /** Goes with the message as long as its name stands in it. */
  skill?: ChatSkillMention;
}

const says = (text: string, query: string): boolean => text.toLowerCase().includes(query.toLowerCase());

export const membersNamed = (members: readonly Member[], query: string): Suggestion[] =>
  members.filter((member) => says(`${member.handle} ${member.displayName}`, query)).map((member) => ({
    id: member.id, group: "Members", title: member.displayName, note: member.roleLabel, words: `@${member.mentionHandle} `, member
  }));

export const commandsOffered = ({ commands, prompts, skills }: ComposerAnswer): Suggestion[] => [
  ...commands.map(({ id, label, description }) => ({ id, group: "Commands" as const, title: label, note: description, words: `/${id} ` })),
  ...prompts.map(({ id, label, trigger, body }) => ({ id, group: "Saved prompts" as const, title: `/${trigger}`, note: label, words: body.trim() })),
  ...skills.map((skill) => ({
    id: skill.skillId, group: "Skills" as const, title: `/${skill.frontmatterName}`, note: skill.description || skill.displayName, words: `/${skill.frontmatterName} `, skill
  }))
];

/** What is left of an answer to an earlier query until the one to this query comes: nothing she did not mean is under her Enter. */
export const narrowed = (offers: readonly Suggestion[], query: string): Suggestion[] => offers.filter(({ title, note }) => says(`${title} ${note}`, query));

export const skillsStillNamed = (skills: readonly ChatSkillMention[], text: string): ChatSkillMention[] => {
  const words = new Set(text.split(/\s+/));
  return skills.filter((skill) => words.has(`/${skill.frontmatterName}`));
};
