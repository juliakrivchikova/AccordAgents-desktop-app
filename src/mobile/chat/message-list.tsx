import { ArrowDownIcon } from "@phosphor-icons/react";
import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { cn } from "@/lib/utils";
import { Body } from "../app/screen";
import type { Load } from "../data/load";
import { Button } from "../kit/button";
import { Empty, StatusLine } from "../kit/status";
import { firstDrawn, PAGE_ROWS, type First } from "./list-range";
import { followReading, type Reading } from "./reading";

export interface MessageListHandle {
  toEnd(): void;
}

interface MessageListProps<T> {
  items: readonly T[];
  keyOf: (item: T) => string;
  draw: (item: T, index: number) => ReactNode;
  /** Earlier items, on the phone or on the server. */
  earlier?: { load: Load; read: () => void };
  /** All of it from the start, however long: a thread. */
  whole?: boolean;
  /** The item she came for: it is put at the top and marked until her first touch. */
  landOn?: string;
  onRefresh?: () => void;
  handle?: Ref<MessageListHandle>;
}

/** The scrolling list of a chat, a thread or a session: it stays where she reads, and at the end while she is there. */
export const MessageList = <T,>({ items, keyOf, draw, earlier, whole, landOn, onRefresh, handle }: MessageListProps<T>): JSX.Element => {
  const list = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const reading = useRef<Reading>();
  const [isAway, setAway] = useState(false);
  const [first, setFirst] = useState<First | undefined>(whole ? "all" : undefined);
  const [touched, setTouched] = useState<string>();
  const sought = landOn !== undefined && touched !== landOn ? landOn : undefined;

  const keys = items.map(keyOf);
  const start = firstDrawn(keys, first, sought);
  const begins = keys[start];
  if (first !== "all" && begins !== undefined && (first?.key !== begins || first.index !== start)) setFirst({ key: begins, index: start });

  const touch = useRef<() => void>(() => undefined);
  touch.current = () => setTouched(landOn);
  useLayoutEffect(() => {
    const follow = followReading(list.current!, rows.current!, { away: setAway, touch: () => touch.current() });
    reading.current = follow;
    return follow.stop;
  }, []);
  useLayoutEffect(() => {
    if (sought && target.current) reading.current?.land(target.current);
    else reading.current?.keep();
  });
  const toEnd = (glide: boolean): void => {
    touch.current();
    reading.current?.toEnd(glide);
  };
  useImperativeHandle(handle, () => ({ toEnd: () => toEnd(false) }));

  const showEarlier = (): void => {
    const next = Math.max(0, start - PAGE_ROWS);
    setFirst(start > 0 ? { key: keys[next]!, index: next } : "all");
    if (start === 0) earlier?.read();
  };
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <Body ref={list} onRefresh={onRefresh}>
        {(start > 0 || earlier) && (
          <div className="flex flex-col items-center px-4 pt-2">
            <Button variant="text" busy={start === 0 && earlier?.load.state === "reading"} onClick={showEarlier}>Earlier messages</Button>
            {start === 0 && earlier?.load.state === "failed" && <StatusLine tone="danger">{earlier.load.failure.reason}</StatusLine>}
          </div>
        )}
        <div ref={rows} role="log" aria-live="off" aria-label="Messages" className="flow-root px-4 pt-4">
          {items.slice(start).map((item, index) => {
            const key = keys[start + index]!;
            const isTarget = key === sought;
            return (
              // Contained: a spinner in one of 2,000 rows would have the browser go over all of them on every frame.
              <div key={key} ref={isTarget ? target : undefined} className={cn("contain-layout not-empty:mb-4 compact:not-empty:mb-2", isTarget && "-mx-2 rounded-ui-8 bg-ui-select px-2")}>
                {draw(item, start + index)}
              </div>
            );
          })}
        </div>
        {items.length === 0 && !earlier && <Empty title="No messages yet" />}
      </Body>
      {isAway && (
        <Button className="absolute bottom-2 left-1/2 z-1 -translate-x-1/2 rounded-ui-8 bg-ui-elevated px-3 text-note text-ui-link shadow-ui-md in-data-checking:bottom-10" onClick={() => toEnd(true)}>
          <ArrowDownIcon size={18} />Latest
        </Button>
      )}
    </div>
  );
};
