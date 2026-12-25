import { artifactMemberLabel } from "../../shared/artifacts";
import type { HubArtifactState } from "../../shared/hubOps";
import { sessionsMentionText, type SessionsViewNames } from "../../shared/sessionsViewText";
import { Layer } from "../app/layer";
import { useNav, usePhone } from "../app/nav";
import { useRead } from "../data/use-read";
import { Button } from "../kit/button";
import { Row, Rows } from "../kit/row";
import { Sheet } from "../kit/sheet";
import { Empty, Loading } from "../kit/status";
import { actorIn } from "../view/names";
import { dayAndClockOf } from "../view/time";
import { DocumentText } from "./document-text";
import { readVersion } from "./read-document";

interface Version {
  number: number;
  id: string;
  /** Who wrote it and when. */
  by: string;
  note?: string;
}

/** Newest first, under the numbers the server gave them. */
export const versionsOf = ({ projection, revisions }: HubArtifactState, names: SessionsViewNames | undefined): Version[] => {
  const written = new Map(revisions.map((revision) => [revision.versionEventId, revision]));
  return [...projection].sort((left, right) => right.version - left.version).flatMap(({ version, versionEventId }) => {
    const revision = written.get(versionEventId);
    if (!revision) return [];
    const by = [actorIn(names, artifactMemberLabel(revision.author)), dayAndClockOf(revision.createdAt)].filter(Boolean).join(", ");
    return [{ number: version, id: versionEventId, by, ...(revision.note ? { note: sessionsMentionText(revision.note, names) } : {}) }];
  });
};

/** The versions of a document, and over them the text of the one she chose. */
export const DocumentVersions = ({ documentId, chatId, versions }: { documentId: string; chatId: string; versions: readonly Version[] }): JSX.Element => {
  const nav = useNav();
  return (
    <Layer name="document-versions">
      {(_, over) => {
        const chosen = versions.find(({ id }) => id === over?.id);
        return chosen
          ? <Sheet title={`Version ${chosen.number}`} fill><VersionText key={chosen.id} documentId={documentId} chatId={chatId} version={chosen} /></Sheet>
          : (
            <Sheet title="Versions">
              <Rows>
                {versions.map(({ number, id, by, note }) => (
                  <Row key={id} title={`Version ${number}`} caption={<span className="wrap-anywhere">{by}</span>} note={note && <span dir="auto" className="line-clamp-3 wrap-anywhere">{note}</span>}
                    onClick={() => nav.show({ name: "document-versions", id })} />
                ))}
              </Rows>
            </Sheet>
          );
      }}
    </Layer>
  );
};

const VersionText = ({ documentId, chatId, version: { id, by, note } }: { documentId: string; chatId: string; version: Version }): JSX.Element => {
  const { server } = usePhone();
  const { found, load, read } = useRead<string>(() => readVersion(server, documentId, id));
  return (
    <div className="flex flex-col gap-3">
      <p className="text-caption text-quiet wrap-anywhere">{by}</p>
      {note && <p dir="auto" className="whitespace-pre-wrap text-note text-ui-text-2 wrap-anywhere">{note}</p>}
      {found !== undefined ? <DocumentText text={found} chatId={chatId} />
        : load.state === "failed" ? <Empty title="Could not open this version" note={load.failure.reason} action={<Button onClick={read}>Try again</Button>} />
          : <Loading label="Loading version" />}
    </div>
  );
};
