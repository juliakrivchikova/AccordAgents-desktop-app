import { ArrowsLeftRightIcon } from "@phosphor-icons/react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "../kit/button";
import { CopyButton } from "../kit/copy";

/** Code, a command or an output, to read and to copy. Long lines wrap until she wants them as they are. `words`: the text with the marks on it. */
export const CodeBlock = ({ text, language, words }: { text: string; language?: string; words?: ReactNode }): JSX.Element => {
  const [wraps, setWraps] = useState(true);
  return (
    <div className="overflow-clip rounded-ui-8 border border-ui-border bg-ui-code">
      <div className="flex min-h-11 items-center border-b border-ui-border ps-3 text-caption text-quiet">
        <span className="min-w-0 flex-1 truncate">{language || "Code"}</span>
        <Button variant="text" className="shrink-0 px-3" onClick={() => setWraps(!wraps)}>{wraps ? "Unwrap" : "Wrap"}</Button>
        <CopyButton text={text} label="Copy" className="shrink-0 px-3" />
      </div>
      <pre dir="ltr" className={cn("overflow-x-auto overscroll-x-contain p-3 font-mono text-literal", wraps ? "whitespace-pre-wrap" : "whitespace-pre")}><code>{words ?? text}</code></pre>
    </div>
  );
};

/** A table wider than the screen moves inside its own frame, and says that it does. Its first column stays where that leaves half the frame to the others. */
export const TableFrame = ({ children }: { children: JSX.Element }): JSX.Element => {
  const box = useRef<HTMLDivElement>(null);
  const [isWide, setWide] = useState(false);
  const [isHeld, setHeld] = useState(false);
  useLayoutEffect(() => {
    const frame = box.current!;
    const sizes = new ResizeObserver(() => {
      setWide(frame.scrollWidth > frame.clientWidth);
      setHeld(frame.querySelector("th")!.offsetWidth * 2 <= frame.clientWidth);
    });
    for (const part of [frame, frame.firstElementChild!]) sizes.observe(part);
    return () => sizes.disconnect();
  }, []);
  return (
    <div className="overflow-clip rounded-ui-8 border border-ui-border">
      {isWide && <p className="flex items-center gap-2 border-b border-ui-border px-2 py-1 text-caption text-quiet"><ArrowsLeftRightIcon size={16} aria-hidden />Scroll table</p>}
      <div ref={box} data-held={(isWide && isHeld) || undefined} className="overflow-x-auto overscroll-x-contain">{children}</div>
    </div>
  );
};
