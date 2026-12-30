import type { ReactNode } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import { MarkdownText } from "../content/markdown-text";
import { SeverityBadge, StatusBadge } from "../primitives";
import {
  formatArchivedTime,
  type ArchivedDecision,
  type ArchivedFinding,
  type ArchivedNote
} from "./archived-conversation-data";

interface ArchivedMetaProps {
  author?: string;
  meta?: string;
  createdAt?: string;
  badges?: ReactNode;
}

interface ArchivedEntryProps extends ArchivedMetaProps {
  content: string;
  markdown?: boolean;
}

interface ArchivedTextProps {
  content: string;
  markdown: boolean;
}

interface ArchivedNotesProps {
  notes: ArchivedNote[];
}

interface ArchivedDecisionCardProps {
  item: ArchivedDecision;
}

interface ArchivedFindingCardProps {
  item: ArchivedFinding;
}

interface ArchivedDisclosureProps {
  title: string;
  badges: ReactNode;
  author?: string;
  createdAt?: string;
  children: ReactNode;
}

/** Who wrote a stored text and when, then the text. */
export const ArchivedEntry = ({ content, markdown = true, ...meta }: ArchivedEntryProps): JSX.Element => (
  <div className="flex min-w-0 flex-col gap-1">
    <ArchivedMeta {...meta} />
    <ArchivedText content={content} markdown={markdown} />
  </div>
);

export const ArchivedText = ({ content, markdown }: ArchivedTextProps): JSX.Element => (
  <div className="min-w-0 text-ui-14 text-ui-text wrap-anywhere">
    {markdown ? <MarkdownText content={content} /> : <div className="whitespace-pre-wrap">{content}</div>}
  </div>
);

export const ArchivedNotes = ({ notes }: ArchivedNotesProps): JSX.Element => (
  <>
    {notes.map((note) => (
      <ArchivedEntry key={note.key} author={note.author} meta={note.meta} createdAt={note.createdAt} content={note.content} />
    ))}
  </>
);

export const ArchivedDecisionCard = ({ item }: ArchivedDecisionCardProps): JSX.Element => {
  useLocale();
  return (
    <ArchivedDisclosure
      title={item.title}
      badges={<StatusBadge tone={item.answered ? "success" : "neutral"}>{t(item.answered ? "answered" : "not answered")}</StatusBadge>}
      author={item.author}
      createdAt={item.createdAt}
    >
      {item.question && <ArchivedText content={item.question} markdown />}
      {item.impact && <ArchivedText content={item.impact} markdown />}
      {item.options.length > 0 && (
        <ul className="flex flex-col gap-1">
          {item.options.map((option) => (
            <li key={option.id} className="rounded-ui-8 border border-ui-border-subtle px-3 py-2 text-ui-13 text-ui-text">
              <span className="font-medium">{option.label}</span>
              {item.recommendedOptionId === option.id && <span className="ml-2 text-ui-12 text-ui-text-3">{t("Recommended")}</span>}
              {item.selectedOptionId === option.id && <span className="ml-2 text-ui-12 text-ui-text-3">{t("Chosen")}</span>}
              {option.description && <div className="mt-1 text-ui-12 text-ui-text-2">{option.description}</div>}
            </li>
          ))}
        </ul>
      )}
      <ArchivedNotes notes={item.notes} />
    </ArchivedDisclosure>
  );
};

export const ArchivedFindingCard = ({ item }: ArchivedFindingCardProps): JSX.Element => {
  useLocale();
  return (
    <ArchivedDisclosure
      title={item.title}
      badges={(
        <>
          {item.severity && <SeverityBadge severity={item.severity} />}
          <StatusBadge tone="neutral">{t(item.statusLabel)}</StatusBadge>
        </>
      )}
      author={item.author}
      createdAt={item.createdAt}
    >
      {item.content && <ArchivedText content={item.content} markdown />}
      <ArchivedNotes notes={item.notes} />
    </ArchivedDisclosure>
  );
};

export const ArchivedMeta = ({ author, meta, createdAt, badges }: ArchivedMetaProps): JSX.Element => {
  useLocale();
  const time = formatArchivedTime(createdAt);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-12 text-ui-text-3">
      {author && <strong className="font-medium text-ui-text">{t(author)}</strong>}
      {meta && <span>{t(meta)}</span>}
      {time && <time dateTime={createdAt}>{time}</time>}
      {badges}
    </div>
  );
};

/** One stored item: its title and marks on the line that opens it. */
const ArchivedDisclosure = ({ title, badges, author, createdAt, children }: ArchivedDisclosureProps): JSX.Element => (
  <details className="group rounded-ui-8 border border-ui-border bg-ui-panel">
    <summary className="flex cursor-pointer list-none items-start gap-2 rounded-ui-8 p-3 outline-none transition-colors duration-120 ease-ui-out hover:bg-ui-row-hover focus-visible:ring-2 focus-visible:ring-ui-focus-ring [&::-webkit-details-marker]:hidden">
      <CaretRightIcon size={14} aria-hidden className="mt-0.5 shrink-0 text-ui-text-3 transition-transform duration-120 ease-ui-out group-open:rotate-90" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 text-ui-14 font-medium text-ui-text wrap-anywhere">{title}</span>
          {badges}
        </div>
        <ArchivedMeta author={author} createdAt={createdAt} />
      </div>
    </summary>
    <div className="flex flex-col gap-3 border-t border-ui-border-subtle px-4 py-3">{children}</div>
  </details>
);
