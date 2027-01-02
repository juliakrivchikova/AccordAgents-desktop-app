import { FileTextIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import { paperStatusLabel } from "../../../shared/paperStatus";
import type { ArtifactSummary } from "../../../shared/types";
import { ArtifactApprovedMark } from "./artifact-approval-badge";
import { artifactMemberText, formatArtifactRelativeTimestamp } from "./artifact-detail";

export function ArtifactsList(props: {
  artifacts: ArtifactSummary[];
  onSelect: (artifactId: string) => void;
  emptyMessage?: string;
}): JSX.Element {
  useLocale();
  if (props.artifacts.length === 0) {
    return (
      <div className="artifacts-empty">
        {props.emptyMessage ?? t("No papers in this chat yet. Members and agents can create durable, versioned, signable documents here — plans, QA case lists, decisions, todo lists, anything.")}
      </div>
    );
  }
  return (
    <ul className="artifact-list">
      {props.artifacts.map((artifact) => (
        <li key={artifact.id}>
          <button type="button" className="artifact-list-item" onClick={() => props.onSelect(artifact.id)}>
            <span className="artifact-list-mark" aria-hidden>
              <FileTextIcon size={15} />
            </span>
            <span className="artifact-list-body">
              <span className="artifact-list-line">
                <span className="artifact-list-name">{artifact.name}</span>
                {artifact.approval.state === "approved" && <ArtifactApprovedMark />}
              </span>
              <span className="artifact-list-meta">
                {artifact.lifecycle === "collecting_drafts" ? (
                  <>{t("{submitted} of {required} proposals", { submitted: artifact.submittedDraftCount, required: artifact.requiredDraftCount })}</>
                ) : (
                  <>{t(paperStatusLabel(artifact))} · {artifactMemberText(artifact.owner)} · {t("Updated {when}", { when: formatArtifactRelativeTimestamp(artifact.updatedAt) })}</>
                )}
              </span>
              {artifact.labels.length > 0 && (
                <span className="artifact-labels">
                  {artifact.labels.map((label) => <span key={label} className="artifact-label">{label}</span>)}
                </span>
              )}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
