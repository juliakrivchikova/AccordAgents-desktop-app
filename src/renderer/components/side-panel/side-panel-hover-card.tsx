import { Fragment, type ReactNode } from "react";
import type { Icon } from "@phosphor-icons/react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { t, useLocale } from "@/renderer/lib/i18n";

export interface SideStatus {
  label: string;
  tone: "success" | "link" | "danger" | "info" | "warning" | "muted";
}

/** What a card says about its row, one line each. */
type SideCardField = "Author" | "Branch" | "By" | "Checks" | "Diff" | "Elapsed" | "Owner" | "Review" | "Source" | "Time" | "Updated";

interface SidePanelHoverCardProps {
  testId: string;
  icon: Icon;
  category: string;
  number?: number;
  status: SideStatus;
  title: string;
  fields?: Partial<Record<SideCardField, ReactNode>>;
  comparison?: ReactNode;
  summary?: string;
  children: JSX.Element;
}

export const SidePanelHoverCard = ({
  testId, icon: Icon, category, number, status, title, fields, comparison, summary, children
}: SidePanelHoverCardProps): JSX.Element => {
  useLocale();
  return (
    <HoverCard openDelay={500} closeDelay={60}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent side="left" align="start" sideOffset={12} collisionPadding={8}
        className="chat-agent-card chat-side-card" data-testid={testId}>
        <header className="chat-side-card-head">
          <Icon size={14} aria-hidden />
          <span className="chat-side-card-category">{category}</span>
          {number !== undefined && <span>#{number}</span>}
          <span className={`chat-side-status is-${status.tone}`}>{status.label}</span>
        </header>
        <strong className="chat-agent-card-title">{title}</strong>
        {fields && (
          <dl>
            {(Object.keys(fields) as SideCardField[]).map((key) => fields[key] && (
              <Fragment key={key}><dt>{t(key)}</dt><dd>{fields[key]}</dd></Fragment>
            ))}
          </dl>
        )}
        {comparison}
        {summary && <p className="chat-side-card-summary">{summary}</p>}
      </HoverCardContent>
    </HoverCard>
  );
};
