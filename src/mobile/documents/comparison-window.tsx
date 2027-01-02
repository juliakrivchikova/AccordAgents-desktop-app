import { ArrowDownIcon, ArrowUpIcon } from "@phosphor-icons/react";
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { DocumentComparisonView, PLACE_ID } from "@/components/content/document-comparison";
import { cn } from "@/lib/utils";
import { answerText, decisionCards } from "../../shared/decisionCards";
import { compareDocuments, type ComparedTexts, type DocumentComparison } from "../../shared/documentComparison";
import { sessionsMentionText } from "../../shared/sessionsViewText";
import type { ArtifactDecision, ArtifactFile, DecisionAnswer, DecisionCard } from "../../shared/types";
import { ScreenContext, useCoversInside, useNav } from "../app/nav";
import { useNames } from "../app/use-names";
import { useTextParts } from "../chat/message-text";
import { IconButton } from "../kit/button";
import { Overlay, Scrim, useOverlay, useOverlayMotion } from "../kit/overlay";
import { CardHeading } from "./card-answering";
import { CardOptions } from "./card-options";
import { questionHeading } from "./decision-card";
import { DocumentFilesContext, drawPicture } from "./document-files";
import { COMPARISON_WORDS } from "./lock-request";

/** A tap meant for what stood here as the window came does not answer it. */
const SETTLES_MS = 600;
/** So near its place a change counts as the one she is at. */
const NEAR_PX = 8;

/** Whether the window has stood there long enough to be answered. */
export const useSettled = (): boolean => {
  const [isSettled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLES_MS);
    return () => clearTimeout(timer);
  }, []);
  return isSettled;
};

/** Stands over the paper until she has said what becomes of `about`; Back leaves the paper. */
export const PaperWindow = <T,>({ about, idOf, children }: { about: T | undefined; idOf: (about: T) => string; children: (about: T) => ReactNode }): JSX.Element => {
  const nav = useNav();
  const screen = useContext(ScreenContext);
  const { top, cover } = screen;
  const { covered, inside } = useCoversInside(screen);
  const isAsked = about !== undefined;
  // It is asked as it came, and leaves with what it showed.
  const [shown, setShown] = useState({ about, isAsked });
  if (isAsked !== shown.isAsked || (isAsked && idOf(shown.about!) !== idOf(about))) setShown({ about: about ?? shown.about, isAsked });
  return (
    <Overlay open={top && isAsked} isUnder={covered} still={false} step={0} cover={cover} onClose={nothing} onBack={nav.back}>
      {shown.about !== undefined && <ScreenContext.Provider value={inside}>{children(shown.about)}</ScreenContext.Provider>}
    </Overlay>
  );
};

const nothing = (): void => undefined;

interface ComparisonWindowProps {
  title: string;
  /** Of the paper. */
  name: string;
  chatId: string;
  /** None: they are not read yet. */
  texts: ComparedTexts | undefined;
  /** What stands in place of the texts until they are. */
  unread?: ReactNode;
  /** What its member said of it: it stands there alone where the words are the same, as when a change of locked text is only asked for. */
  note?: string;
  /** Her answers in the one and in the other. */
  answers: Record<"before" | "after", readonly ArtifactDecision[] | undefined>;
  files: readonly ArtifactFile[];
  /** What she can do about it. */
  children: ReactNode;
}

/** What a text of a paper was and what it is now, over the whole screen. */
export const ComparisonWindow = ({ title, name, chatId, texts, unread, note, answers, files, children }: ComparisonWindowProps): JSX.Element => {
  const names = useNames();
  const { panel } = useOverlay();
  const motion = useOverlayMotion();
  const label = useId();
  const comparison = useMemo(() => texts && compareDocuments(texts, true), [texts]);
  const scroller = useRef<HTMLDivElement>(null);
  const held = useMemo(() => ({ chatId, files }), [chatId, files]);
  // She may be typing under it.
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, [panel]);
  return (
    <>
      <Scrim />
      <div className="phone-usable">
        <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={label} tabIndex={-1} className="phone-sheet h-full outline-none" {...motion}>
          <header className="flex shrink-0 touch-none items-center gap-2 border-b border-ui-border py-2 ps-4 pe-1.5">
            <div className="min-w-0 flex-1">
              <h2 id={label} className="text-heading">{title}</h2>
              <p className="flex gap-1.5 text-note text-ui-text-2"><span dir="auto" className="truncate">{name}</span>{comparison && <Counts {...comparison} />}</p>
            </div>
            {comparison && comparison.places.length > 1 && <Steps scroller={scroller} />}
          </header>
          {/* The text stands on the sheet itself here, and what is folded lies deeper. */}
          <div ref={scroller} className="phone-scroll flex-auto overscroll-none text-body [&_.comparison-fold:not([data-removed])]:bg-ui-bg [&_.comparison-window]:bg-transparent">
            {!texts || !comparison ? unread
              : comparison.places.length === 0 ? <p dir="auto" className="px-4 py-3 whitespace-pre-wrap text-reading wrap-anywhere">{note ? sessionsMentionText(note, names) : "Its words are the same."}</p>
              : <DocumentFilesContext.Provider value={held}><Compared texts={texts} comparison={comparison} answers={answers} chatId={chatId} /></DocumentFilesContext.Provider>}
          </div>
          {children}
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

interface ComparedProps extends Pick<ComparisonWindowProps, "answers" | "chatId"> {
  texts: ComparedTexts;
  comparison: DocumentComparison;
}

/** What was, and under it what is. A question stands there as she knows it, with what she had answered. */
const Compared = ({ texts, comparison, answers, chatId }: ComparedProps): JSX.Element => {
  const parts = useTextParts(chatId, false, true, undefined, drawPicture);
  const question = useMemo(() => {
    const known = new Set(decisionCards(texts.before).map(({ id }) => id));
    return (card: DecisionCard, side: "before" | "after"): JSX.Element => {
      const answer = answers[side]?.find(({ id }) => id === card.id)?.answer;
      return <ComparedQuestion card={card} side={side} isNew={side === "after" && !answer && !known.has(card.id)} answer={answer} />;
    };
  }, [texts.before, answers]);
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
    <CardHeading {...questionHeading(answer !== undefined, false)}>{isNew ? "New question" : answer && <span dir="auto" className="wrap-anywhere">You chose «{answerText(answer)}»</span>}</CardHeading>
    <h3 dir="auto" className="pt-0.5 text-row whitespace-pre-wrap wrap-anywhere">{card.question}</h3>
    <div className="pt-1.5">
      <CardOptions card={card} place={side} chosen={answer?.option === undefined ? [] : [answer.option]} />
    </div>
  </section>
);
