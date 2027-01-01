import { ClockCounterClockwiseIcon, FileDashedIcon, FileXIcon } from "@phosphor-icons/react";
import { useMemo, useRef, useState } from "react";
import { useStillText } from "@/components/content/use-still-text";
import { useDelayedFlag } from "@/components/ui/delayed";
import { ProgressRing } from "@/components/ui/progress-ring";
import { decisionsNeeded, textApproved } from "../../shared/artifacts";
import { approvedPercent } from "../../shared/lockedPieces";
import { linkedTextWords } from "../../shared/markdownInline";
import type { ArtifactLock, PaperSummary } from "../../shared/types";
import { useNav, usePhone } from "../app/nav";
import { ReadState } from "../app/read-state";
import { Body, Foot, Header } from "../app/screen";
import { useNames } from "../app/use-names";
import { MessageText } from "../chat/message-text";
import { failureIn, type Load } from "../data/load";
import { useStore } from "../data/store";
import { useRead } from "../data/use-read";
import { Button, IconButton } from "../kit/button";
import { Disclosure } from "../kit/disclosure";
import { Switch } from "../kit/option";
import { Empty, StatusLine } from "../kit/status";
import type { Chat } from "../protocol/chats";
import { isUnreached } from "../protocol/failures";
import { wordsIn } from "../view/names";
import { takenAt } from "../view/paper";
import { ChangedPaper } from "./changed-paper";
import { Contributors } from "./contributors";
import { DocumentFiles, DocumentFilesContext } from "./document-files";
import { DocumentText } from "./document-text";
import { DocumentVersions, versionsOf } from "./document-versions";
import { LinkedText } from "./linked-text";
import { readDocument, type FoundDocument } from "./read-document";
import { DecidingContext, useDeciding, type Answering } from "./use-deciding";
import { usePaper, type PaperAnswering } from "./use-paper";
import { usePaperView } from "./use-paper-view";

/** One whose locks are all gone still closes what was open over one of them. */
const NO_LOCKS: ArtifactLock[] = [];

/** One paper: its current text, which it follows, and the earlier versions. She answers its questions here, publishes and signs it; it is written on the computer. */
export const DocumentScreen = ({ chatId, documentId }: { chatId: string; documentId: string }): JSX.Element => {
  const nav = useNav();
  const phone = usePhone();
  const chat = useStore(phone.chat);
  const known = useStore(phone.documents, ({ names }) => names[documentId]);
  // A new rationale leaves no note, but it changes the chat on the server as a noted change does.
  const chatReadAt = useStore(phone.data.opened, (opened) => opened[chatId]?.page?.askedAt);
  // Nor does the chat wait for what she did to it here.
  const ownTakenAt = useStore(phone.queue.state, ({ entries }) => takenAt(entries, documentId));
  const { found, load, read, isRefreshing } = useRead<FoundDocument | "gone">((held) => readDocument(phone.server, documentId, held), `${chatReadAt} ${ownTakenAt}`);
  if (!chat || !found || found === "gone") {
    return (
      <>
        <Header title={known ?? "Paper"} />
        <Body>
          {found === "gone" ? <Empty icon={FileXIcon} title="This paper is no longer on your server." note="Its text cannot be read here any more." action={<Button onClick={nav.back}>Back</Button>} />
            : <ReadState loading="Loading paper" failed="Could not open it" load={load} onRetry={read} />}
        </Body>
      </>
    );
  }
  const shown = { document: found, chat, load, read, isRefreshing };
  const { paper } = found.reading;
  return paper ? <Paper {...shown} paper={paper} /> : <OlderPaper {...shown} />;
};

interface ShownProps {
  document: FoundDocument;
  chat: Chat;
  load: Load;
  read: () => Promise<void>;
  isRefreshing: boolean;
}

const Paper = ({ paper, ...shown }: ShownProps & { paper: PaperSummary }): JSX.Element => {
  const { record } = shown.document.state;
  const { signable, ...answering } = usePaper(shown.document, paper, shown.chat);
  usePaperView(shown.chat.id, record.id, paper.status === "draft" && !record.archivedAt && shown.document.content !== undefined);
  return (
    <>
      <ReadDocument {...shown} answering={answering} status={shown.document.reading.status} signable={signable} />
      <ChangedPaper document={shown.document} change={record.archivedAt ? undefined : paper.change} chat={shown.chat} />
    </>
  );
};

/** From a server of before papers had a status. */
const OlderPaper = (shown: ShownProps): JSX.Element => {
  const names = useNames();
  return <ReadDocument {...shown} answering={useDeciding(shown.document, shown.chat)} status={wordsIn(names, shown.document.reading.status)} />;
};

interface ReadDocumentProps extends ShownProps {
  answering: Answering;
  /** Where it stands, under its name. */
  status: string;
  signable?: Signable;
}

const ReadDocument = ({ document, chat, load, read, isRefreshing, answering, status, signable }: ReadDocumentProps): JSX.Element => {
  const nav = useNav();
  const names = useNames();
  const { reading, content, state } = document;
  const { deciding, open = 0, answered, problem, foot } = answering;
  const isSlow = useDelayedFlag(foot?.busy === true);
  // Here, so that what she reads is kept in its place as a piece folds.
  const pieces = useStore(usePhone().folds.pieces);
  const body = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLDivElement>(null);
  useStillText(() => body.current, text);
  const versions = versionsOf(state, names);
  const { files, locks } = state.record;
  const approved = useMemo(() => (content === undefined ? undefined : approvedPercent(content, locks)), [content, locks]);
  const held = useMemo(() => ({ chatId: chat.id, files: files ?? [] }), [chat.id, files]);
  const failed = failureIn(load);
  const failure = failed && !isUnreached(failed) ? { text: "Could not refresh", onRetry: read } : undefined;
  return (
    <DocumentFilesContext.Provider value={held}>
      <Header title={reading.name} detail={status} failure={failure} refreshing={isRefreshing}
        tools={versions.length > 1 && <IconButton icon={ClockCounterClockwiseIcon} label="Versions" onClick={() => nav.show({ name: "document-versions" })} />} />
      {(open > 0 || approved !== undefined) && (
        <p className="flex shrink-0 flex-wrap items-center gap-x-4 border-b border-ui-border px-4 py-2.5 text-note">
          {open > 0 && <span className="text-ui-warning">{answered ? `${answered.done} of ${answered.of} answered` : decisionsNeeded(open)}</span>}
          {approved !== undefined && <span className="inline-flex items-center gap-1.5 text-ui-text-2"><ProgressRing value={approved} tone="success" />{textApproved(approved)}</span>}
        </p>
      )}
      <Body ref={body} onRefresh={read} refreshing={isRefreshing}>
        <div className="flex flex-col gap-4 px-4 py-3">
          <About document={document} chat={chat} signable={signable} />
          {content === undefined
            ? <Empty icon={FileDashedIcon} title={signable ? "Proposals are being collected" : "Drafts are being collected"} note={signable ? "The paper appears once its Draft is written." : "The paper appears once it is published."} />
            : <><div ref={text}><DecidingContext.Provider value={deciding}><DocumentText text={content} chatId={chat.id} locks={locks ?? NO_LOCKS} views={pieces} /></DecidingContext.Provider></div><DocumentFiles text={content} /></>}
          {reading.rationale && (
            <section className="border-t border-ui-border pt-3">
              <h2 className="pb-1 text-heading">Details{reading.asksSignatures && <span className="font-normal text-ui-text-2"> (not signed)</span>}</h2>
              <div className="text-reading"><MessageText asWritten text={reading.rationale} chatId={chat.id} /></div>
            </section>
          )}
        </div>
      </Body>
      {(foot || problem) && (
        <Foot className="border-t border-ui-border">
          {problem && <div className="pb-2"><StatusLine tone="danger">{problem}</StatusLine></div>}
          {foot?.note && <div className="pb-2"><StatusLine>{foot.note}</StatusLine></div>}
          {/* Another thing to do is another button: a second tap meant for the one before does nothing (useDoubleTap). */}
          {foot && <Button key={signable && foot.label} variant="primary" className="w-full text-answer" busy={isSlow} disabled={foot.disabled} onClick={() => void foot.press()}>{foot.label}</Button>}
        </Foot>
      )}
      <DocumentVersions documentId={state.record.id} chat={chat} versions={versions} />
    </DocumentFilesContext.Provider>
  );
};

const asWords = (text: string): string => text.trim().replace(/\s+/g, " ");
/** A longer subject begins folded: the document itself is what she came for. */
const SHORT_SUBJECT_CHARS = 160;

type Signable = PaperAnswering["signable"];

/** What it is about, unless that only repeats its name, whether it is there to be signed, and who signs the current version. */
const About = ({ document: { reading: { name, subject = "", signers } }, chat, signable }: { document: FoundDocument; chat: Chat; signable?: Signable }): JSX.Element | null => {
  const [open, setOpen] = useState(subject.length <= SHORT_SUBJECT_CHARS);
  const hasSubject = subject !== "" && asWords(subject).toLowerCase() !== asWords(name).toLowerCase();
  const signed = signers.filter((signer) => signer.signed).length;
  if (!hasSubject && !signable && signers.length === 0) return null;
  const count = `Signed ${signed}/${signers.length}`;
  const areShown = signers.length > 0 && signable?.on !== false;
  return (
    <div className="flex flex-col gap-2 border-b border-ui-border pb-3">
      {hasSubject && (
        <div>
          <Disclosure open={open} onToggle={() => setOpen(!open)} label={<><span className="shrink-0">Subject</span>{!open && <span dir="auto" className="min-w-0 truncate font-normal">{asWords(linkedTextWords(subject))}</span>}</>}>
            <p dir="auto" className="whitespace-pre-wrap text-note wrap-anywhere"><LinkedText text={subject} chatId={chat.id} /></p>
          </Disclosure>
        </div>
      )}
      {signable && <div className="-mx-3 -my-1"><Switch title="Signable" note={areShown && count} on={signable.on} disabled={!signable.change} onChange={(on) => signable.change?.(on)} /></div>}
      {areShown && (
        <>
          {!signable && <StatusLine tone={signed === signers.length ? "success" : "quiet"}>{count}</StatusLine>}
          <Contributors chat={chat} label="Signed" complete={signed === signers.length} members={signers.map((signer) => ({ handle: signer.handle, given: signer.signed }))} />
        </>
      )}
    </div>
  );
};
