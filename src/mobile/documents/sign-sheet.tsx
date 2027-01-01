import { SealCheckIcon } from "@phosphor-icons/react";
import { useState } from "react";
import type { HubArtifactState } from "../../shared/hubOps";
import { paperSummary, standingOfState, versionsOfState } from "../../shared/paperSummary";
import { sessionsMentionText } from "../../shared/sessionsViewText";
import { useNav, usePhone } from "../app/nav";
import { ReadState } from "../app/read-state";
import { useNames } from "../app/use-names";
import { ClosedSheet } from "../cards/request-sheet";
import type { Requests } from "../cards/use-requests";
import { useAct } from "../chat/use-act";
import { useStore } from "../data/store";
import { useRead } from "../data/use-read";
import { Button } from "../kit/button";
import { ProviderMark } from "../kit/marks";
import { Sheet } from "../kit/sheet";
import { StatusLine } from "../kit/status";
import type { Chat } from "../protocol/chats";
import { AnswerError } from "../protocol/failures";
import { isKind, type PaperAct } from "../queue/entry";
import { actOnPaper } from "../queue/operations";
import type { ToSign } from "../view/cards";
import { memberNamed } from "../view/names";

/** A member asks her to sign a version of a paper. */
export const SignSheet = ({ id, chat, requests }: { id: string; chat: Chat; requests: Requests }): JSX.Element => {
  const sign = requests.asking.find((asked) => asked.sign?.id === id)?.sign;
  // Answered here, it leaves with what it showed; over in any other way, it says so.
  const [answered, setAnswered] = useState<ToSign>();
  const shown = sign ?? answered;
  return shown ? <Signing sign={shown} chat={chat} onAnswer={() => setAnswered(shown)} /> : <ClosedSheet title="Sign a paper" chat={chat} requests={requests} isReading={!requests.isRead} />;
};

const Signing = ({ sign, chat, onAnswer }: { sign: ToSign; chat: Chat; onAnswer: () => void }): JSX.Element => {
  const nav = useNav();
  const names = useNames(chat);
  const { server, queue } = usePhone();
  const { busy, act } = useAct();
  const { artifactId, chatId, name, version } = sign;
  const { found, load, read } = useRead<HubArtifactState>(async () => {
    const { artifact } = await server.artifact(artifactId);
    if (!artifact) throw new AnswerError("This paper is no longer on your server.");
    return artifact;
  });
  const refusal = useStore(queue.state, ({ entries }) => entries.filter((entry) => isKind(entry, "paper.act"))
    .filter(({ payload, createdAt }) => payload.artifactId === artifactId && createdAt > sign.at).sort((left, right) => left.order - right.order).at(-1));
  const answer = async (did: PaperAct): Promise<void> => {
    onAnswer();
    if (await act(actOnPaper(chatId, did))) nav.close();
  };
  const asked = found && versionsOfState(found).find((one) => one.version === version);
  const member = memberNamed(chat, sign.by);
  const notes = found && notesOf(found, version);
  return (
    <Sheet start={member && <ProviderMark provider={member.kind} size={18} />}
      title={(
        <>
          <button type="button" className="relative text-start text-ui-link active:opacity-60 after:absolute after:-inset-y-2" onClick={() => nav.go({ kind: "document", chatId, documentId: artifactId })}>{name}</button>
          <span className="ms-2 font-normal text-ui-text-2">v{version}</span>
        </>
      )}
      footer={(
        <>
          <Button className="basis-0 text-answer" disabled={busy} onClick={() => void answer({ op: "artifact.declineSign", artifactId, request: { requestId: sign.id } })}>Not now</Button>
          <Button variant="primary" className="basis-0 text-answer" disabled={!asked || busy}
            onClick={() => void answer({ op: "artifact.sign", artifactId, request: { version, versionEventId: asked!.versionEventId, contentHash: asked!.contentHash } })}><SealCheckIcon />Sign</Button>
        </>
      )}>
      {refusal?.status === "refused" && <div className="pb-2"><StatusLine tone="danger">{refusal.lastError}</StatusLine></div>}
      {!notes ? <ReadState loading="Loading paper" failed="Could not read this paper" load={load} onRetry={read} /> : (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-note text-ui-text-2">
          {notes.map((note) => (
            <div key={note.version} className="contents">
              <dt className={notes.length > 1 ? "text-quiet" : "sr-only"}>v{note.version}</dt>
              <dd dir="auto" className={notes.length > 1 ? "whitespace-pre-wrap wrap-anywhere" : "col-span-2 whitespace-pre-wrap wrap-anywhere"}>{sessionsMentionText(note.text, names)}</dd>
            </div>
          ))}
        </dl>
      )}
    </Sheet>
  );
};

/** What is new to her in the version: what every one since the one she signed last was said to be. */
const notesOf = (state: HubArtifactState, upTo: number): { version: number; text: string }[] => {
  const signed = paperSummary(state.record, standingOfState(state))?.signedByUser?.version ?? 0;
  return versionsOfState(state).flatMap(({ version, note }) => (note && version > signed && version <= upTo ? [{ version, text: note }] : []));
};
