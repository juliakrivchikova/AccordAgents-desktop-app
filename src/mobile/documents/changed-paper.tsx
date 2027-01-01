import { ArrowDownIcon, ArrowUpIcon } from "@phosphor-icons/react";
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { DocumentComparisonView, PLACE_ID } from "@/components/content/document-comparison";
import { cn } from "@/lib/utils";
import { answerText, decisionCards } from "../../shared/decisionCards";
import { compareDocuments, type DocumentComparison } from "../../shared/documentComparison";
import type { DecisionAnswer, DecisionCard, PaperChange } from "../../shared/types";
import { ScreenContext, useNav, usePhone } from "../app/nav";
import { ReadState } from "../app/read-state";
import { useAct } from "../chat/use-act";
import { useTextParts } from "../chat/message-text";
import { useStore } from "../data/store";
import { useRead } from "../data/use-read";
import { Button, IconButton } from "../kit/button";
import { Field } from "../kit/field";
import { Option, Options } from "../kit/option";
import { Overlay, Scrim, useOverlay, useOverlayMotion } from "../kit/overlay";
import { StatusLine } from "../kit/status";
import type { Chat } from "../protocol/chats";
import { actOnPaper } from "../queue/operations";
import { decisionAbout } from "../view/paper";
import { DocumentFilesContext, drawPicture } from "./document-files";
import { COMPARISON_WORDS } from "./lock-request";
import { readRevision, type FoundDocument } from "./read-document";

/** A tap meant for what stood here as the window came does not answer it. */
const SETTLES_MS = 600;
/** So near its place a change counts as the one she is at. */
const NEAR_PX = 8;

interface ChangedPaperProps {
  document: FoundDocument;
  change: PaperChange | undefined;
  chat: Chat;
}

/**
 * A member changed the Draft she reads: the paper stays as she has it until
 * she says what becomes of that, here or on another device. Left undecided,
 * it stands there again whenever she opens the paper.
 */
export const ChangedPaper = ({ document, change, chat }: ChangedPaperProps): JSX.Element => {
  const nav = useNav();
  const { queue } = usePhone();
  const { cover } = useContext(ScreenContext);
  const said = useStore(queue.state, ({ entries }) => change && decisionAbout(entries, change.id, document.readAt));
  const open = change !== undefined && !said?.isOnItsWay;
  // It leaves with what it showed.
  const [shown, setShown] = useState(change);
  if (open && shown?.id !== change.id) setShown(change);
  return (
    <Overlay open={open} still={false} step={0} cover={cover} onClose={nothing} onBack={nav.back}>
      {shown && <Changed key={shown.id} document={document} change={shown} chat={chat} refusal={said?.refusal} />}
    </Overlay>
  );
};

const nothing = (): void => undefined;

const Changed = ({ document, change, chat, refusal }: { document: FoundDocument; change: PaperChange; chat: Chat; refusal?: string }): JSX.Element => {
  const { state: { record }, content = "" } = document;
  const { server } = usePhone();
  const { panel } = useOverlay();
  const motion = useOverlayMotion();
  const title = useId();
  const { found, load, read } = useRead<{ before: string; after: string }>(async () => {
    const [before, after] = await Promise.all([change.from === document.reading.head?.versionEventId ? content : readRevision(server, record.id, change.from).then((revision) => revision.content), readRevision(server, record.id, change.to)]);
    return { before, after: after.content };
  });
  const comparison = useMemo(() => found && compareDocuments(found, true), [found]);
  const scroller = useRef<HTMLDivElement>(null);
  const files = useMemo(() => ({ chatId: chat.id, files: change.files ?? record.files ?? [] }), [chat.id, change.files, record.files]);
  // She may be typing under it.
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, [panel]);
  return (
    <>
      <Scrim />
      <div className="phone-usable">
        <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={title} tabIndex={-1} className="phone-sheet h-full outline-none" {...motion}>
          <header className="flex shrink-0 touch-none items-center gap-2 border-b border-ui-border py-2 ps-4 pe-1.5">
            <div className="min-w-0 flex-1">
              <h2 id={title} className="text-heading">This paper has changed</h2>
              <p className="flex gap-1.5 text-note text-ui-text-2"><span dir="auto" className="truncate">{record.name}</span>{comparison && <Counts {...comparison} />}</p>
            </div>
            {comparison && comparison.places.length > 1 && <Steps scroller={scroller} />}
          </header>
          {/* The text stands on the sheet itself here, and what is folded lies deeper. */}
          <div ref={scroller} className="phone-scroll flex-auto overscroll-none text-body [&_.comparison-fold:not([data-removed])]:bg-ui-bg [&_.comparison-window]:bg-transparent">
            {found && comparison
              ? <DocumentFilesContext.Provider value={files}><Compared texts={found} comparison={comparison} document={document} chatId={chat.id} /></DocumentFilesContext.Provider>
              : <ReadState loading="Loading the change" failed="Could not read the change" load={load} onRetry={read} />}
          </div>
          <Decide change={change} artifactId={record.id} chatId={chat.id} isRead={comparison !== undefined} refusal={refusal} />
        </div>
      </div>
    </>
  );
};

const Counts = ({ additions, deletions }: Pick<DocumentComparison, "additions" | "deletions">): JSX.Element => (
  <span className="flex shrink-0 gap-1.5 tabular-nums" aria-label={`${additions} lines added, ${deletions} removed`}>
    {additions > 0 && <span className="text-ui-success">+{additions}</span>}
    {deletions > 0 && <span className="text-ui-danger">−{deletions}</span>}
  </span>
);

const DIMMED = "disabled:text-ui-text-disabled";

/** To the change before this one and to the next; dimmed where there is none. */
const Steps = ({ scroller }: { scroller: RefObject<HTMLDivElement> }): JSX.Element => {
  const [can, setCan] = useState({ back: false, on: true });
  const places = useCallback((): number[] => {
    const all = scroller.current!;
    const top = all.getBoundingClientRect().top - all.scrollTop;
    return [...all.querySelectorAll<HTMLElement>(`[data-mark^="${PLACE_ID}"]`)].map((place) => Math.max(0, place.getBoundingClientRect().top - top));
  }, [scroller]);
  useEffect(() => {
    const all = scroller.current!;
    const look = (): void => {
      const { scrollTop, scrollHeight, clientHeight } = all;
      const tops = places();
      const next = { back: tops.some((top) => top < scrollTop - NEAR_PX), on: scrollTop < scrollHeight - clientHeight - 1 && tops.some((top) => top > scrollTop + NEAR_PX) };
      setCan((before) => (before.back === next.back && before.on === next.on ? before : next));
    };
    look();
    all.addEventListener("scroll", look, { passive: true });
    const sizes = new ResizeObserver(look);
    for (const part of [all, ...all.children]) sizes.observe(part);
    return () => {
      all.removeEventListener("scroll", look);
      sizes.disconnect();
    };
  }, [scroller, places]);
  const go = (to: number | undefined): void => { if (to !== undefined) scroller.current!.scrollTo({ top: to, behavior: "smooth" }); };
  return (
    <>
      <IconButton icon={ArrowUpIcon} label="Previous change" className={DIMMED} disabled={!can.back} onClick={() => go(places().filter((top) => top < scroller.current!.scrollTop - NEAR_PX).at(-1))} />
      <IconButton icon={ArrowDownIcon} label="Next change" className={DIMMED} disabled={!can.on} onClick={() => go(places().find((top) => top > scroller.current!.scrollTop + NEAR_PX))} />
    </>
  );
};

interface ComparedProps {
  texts: { before: string; after: string };
  comparison: DocumentComparison;
  document: FoundDocument;
  chatId: string;
}

/** What was, and under it what is. A question stands there as she knows it, with what she had answered. */
const Compared = ({ texts, comparison, document: { state: { record } }, chatId }: ComparedProps): JSX.Element => {
  const parts = useTextParts(chatId, false, true, undefined, drawPicture);
  const question = useMemo(() => {
    const known = new Set(decisionCards(texts.before).map(({ id }) => id));
    return (card: DecisionCard, side: "before" | "after"): JSX.Element => (
      <ComparedQuestion card={card} side={side} isNew={side === "after" && !known.has(card.id)} answer={record.decisions?.find(({ id }) => id === card.id)?.answer} />
    );
  }, [texts.before, record.decisions]);
  return <DocumentComparisonView comparison={comparison} parts={parts} words={COMPARISON_WORDS} question={question} />;
};

interface ComparedQuestionProps {
  card: DecisionCard;
  side: "before" | "after";
  isNew: boolean;
  answer?: DecisionAnswer;
}

const ComparedQuestion = ({ card, side, isNew, answer }: ComparedQuestionProps): JSX.Element => (
  <section aria-label={card.question} className={cn("my-1 rounded-ui-12 border px-3 pt-2.5 pb-1.5", side === "before" ? "border-ui-danger/50" : "border-ui-success/50")}>
    <h3 dir="auto" className="text-row whitespace-pre-wrap wrap-anywhere">{card.question}</h3>
    {isNew ? <p className="text-note text-quiet">New question</p> : answer && <p dir="auto" className="text-note text-quiet wrap-anywhere">You chose «{answerText(answer)}»</p>}
    <div className="pt-1.5">
      <Options label={card.question}>
        {card.options.map(({ label, description }, index) => (
          <Option key={label} title={label} note={description} badge={index === card.recommended ? "Recommended" : undefined} checked={!isNew && answer?.option === label} />
        ))}
      </Options>
    </div>
  </section>
);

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
  const [isSettled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLES_MS);
    return () => clearTimeout(timer);
  }, []);
  const isOff = busy || !isSettled || !isRead;
  const decide = (accept: boolean): void => {
    const said = words?.trim();
    void act(actOnPaper(chatId, { op: "artifact.decide", artifactId, request: { changeId: change.id, accept, ...(said && !accept ? { words: said } : {}) } }));
  };
  const isDeclining = words !== undefined;
  return (
    <div data-foot className="flex shrink-0 flex-col gap-2 border-t border-ui-border px-4 py-3 short:py-1">
      {refusal && <StatusLine tone="danger">{refusal}</StatusLine>}
      {isDeclining && <Field kind="lines" autoFocus label="What's wrong? (optional)" value={words} onChange={setWords} />}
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
