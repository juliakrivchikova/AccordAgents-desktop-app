import { useId, useMemo } from "react";
import { PulseIcon, CaretDownIcon, CaretRightIcon, NotePencilIcon, GlobeIcon, ShieldCheckIcon, TerminalIcon, WarningIcon, WrenchIcon } from "@phosphor-icons/react";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";

import type { ChatAgentActivityEvent, ChatAgentActivityKind } from "../../../shared/types";
import { chatActivityGroupSummary } from "../../../shared/processingTranscript";
import { isReplyCardEvent } from "../../../shared/replyCards";
import { ChatReplyCard } from "./chat-reply-cards";
import type { ChatActivityDisclosureState } from "./use-chat-activity-disclosure";

/**
 * One line per run of consecutive activities. While the member is still in the run, the line
 * shows the current activity, shimmering, and the next one replaces it; once the member moves
 * on, it shows the count. Either way it expands to the full list, which keeps growing while live.
 */
export function ChatInlineActivityGroup(props: {
  activityDisclosure: ChatActivityDisclosureState;
  events: ChatAgentActivityEvent[];
  live: boolean;
}): JSX.Element {
  const { activityDisclosure, events, live } = props;
  const listId = useId();
  // The group is open while any of its events carries the open mark. Opening marks the newest
  // event, so the state survives the oldest events being trimmed and the run being regrouped.
  const disclosureKeys = events.map((event) => activityGroupDisclosureKey(event.id));
  const openKeys = disclosureKeys.filter((key) => activityDisclosure.expandedActivityIds.has(key));
  const expanded = openKeys.length > 0;
  const toggle = () => {
    if (expanded) {
      openKeys.forEach((key) => activityDisclosure.toggleActivity(key));
    } else if (disclosureKeys.length > 0) {
      activityDisclosure.toggleActivity(disclosureKeys[disclosureKeys.length - 1]);
    }
  };
  const current = events[events.length - 1];
  const showCurrent = live && !expanded && Boolean(current);
  const label = showCurrent ? current.label : chatActivityGroupSummary(events.length);
  return (
    <div className={`chat-inline-activity-group${live ? " is-live" : ""}`}>
      <button
        type="button"
        className="chat-inline-activity-heading chat-inline-activity-toggle"
        aria-controls={expanded ? listId : undefined}
        aria-expanded={expanded}
        title={label}
        onClick={toggle}
      >
        {expanded
          ? <CaretDownIcon className="chat-inline-activity-disclosure-icon" size={14} aria-hidden />
          : <CaretRightIcon className="chat-inline-activity-disclosure-icon" size={14} aria-hidden />}
        <span className={showCurrent ? "streaming-status-label" : undefined}>{label}</span>
      </button>
      {expanded && (
        <div id={listId} className="chat-inline-activity-group-list">
          {events.map((event, index) => (
            <ChatInlineActivityEvent
              activityDisclosure={activityDisclosure}
              event={event}
              live={live && index === events.length - 1}
              key={event.id}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function activityGroupKey(events: ChatAgentActivityEvent[]): string {
  return `activity-group:${events[0]?.id ?? "empty"}`;
}

/** Group disclosure shares the activity set with event ids; the prefix keeps the two apart. */
function activityGroupDisclosureKey(eventId: string): string {
  return `activity-group:${eventId}`;
}

export function ChatInlineActivityEvent(props: {
  activityDisclosure: ChatActivityDisclosureState;
  event: ChatAgentActivityEvent;
  live?: boolean;
}): JSX.Element | null {
  // An answered card its turn asked, where it was asked (replyCards.ts).
  return isReplyCardEvent(props.event) ? <ChatReplyCard event={props.event} /> : <ChatInlineActivityStep {...props} />;
}

function ChatInlineActivityStep(props: {
  activityDisclosure: ChatActivityDisclosureState;
  event: ChatAgentActivityEvent;
  live?: boolean;
}): JSX.Element {
  const { activityDisclosure, event } = props;
  const Icon = iconForActivityKind(event.kind);
  const detailId = useId();
  const activityExpanded = activityDisclosure.expandedActivityIds.has(event.id);
  const detailExpanded = activityDisclosure.fullyExpandedDetailIds.has(event.id);
  const detailRevealed = activityDisclosure.revealedDetailIds.has(event.id);
  const rawDetail = event.detail;
  const maskedDetail = useMemo(() => rawDetail ? maskActivityDetailSecrets(rawDetail) : undefined, [rawDetail]);
  const displayDetail = detailRevealed && activityExpanded ? rawDetail : maskedDetail;
  const detailIsMasked = Boolean(rawDetail && maskedDetail && rawDetail !== maskedDetail);
  const detailIsLong = Boolean(rawDetail && (rawDetail.length > 600 || rawDetail.split(/\n/).length > 6));
  const labelClassName = props.live ? "streaming-status-label" : undefined;
  return (
    <div className={`chat-inline-activity-event is-${event.kind}${props.live ? " is-live" : ""}`}>
      {displayDetail ? (
        <button
          type="button"
          className="chat-inline-activity-heading chat-inline-activity-toggle"
          aria-controls={detailId}
          aria-expanded={activityExpanded}
          title={event.label}
          onClick={() => activityDisclosure.toggleActivity(event.id)}
        >
          {activityExpanded
            ? <CaretDownIcon className="chat-inline-activity-disclosure-icon" size={14} aria-hidden />
            : <CaretRightIcon className="chat-inline-activity-disclosure-icon" size={14} aria-hidden />}
          <span className={labelClassName}>{event.label}</span>
        </button>
      ) : (
        <div className="chat-inline-activity-heading" title={event.label}>
          <Icon className="chat-inline-activity-kind-icon" size={14} aria-hidden />
          <span className={labelClassName}>{event.label}</span>
        </div>
      )}
      {displayDetail && (
        <div id={detailId} className="chat-inline-activity-content" hidden={!activityExpanded}>
          <pre className={`chat-inline-activity-detail ${detailIsLong && !detailExpanded ? "is-collapsed" : ""}`}>{displayDetail}</pre>
          {(detailIsMasked || detailIsLong) && (
            <div className="chat-inline-activity-actions">
              {detailIsMasked && (
                <button
                  type="button"
                  className="chat-inline-activity-action"
                  onClick={() => activityDisclosure.toggleDetailReveal(event.id)}
                >
                  <span>{detailRevealed ? "Hide" : "Reveal"}</span>
                </button>
              )}
              {detailIsLong && (
                <button
                  type="button"
                  className="chat-inline-activity-action is-detail-length-toggle"
                  onClick={() => activityDisclosure.toggleDetailLength(event.id)}
                >
                  <span>{detailExpanded ? "Show less" : "Show more"}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function maskActivityDetailSecrets(detail: string): string {
  return detail
    .replace(/\b(Authorization\s*:\s*Bearer\s+)([^\s"',;]+)/gi, "$1••••")
    .replace(/((?:^|[\s,{])["']?[A-Za-z0-9_.-]*(?:token|key|password|secret)[A-Za-z0-9_.-]*["']?\s*(?:=|:)\s*["']?)([^\s"',;}]+)/gim, "$1••••");
}

function iconForActivityKind(kind: ChatAgentActivityKind): PhosphorIcon {
  if (kind === "command") {
    return TerminalIcon;
  }
  if (kind === "tool") {
    return WrenchIcon;
  }
  if (kind === "file-edit") {
    return NotePencilIcon;
  }
  if (kind === "web") {
    return GlobeIcon;
  }
  if (kind === "approval") {
    return ShieldCheckIcon;
  }
  return kind === "warning" ? WarningIcon : PulseIcon;
}
