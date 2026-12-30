import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { ChatTextIcon } from "@phosphor-icons/react";

import { NotedMarkdown } from "@/components/content/markdown";
import type { MarkdownNotes } from "@/components/content/markdown-notes";
import { Button } from "@/components/ui/button";
import { documentText, locatePassage } from "../../../shared/documentText";
import type { PublishedArtifactReadResult } from "../../../shared/types";
import { CommentItem } from "../comments/comment-item";
import { useArtifactComments } from "../comments/use-artifact-comments";
import { useMarkdownParts } from "../content/markdown-text";
import { TextSelectionMenu, useTextSelection } from "./text-selection-menu";

/** Holds an element that is drawn elsewhere: what is in it stays as it is when its place in the text moves. */
const Host = ({ element }: { element: HTMLElement }): JSX.Element => {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { slot.current?.append(element); }, [element]);
  return <div ref={slot} className="comment-slot" />;
};

/** A version of an artifact as it is read, with the User's comments on the
 *  words they are about, and the menu to write one on what she selects. */
export const ArtifactText = ({ detail }: { detail: PublishedArtifactReadResult }): JSX.Element => {
  const { content } = detail.version;
  const parts = useMarkdownParts();
  const { text } = useMemo(() => documentText(content), [content]);
  const comments = useArtifactComments(detail, text);
  const area = useRef<HTMLDivElement>(null);
  const { selection, clear } = useTextSelection(area, comments && text);

  const hosts = useRef(new Map<string, HTMLElement>());
  const items = comments?.items;
  const placed = useMemo(() => {
    const kept = new Map<string, HTMLElement>();
    const all = (items ?? []).map((item) => {
      const host = hosts.current.get(item.id) ?? document.createElement("div");
      kept.set(item.id, host);
      return { item, host, ...locatePassage(text, item.place.passage) };
    });
    hosts.current = kept;
    return all;
  }, [items, text]);

  const drawUnder = useCallback((id: string) => {
    const element = hosts.current.get(id);
    return element ? <Host element={element} /> : null;
  }, []);
  const notes = useMemo((): MarkdownNotes => ({
    marks: placed.filter(({ found }) => found).map(({ item, from, to }) => ({ id: item.id, from, to, className: "commented-text" })),
    under: placed.map(({ item, to }) => ({ id: item.id, at: to })),
    drawUnder
  }), [placed, drawUnder]);

  // A new version drawn while a comment is being typed moves its field: the caret stays in it.
  const typing = placed.some(({ host }) => host.contains(document.activeElement)) ? document.activeElement as HTMLElement : undefined;
  useLayoutEffect(() => {
    if (typing && document.activeElement !== typing) typing.focus({ preventScroll: true });
  });
  // A box opened under the last lines on screen comes into view.
  const writing = placed.find(({ item }) => item.draft && !item.draft.text)?.host;
  useLayoutEffect(() => { writing?.scrollIntoView?.({ block: "nearest" }); }, [writing]);

  return (
    <div ref={area} className="artifact-text">
      <NotedMarkdown content={content} parts={parts} notes={notes} />
      {comments && placed.map(({ item, host }) => createPortal(<CommentItem item={item} comments={comments} />, host, item.id))}
      {comments && selection && (
        <TextSelectionMenu selection={selection}>
          <Button type="button" variant="ghost" size="sm" onClick={() => { comments.start(selection); clear(); }}><ChatTextIcon size={14} aria-hidden /> Comment</Button>
        </TextSelectionMenu>
      )}
    </div>
  );
};
