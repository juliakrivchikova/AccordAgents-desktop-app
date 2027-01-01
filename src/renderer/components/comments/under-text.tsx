import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Holds an element that is drawn elsewhere: what is in it stays as it is when its place in the text moves. */
const Host = ({ element }: { element: HTMLElement }): JSX.Element => {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { slot.current?.append(element); }, [element]);
  return <div ref={slot} className="comment-slot" />;
};

/** The same within a line. */
export const InlineHost = ({ element }: { element: HTMLElement }): JSX.Element => {
  const slot = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => { slot.current?.append(element); }, [element]);
  return <span ref={slot} />;
};

/** Something under a place of a text: a comment, a paragraph taken out. */
export interface UnderText {
  id: string;
  at: number;
  node: ReactNode;
}

/**
 * What stands under the places of a text (NotedMarkdown), each in an element
 * of its own: what is typed into it stays when the text around it is drawn
 * again. `drawUnder` is for the text's notes, `hosted` is drawn beside the
 * text. `writing`: a box just opened, brought into view when it is under the
 * last lines on screen.
 */
export function useUnderText(all: readonly UnderText[], writing: string | undefined): { drawUnder: (id: string) => ReactNode; hosted: ReactNode } {
  const hosts = useRef(new Map<string, HTMLElement>());
  const hosted = all.map((item) => ({ ...item, host: hosts.current.get(item.id) ?? window.document.createElement("div") }));
  hosts.current = new Map(hosted.map(({ id, host }) => [id, host]));
  const drawUnder = useCallback((id: string) => {
    const element = hosts.current.get(id);
    return element ? <Host element={element} /> : null;
  }, []);

  // A new version drawn while a comment is being typed moves its field: the caret stays in it.
  const typing = hosted.some(({ host }) => host.contains(window.document.activeElement)) ? window.document.activeElement as HTMLElement : undefined;
  useLayoutEffect(() => {
    if (typing && window.document.activeElement !== typing) typing.focus({ preventScroll: true });
  });
  useLayoutEffect(() => { if (writing) hosts.current.get(writing)?.scrollIntoView?.({ block: "nearest" }); }, [writing]);
  return { drawUnder, hosted: hosted.map(({ id, node, host }) => createPortal(node, host, id)) };
}
