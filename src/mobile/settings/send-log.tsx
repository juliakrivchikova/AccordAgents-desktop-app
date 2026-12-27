import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { Layer } from "../app/layer";
import { usePhone } from "../app/nav";
import { useStore } from "../data/store";
import { Sheet } from "../kit/sheet";
import { KEPT_FAILURES, type SendFailure } from "../queue/send-log";
import { timeOfTry, triesOf, whatArrived, whatFailed } from "./send-log-words";

const Failed = ({ failure }: { failure: SendFailure }): JSX.Element => {
  const { firstAt, at, chatTitle, reason } = failure;
  const tries = triesOf(failure);
  return (
    <li className="grid gap-0.5 py-3">
      <span className="flex gap-2 text-caption text-quiet">
        <time dateTime={firstAt ?? at} className="shrink-0">{timeOfTry(firstAt ?? at)}</time>
        {chatTitle && <span dir="auto" className="min-w-0 truncate">{chatTitle}</span>}
      </span>
      <span dir="auto" className="text-row wrap-anywhere">{whatFailed(failure)}</span>
      <span dir="auto" className="text-note text-ui-text-2 wrap-anywhere">{reason}</span>
      {tries && <span className="text-caption text-quiet tabular-nums">{tries}</span>}
    </li>
  );
};

/** The row she reads stays under her eyes when something above it is added or grows. */
const useKeptPlace = (list: RefObject<HTMLElement>): void => {
  const tops = useRef(new Map<Element, number>());
  useLayoutEffect(() => {
    if (!list.current) return;
    const scroller = list.current.closest(".phone-scroll")!;
    const rows = [...list.current.children] as HTMLElement[];
    const read = rows.find((row) => (tops.current.get(row) ?? -1) >= scroller.scrollTop);
    const moved = read ? read.offsetTop - tops.current.get(read)! : 0;
    // On iOS any write stops the scrolling.
    if (moved !== 0 && scroller.scrollTop > 0) scroller.scrollTop += moved;
    tops.current = new Map(rows.map((row) => [row, row.offsetTop]));
  });
};

const SendLogSheet = (): JSX.Element => {
  const { queue, sendLog } = usePhone();
  const { entries } = useStore(queue.state);
  const failures = useStore(sendLog.failures);
  const list = useRef<HTMLUListElement>(null);
  useKeptPlace(list);
  useEffect(() => sendLog.markSeen(), [sendLog, failures]);
  return (
    <Sheet title="Send log">
      <p role="status" className="text-note text-ui-text-2">{whatArrived(entries, failures)}</p>
      {failures.length > 0
        ? <ul ref={list} className="divide-y divide-ui-border-subtle">{failures.map((failure) => <Failed key={`${failure.entryId ?? failure.id ?? failure.firstAt ?? failure.at} ${failure.reason}`} failure={failure} />)}</ul>
        : <p className="py-10 text-center text-note text-ui-text-2">Nothing failed to send.</p>}
      <p className="text-caption text-quiet">This phone keeps the newest {KEPT_FAILURES} failures.</p>
    </Sheet>
  );
};

/** What `nav.show({ name: "send-log" })` opens over a screen that draws this. */
export const SendLogLayer = (): JSX.Element => <Layer name="send-log">{() => <SendLogSheet />}</Layer>;
