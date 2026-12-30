import type { KeyboardEvent, ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, ArrowElbowDownLeftIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { t, useLocale } from "@/renderer/lib/i18n";
import type { ChatAppToolApprovalScope } from "../../../shared/types";

export interface ChatApprovalOption {
  key: string;
  label: string;
  detail?: string;
  approve: boolean;
  scope?: ChatAppToolApprovalScope;
  codexDecisionId?: string;
}

/** The numbered answers of a generic approval, with its Skip or Cancel and Submit. */
export function ChatApprovalOptions(props: {
  options: ChatApprovalOption[];
  selectedIndex: number;
  /** The one the card starts with. */
  defaultIndex: number;
  submitting: boolean;
  appText: (text: string) => string;
  /** Skip or Cancel next to Submit: its label, and what it answers. */
  skipLabel?: string;
  onSkip: () => void;
  footerAction?: ReactNode;
  onSelect: (index: number) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onSubmit: () => void;
}): JSX.Element {
  useLocale();
  const { options, selectedIndex, appText } = props;
  return (
    <>
      <div
        className="chat-approval-options"
        role="listbox"
        tabIndex={0}
        aria-label={t("Approval options")}
        data-in-use={selectedIndex !== props.defaultIndex || undefined}
        onKeyDown={props.onKeyDown}
      >
        {options.map((option, index) => (
      <button
        type="button"
        role="option"
        aria-selected={index === selectedIndex}
        className={`chat-approval-option ${index === selectedIndex ? "selected" : ""}`}
        disabled={props.submitting}
        onClick={() => props.onSelect(index)}
        key={option.key}
      >
        <span className="chat-approval-option-num">{index + 1}.</span>
        <span className="chat-approval-option-copy">
          <span className="chat-approval-option-label">{appText(t(option.label))}</span>
          {option.detail && <span className="chat-approval-option-detail">{t(option.detail)}</span>}
        </span>
        {index === selectedIndex && (
          <span className="chat-approval-option-keys" aria-hidden>
            <ArrowUpIcon size={16} />
            <ArrowDownIcon size={16} />
          </span>
        )}
      </button>
        ))}
      </div>
      <div className="chat-approval-footer">
        {props.skipLabel && (
          <button
            type="button"
            className="chat-approval-skip"
            disabled={props.submitting}
            onClick={props.onSkip}
          >
            {t(props.skipLabel)}
          </button>
        )}
        <Button variant="default" size="sm" className="chat-approval-submit" disabled={props.submitting} onClick={props.onSubmit}>
          <span>{t("Submit")}</span>
          <ArrowElbowDownLeftIcon size={14} aria-hidden />
        </Button>
        {props.footerAction}
      </div>
    </>
  );
}
