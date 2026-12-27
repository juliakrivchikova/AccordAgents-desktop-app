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

/** What the server was asked: these letters after "/", for whom. */
export interface Asked {
  query: string;
  audience: string;
}

export type Offered = { state: "asking" } | { state: "unreachable" } | { state: "ready"; suggestions: readonly Suggestion[] };

/** Until the answer to these letters comes, that to earlier ones stays for the same members, less what these leave out: what begins with them is offered by every rule the server has. An answer without suggestions is one that failed. */
export const offeredNow = ({ query, audience }: Asked, answer: Asked & { suggestions?: readonly Suggestion[] } | undefined, connected: boolean): Offered => {
  if (!connected) return { state: "unreachable" };
  // Fewer letters than were asked about are offered more than that answer has.
  if (answer?.audience !== audience || !query.toLowerCase().startsWith(answer.query.toLowerCase())) return { state: "asking" };
  if (answer.query === query) return answer.suggestions ? { state: "ready", suggestions: answer.suggestions } : { state: "unreachable" };
  const suggestions = answer.suggestions?.filter(({ title }) => title.toLowerCase().startsWith(`/${query.toLowerCase()}`)) ?? [];
  return suggestions.length > 0 ? { state: "ready", suggestions } : { state: "asking" };
};

export const skillsStillNamed = (skills: readonly ChatSkillMention[], text: string): ChatSkillMention[] => {
  const words = new Set(text.split(/\s+/));
  return skills.filter((skill) => words.has(`/${skill.frontmatterName}`));
};
