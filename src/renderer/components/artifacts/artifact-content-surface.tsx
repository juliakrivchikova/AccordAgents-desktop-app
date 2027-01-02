import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { SealCheckIcon, CheckCircleIcon, CopyIcon, InfoIcon, PencilSimpleIcon, UploadSimpleIcon } from "@phosphor-icons/react";

import { t, tOwn, useLocale } from "@/renderer/lib/i18n";
import { ALLOWED_CHANGE_NOTE } from "../../../shared/lockedChange";
import { useDelayedFlag } from "@/components/ui/delayed";
import { MarkdownText } from "../content/markdown-text";
import { IconButton } from "../primitives/icon-button";
import { PaperText } from "./decision-card";
import { PaperActButton } from "./paper-act-button";
import { SETTLES_MS } from "./paper-change-window";
import type { PaperActs } from "./use-paper-acts";
import { REVISED_TEXT } from "./use-text-edit";

interface PaperActionsProps {
  content: string;
  /** Over the text, in its corner; without it, in a row above it. */
  floating?: boolean;
  size?: "sm" | "xs";
  disabled?: boolean;
  /** Of a Draft. */
  publish?: PaperActs["publish"];
  /** Of a version the User can sign, which is never a Draft: Sign stands where Publish stood (the User, 2027-01-02). */
  onSign?: () => void;
  onRevise?: () => void;
  /** All of the text is being edited: the pencil stays lit, and leads back into it. */
  isRevising?: boolean;
}

const goOnRevising = ({ currentTarget }: MouseEvent): void => currentTarget.closest(".paper-pane")?.querySelector<HTMLElement>(`.${REVISED_TEXT}`)?.focus();

/** What is done with the text on screen. */
export const PaperActions = ({ content, floating = false, size = "sm", disabled, publish, onSign, onRevise, isRevising }: PaperActionsProps): JSX.Element => {
  useLocale();
  const [copied, setCopied] = useState(false);
  const resetRef = useRef<number | undefined>(undefined);
  const look = { floating, size };
  // A second press on Publish does not sign what it has just published.
  const isSignSettled = useDelayedFlag(onSign !== undefined, SETTLES_MS);

  useEffect(() => () => window.clearTimeout(resetRef.current), []);
  useEffect(() => {
    setCopied(false);
    window.clearTimeout(resetRef.current);
  }, [content]);

  function copyContent(): void {
    void navigator.clipboard.writeText(content).then(() => {
      setCopied(true);
      window.clearTimeout(resetRef.current);
      resetRef.current = window.setTimeout(() => setCopied(false), 1600);
    });
  }

  const copy = t(copied ? "Copied" : "Copy content");
  return (
    <>
      {publish && <PaperActButton size={look.size} icon={UploadSimpleIcon} name={t("Publish")} problems={publish.problems} disabled={disabled} testId="paper-publish" onPress={publish.act} />}
      {onSign && <PaperActButton size={look.size} icon={SealCheckIcon} name={t("Sign")} disabled={disabled} testId="paper-sign" onPress={() => { if (isSignSettled) onSign(); }} />}
      {onRevise && <IconButton {...look} icon={PencilSimpleIcon} label={t("Revise")} tooltip={t("Revise")} disabled={disabled} pressed={isRevising} onClick={isRevising ? goOnRevising : onRevise} />}
      <IconButton {...look} icon={copied ? CheckCircleIcon : CopyIcon} label={copy} tooltip={copy} data-testid="artifact-copy-content" onClick={copyContent} />
    </>
  );
};

export function ArtifactContentSurface(props: {
  content: string;
  /** The content drawn with what stands on it (ArtifactText); without it, as it only reads. */
  children?: ReactNode;
  testId: string;
  note?: string;
  /** The document's unsigned rationale, shown apart from what was signed. */
  rationale?: string;
  /** The document asks for signatures: the rationale is marked as not signed. */
  asksSignatures?: boolean;
  /** In the corner of the text (PaperActions). */
  actions?: ReactNode;
}): JSX.Element {
  useLocale();
  return (
    <div className="artifact-content-surface" data-testid={props.testId}>
      {props.actions && <div className="artifact-content-fabs">{props.actions}</div>}
      <div className="artifact-content-markdown">
        {props.children ?? <PaperText content={props.content} />}
        {props.note ? (
          <div className="artifact-version-note">
            <InfoIcon size={14} aria-hidden />
            <span><strong>{t("Note")}</strong> — {tOwn(props.note, ALLOWED_CHANGE_NOTE)}</span>
          </div>
        ) : null}
        {props.rationale ? (
          <section className="artifact-rationale" data-testid="artifact-rationale" aria-label={t("Details")}>
            <div className="artifact-rationale-head"><strong>{t("Details")}</strong>{props.asksSignatures ? ` ${t("(not signed)")}` : null}</div>
            <MarkdownText content={props.rationale} />
          </section>
        ) : null}
      </div>
    </div>
  );
}
