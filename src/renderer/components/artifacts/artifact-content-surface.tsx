import { useEffect, useRef, useState, type ReactNode } from "react";
import { SealCheckIcon, CheckCircleIcon, CopyIcon, UploadSimpleIcon, InfoIcon, PencilSimpleIcon } from "@phosphor-icons/react";

import { t, tOwn, useLocale } from "@/renderer/lib/i18n";
import { ALLOWED_CHANGE_NOTE } from "../../../shared/lockedChange";
import { MarkdownText } from "../content/markdown-text";
import { IconButton } from "../primitives/icon-button";
import { PaperText } from "./decision-card";
import { PaperActButton } from "./paper-act-button";
import type { PaperActs } from "./use-paper-acts";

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
  onRevise?: () => void;
  reviseDisabled?: boolean;
  onSign?: () => void;
  /** It is a Draft: Publish stands where Sign will. */
  publish?: PaperActs["publish"];
}): JSX.Element {
  useLocale();
  const [copied, setCopied] = useState(false);
  const resetRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(resetRef.current), []);
  useEffect(() => {
    setCopied(false);
    window.clearTimeout(resetRef.current);
  }, [props.content]);

  function copyContent(): void {
    void navigator.clipboard.writeText(props.content).then(() => {
      setCopied(true);
      window.clearTimeout(resetRef.current);
      resetRef.current = window.setTimeout(() => setCopied(false), 1600);
    });
  }

  return (
    <div className={`artifact-content-surface${props.publish || props.onSign ? " has-act" : ""}`} data-testid={props.testId}>
      <div className="artifact-content-fabs">
        {props.publish && (
          <PaperActButton icon={UploadSimpleIcon} name={t("Publish")} problems={props.publish.problems} disabled={props.reviseDisabled} testId="paper-publish" onPress={props.publish.act} />
        )}
        {props.onSign && <PaperActButton icon={SealCheckIcon} name={t("Sign")} disabled={props.reviseDisabled} testId="artifact-sign-shortcut" onPress={props.onSign} />}
        {props.onRevise && (
          <IconButton
            icon={PencilSimpleIcon}
            label={t("Revise")}
            tooltip={t("Revise")}
            floating
            disabled={props.reviseDisabled}
            onClick={props.onRevise}
          />
        )}
        <IconButton
          icon={copied ? CheckCircleIcon : CopyIcon}
          label={t(copied ? "Copied" : "Copy content")}
          tooltip={t(copied ? "Copied" : "Copy content")}
          floating
          data-testid="artifact-copy-content"
          onClick={copyContent}
        />
      </div>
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
