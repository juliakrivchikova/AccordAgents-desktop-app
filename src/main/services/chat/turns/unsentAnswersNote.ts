import { APP_ARTIFACT_READ_TOOL } from "../../../../shared/appMcpToolContracts";
import { answerText } from "../../../../shared/decisionCards";
import { unsentDecisions } from "../../../../shared/paperStatus";
import { ARTIFACT_USER_MEMBER, type ChatMessage, type ChatParticipant, type Conversation } from "../../../../shared/types";
import type { ArtifactClient } from "../../artifactClient";
import { isUsersOwnWords } from "./promptSections";

/** A turn never waits longer for its note. */
const WAIT_MS = 1500;
/** How many papers and answers a note names, and how much of each. */
const [PAPERS, ANSWERS, CHARS] = [3, 10, 200];

type Papers = Pick<ArtifactClient, "list" | "read">;

const quoted = (text: string): string => JSON.stringify(text.length > CHARS ? `${text.slice(0, CHARS)}…` : text);

async function picked(papers: Papers, conversationId: string, sentFrom: ReadonlySet<string>): Promise<string[]> {
  const listed = await papers.list(ARTIFACT_USER_MEMBER, conversationId);
  const unsent = listed.ok ? listed.value.filter(({ id, paper, archivedAt }) => paper?.unsentAnswers && !archivedAt && !sentFrom.has(id)) : [];
  return (await Promise.all(unsent.slice(0, PAPERS).map(async ({ id: artifactId, name }) => {
    const read = await papers.read(ARTIFACT_USER_MEMBER, { conversationId, artifactId });
    const answers = read.ok && read.value.lifecycle === "published" ? unsentDecisions(read.value.decisions).slice(0, ANSWERS) : [];
    return answers.length ? [`- ${quoted(name)} (artifactId ${artifactId}): ${answers.map(({ question, answer }) => `${quoted(question)} → ${quoted(answerText(answer))}`).join("; ")}`] : [];
  }))).flat();
}

/** For a message User writes in the chat while a paper of it holds answers of
 *  hers that are not sent (papers' scenario 3): they wake nobody, and a member
 *  that had read the paper before told her that she had picked nothing. The
 *  note names them: told only to read the paper, Haiku did not. */
export async function unsentAnswersNote(
  papers: Papers | undefined, { id }: Pick<Conversation, "id">, participant: ChatParticipant, message: ChatMessage
): Promise<string | undefined> {
  if (!papers || !isUsersOwnWords(participant, message)) return undefined;
  // What she sends from a paper itself says what to do with it.
  const sentFrom = new Set(message.metadata?.comments?.flatMap(({ place }) => ("artifactId" in place ? [place.artifactId] : [])));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string[]>((resolve) => { timer = setTimeout(() => resolve([]), WAIT_MS); timer.unref?.(); });
  // A note never holds up or fails the turn.
  const named = await Promise.race([picked(papers, id, sentFrom).catch(() => []), late]).finally(() => clearTimeout(timer));
  return named.length ? [
    "User has picked these answers in a paper of this chat and has not sent them yet, so no message told you of them:", ...named,
    `Go by them when you answer her. For anything else in the paper read it with \`${APP_ARTIFACT_READ_TOOL}\`. Do not change its text by them until she sends them or tells you to.`
  ].join("\n") : undefined;
}
