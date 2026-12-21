import { Fragment, type ReactNode } from "react";
import type { Icon } from "@phosphor-icons/react";
import { HoverCard } from "radix-ui";

export interface SideStatus {
  label: string;
  tone: "success" | "link" | "danger" | "info" | "warning" | "muted";
}

interface SidePanelHoverCardProps {
  testId: string;
  icon: Icon;
  category: string;
  number?: number;
  status: SideStatus;
  title: string;
  fields?: Record<string, ReactNode>;
  comparison?: ReactNode;
  summary?: string;
  children: JSX.Element;
}

export const SidePanelHoverCard = ({
  testId, icon: Icon, category, number, status, title, fields, comparison, summary, children
}: SidePanelHoverCardProps): JSX.Element => (
  <HoverCard.Root openDelay={500} closeDelay={60}>
    <HoverCard.Trigger asChild>{children}</HoverCard.Trigger>
    <HoverCard.Portal>
      <HoverCard.Content side="left" align="start" sideOffset={12} collisionPadding={8}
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
            {Object.entries(fields).map(([key, value]) => value && (
              <Fragment key={key}><dt>{key}</dt><dd>{value}</dd></Fragment>
            ))}
          </dl>
        )}
        {comparison}
        {summary && <p className="chat-side-card-summary">{summary}</p>}
      </HoverCard.Content>
    </HoverCard.Portal>
  </HoverCard.Root>
);
