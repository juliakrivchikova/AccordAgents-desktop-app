import { useMemo } from "react";
import { artifactMemberLabel, computeArtifactApproval, versionSigners } from "../../shared/artifacts";
import type { HubArtifactRecord, HubArtifactRevision, HubArtifactState } from "../../shared/hubOps";
import { versionName } from "../../shared/paperStatus";
import { versionsOfState, versionStatus } from "../../shared/paperSummary";
import { ARTIFACT_USER_MEMBER } from "../../shared/types";
import { sessionsMentionText, type SessionsViewNames } from "../../shared/sessionsViewText";
import { Layer } from "../app/layer";
import { useNav, usePhone } from "../app/nav";
import { ReadState } from "../app/read-state";
import { useRead } from "../data/use-read";
import { Row, Rows } from "../kit/row";
import { Sheet } from "../kit/sheet";
import type { Chat } from "../protocol/chats";
import { decisionOf } from "../view/decisions";
import { actorIn } from "../view/names";
import { dayAndClockOf } from "../view/time";
import { Contributors } from "./contributors";
import { DocumentFiles, DocumentFilesContext } from "./document-files";
import { DocumentText } from "./document-text";
import { readRevision } from "./read-document";
import { DecidingContext, type Deciding } from "./use-deciding";

interface Version {
  /** "Draft", "v1 · Signed"; "Version 1" from a server of before statuses. */
  name: string;
  id: string;
  /** Who wrote it and when. */
  by: string;
  note?: string;
  signers: { handle: string; signed: boolean }[];
  /** What stands with the newest one: her server keeps that with the paper, and with the version only once there is a later one. */
  marks?: Marks;
}
type Marks = Pick<HubArtifactRecord, "decisions" | "files">;

/** Newest first, under the numbers the server gave them. */
export const versionsOf = (state: HubArtifactState, names: SessionsViewNames | undefined): Version[] => {
  const { paper, requiredSigners, headVersion, decisions, files } = state.record;
  return versionsOfState(state).reverse().map((listed) => {
    const { version, versionEventId, author, createdAt, note, draft, signatures } = listed;
    const name = !paper ? `Version ${version}` : draft ? versionName(version, draft) : `${versionName(version, draft)} · ${versionStatus(listed, requiredSigners) === "signed" ? "Signed" : "Published"}`;
    return {
      name, id: versionEventId, by: [author === ARTIFACT_USER_MEMBER ? "You" : actorIn(names, artifactMemberLabel(author)), dayAndClockOf(createdAt)].filter(Boolean).join(", "),
      signers: draft || paper?.signable === false ? [] : versionSigners(computeArtifactApproval(requiredSigners, signatures)),
      ...(note ? { note: sessionsMentionText(note, names) } : {}),
      ...(paper && version === headVersion ? { marks: { decisions, files } } : {})
    };
  });
};

/** The versions of a document, and over them the one she chose. */
export const DocumentVersions = ({ documentId, chat, versions }: { documentId: string; chat: Chat; versions: readonly Version[] }): JSX.Element => {
  const nav = useNav();
  return (
    <Layer name="document-versions">
      {(_, over) => {
        const chosen = versions.find(({ id }) => id === over?.id);
        return chosen
          ? <Sheet title={chosen.name} fill><VersionRead key={chosen.id} documentId={documentId} chat={chat} version={chosen} /></Sheet>
          : (
            <Sheet title="Versions">
              <Rows>
                {versions.map(({ name, id, by, note }) => (
                  <Row key={id} title={name} caption={<span className="wrap-anywhere">{by}</span>} note={note && <span dir="auto" className="line-clamp-3 wrap-anywhere">{note}</span>}
                    onClick={() => nav.show({ name: "document-versions", id })} />
                ))}
              </Rows>
            </Sheet>
          );
      }}
    </Layer>
  );
};

const VersionRead = ({ documentId, chat, version: { id, by, note, signers, marks } }: { documentId: string; chat: Chat; version: Version }): JSX.Element => {
  const { server } = usePhone();
  const { found, load, read } = useRead<HubArtifactRevision>(() => readRevision(server, documentId, id));
  const complete = signers.every(({ signed }) => signed);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-caption text-quiet wrap-anywhere">{by}</p>
      {note && <p dir="auto" className="whitespace-pre-wrap text-note text-ui-text-2 wrap-anywhere">{note}</p>}
      {signers.length > 0 && <Contributors chat={chat} label="Signed" complete={complete} members={signers.map(({ handle, signed }) => ({ handle, given: signed }))} />}
      {found ? <VersionText content={found.content} marks={found.marks ?? marks} chatId={chat.id} /> : <ReadState loading="Loading version" failed="Could not open this version" load={load} onRetry={read} />}
    </div>
  );
};

/** Its text, with the answers and the files it was published with, where her server kept them. */
const VersionText = ({ content, marks, chatId }: { content: string; marks?: Marks; chatId: string }): JSX.Element => {
  const deciding = useMemo((): Deciding => ({
    of: (card) => decisionOf(card, { options: [] }, marks?.decisions?.find(({ id }) => id === card.id)?.answer)
  }), [marks]);
  const files = useMemo(() => ({ chatId, files: marks?.files ?? [] }), [chatId, marks]);
  const text = <DecidingContext.Provider value={deciding}><DocumentText text={content} chatId={chatId} /></DecidingContext.Provider>;
  return marks?.files ? <DocumentFilesContext.Provider value={files}>{text}<DocumentFiles text={content} /></DocumentFilesContext.Provider> : text;
};
