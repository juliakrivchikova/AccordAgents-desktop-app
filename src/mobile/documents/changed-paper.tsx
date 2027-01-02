import { useMemo, useState } from "react";
import type { ComparedTexts } from "../../shared/documentComparison";
import { WHAT_INSTEAD } from "../../shared/lockedChangeWords";
import type { PaperChange } from "../../shared/types";
import { usePhone } from "../app/nav";
import { ReadState } from "../app/read-state";
import { useAct } from "../chat/use-act";
import { useStore } from "../data/store";
import { useRead } from "../data/use-read";
import { Button } from "../kit/button";
import { Field } from "../kit/field";
import { StatusLine } from "../kit/status";
import { actOnPaper } from "../queue/operations";
import { decisionAbout } from "../view/paper";
import { ComparisonWindow, PaperWindow, useSettled } from "./comparison-window";
import { filesOf } from "./document-files";
import { readRevision, type FoundDocument } from "./read-document";

interface ChangedPaperProps {
  document: FoundDocument;
  change: PaperChange | undefined;
  chatId: string;
}

/**
 * A member changed the Draft she reads: the paper stays as she has it until
 * she says what becomes of that, here or on another device. Left undecided,
 * it stands there again whenever she opens the paper.
 */
export const ChangedPaper = ({ document, change, chatId }: ChangedPaperProps): JSX.Element => {
  const { queue } = usePhone();
  const said = useStore(queue.state, ({ entries }) => change && decisionAbout(entries, change.id, document.readAt));
  return (
    <PaperWindow about={said?.isOnItsWay ? undefined : change} idOf={({ id }) => id}>
      {(shown) => <Changed key={shown.id} document={document} change={shown} chatId={chatId} refusal={said?.refusal} />}
    </PaperWindow>
  );
};

const Changed = ({ document, change, chatId, refusal }: { document: FoundDocument; change: PaperChange; chatId: string; refusal?: string }): JSX.Element => {
  const { state: { record }, content = "", marks: { decisions, files } } = document;
  const { server } = usePhone();
  const { found, load, read } = useRead<ComparedTexts>(async () => {
    const [before, after] = await Promise.all([change.from === document.reading.head?.versionEventId ? content : readRevision(server, record.id, change.from).then((revision) => revision.content), readRevision(server, record.id, change.to)]);
    return { before, after: after.content };
  });
  return (
    <ComparisonWindow title="This paper has changed" name={record.name} chatId={chatId} texts={found} note={change.note}
      unread={<ReadState loading="Loading the change" failed="Could not read the change" load={load} onRetry={read} />}
      answers={useMemo(() => ({ before: decisions, after: decisions }), [decisions])} files={useMemo(() => filesOf(change.files, files), [change.files, files])}>
      <Decide change={change} artifactId={record.id} chatId={chatId} isRead={found !== undefined} refusal={refusal} />
    </ComparisonWindow>
  );
};

interface DecideProps {
  change: PaperChange;
  artifactId: string;
  chatId: string;
  /** She has the change before her. */
  isRead: boolean;
  refusal?: string;
}

/** All of the change or nothing of it; with a refusal she may say what is wrong. */
const Decide = ({ change, artifactId, chatId, isRead, refusal }: DecideProps): JSX.Element => {
  const { busy, act } = useAct();
  const [words, setWords] = useState<string>();
  const isSettled = useSettled();
  const isOff = busy || !isSettled || !isRead;
  const decide = (accept: boolean): void => {
    const said = words?.trim();
    void act(actOnPaper(chatId, { op: "artifact.decide", artifactId, request: { changeId: change.id, accept, ...(said && !accept ? { words: said } : {}) } }));
  };
  const isDeclining = words !== undefined;
  return (
    <div data-foot className="flex shrink-0 flex-col gap-2 border-t border-ui-border px-4 py-3 short:py-1">
      {refusal && <StatusLine tone="danger">{refusal}</StatusLine>}
      {isDeclining && <Field kind="lines" autoFocus label={WHAT_INSTEAD} value={words} onChange={setWords} />}
      <div className="flex gap-2 *:flex-1 *:basis-0">
        {/* Each its own button: a second tap on Decline does not send what she had no time to write. */}
        {isDeclining ? (
          <>
            <Button key="cancel" variant="text" disabled={busy} onClick={() => setWords(undefined)}>Cancel</Button>
            <Button key="send" variant="primary" className="text-answer" disabled={isOff} onClick={() => decide(false)}>Decline</Button>
          </>
        ) : (
          <>
            <Button key="decline" className="text-answer" disabled={isOff} onClick={() => setWords("")}>Decline</Button>
            <Button key="accept" variant="primary" className="text-answer" disabled={isOff} onClick={() => decide(true)}>Accept</Button>
          </>
        )}
      </div>
    </div>
  );
};
