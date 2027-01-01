import { useState } from "react";
import { Button } from "../kit/button";
import { StatusLine } from "../kit/status";
import { ComparisonWindow, PaperWindow, useSettled } from "./comparison-window";
import { filesOf } from "./document-files";
import type { Newer } from "./opened-text";
import type { FoundDocument } from "./read-document";

const openLabel = ({ kind, version }: Newer): string => (kind === "draft" ? "Open draft" : `Open v${version}`);

interface NewerPaperProps {
  /** With the version she reads. */
  document: FoundDocument;
  newer: Newer | undefined;
  chatId: string;
}

/** A member began the next Draft, or the next version is out, while she reads the one before it: what changed, and which of the two she reads on. */
export const NewerPaper = ({ document, newer, chatId }: NewerPaperProps): JSX.Element => (
  <PaperWindow about={newer?.isAsked ? { document, newer } : undefined} idOf={({ newer: { kind, version } }) => `${kind} ${version}`}>
    {({ document: read, newer: first }) => <Asked key={`${first.kind} ${first.version}`} document={read} newer={first} chatId={chatId} />}
  </PaperWindow>
);

/** As it was when the window came: a Draft goes on changing under it. */
const Asked = ({ document: { state: { record }, version, content = "", marks }, newer, chatId }: NewerPaperProps & { newer: Newer }): JSX.Element => {
  const isSettled = useSettled();
  const [compared] = useState(() => ({
    texts: { before: content, after: newer.text.content ?? "" }, answers: { before: marks.decisions, after: newer.text.marks.decisions }, files: filesOf(newer.text.marks.files, marks.files), note: newer.note
  }));
  return (
    <ComparisonWindow {...compared} title={newer.kind === "draft" ? "A new draft has just been created" : `v${newer.version} has just been published`} name={record.name} chatId={chatId}>
      <div data-foot className="flex shrink-0 gap-2 border-t border-ui-border px-4 py-3 *:flex-1 *:basis-0 short:py-1">
        <Button className="text-answer" disabled={!isSettled} onClick={newer.stay}>Stay on v{version}</Button>
        <Button variant="primary" className="text-answer" disabled={!isSettled} onClick={newer.open}>{openLabel(newer)}</Button>
      </div>
    </ComparisonWindow>
  );
};

/** She stayed: over the text she reads on. */
export const NewerLine = ({ newer, version }: { newer: Newer; version: number }): JSX.Element => (
  <div className="shrink-0 border-b border-ui-border px-4 py-2.5">
    <StatusLine tone={newer.kind === "draft" ? "quiet" : "warning"} action={{ label: openLabel(newer), onClick: newer.open }}>
      {newer.kind === "draft" ? "A new draft has been created" : `v${version} is outdated`}
    </StatusLine>
  </div>
);
