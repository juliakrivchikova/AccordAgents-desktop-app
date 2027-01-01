import { useState } from "react";
import { FileTextIcon, PlusIcon } from "@phosphor-icons/react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, useLocale } from "@/renderer/lib/i18n";
import { isDraft, paperStatusLabel } from "../../../shared/paperStatus";
import type { ArtifactSummary } from "../../../shared/types";
import { ArtifactApprovedMark } from "../artifacts/artifact-approval-badge";
import { formatArtifactRelativeTimestamp } from "../artifacts/artifact-detail";
import { IconButton } from "../primitives";
import { SIDE_PANEL_PREVIEW_LIMIT, SidePanelSection, SidePanelShowAll, SidePanelSubfold } from "./side-panel-section";

export interface ChatSideArtifactsSectionProps {
  artifacts: readonly ArtifactSummary[];
  loading?: boolean;
  fold: { open: boolean; toggle: () => void };
  archivedFold: { open: boolean; toggle: () => void };
  onOpenArtifact: (artifactId: string) => void;
  onCreateArtifact: () => void;
}

const artifactCompactMeta = (artifact: ArtifactSummary): string => {
  if (artifact.lifecycle === "collecting_drafts") {
    return t("{submitted} of {required} proposals", { submitted: artifact.submittedDraftCount, required: artifact.requiredDraftCount });
  }
  return isDraft(artifact) ? t("Draft") : `v${artifact.headVersion}`;
};

const artifactTooltipText = (artifact: ArtifactSummary): string => {
  const { name } = artifact;
  if (artifact.lifecycle === "collecting_drafts") return `${name} (${artifactCompactMeta(artifact)})`;
  const updated = formatArtifactRelativeTimestamp(artifact.updatedAt);
  return artifact.paper ? t("{name} ({status}, {updated})", { name, status: t(paperStatusLabel(artifact)), updated }) : t("{name} (v{version}, {updated})", { name, version: artifact.headVersion, updated });
};

interface SideArtifactRowProps {
  artifact: ArtifactSummary;
  archived?: boolean;
  onOpen: (artifactId: string) => void;
}

const SideArtifactRow = ({ artifact, archived, onOpen }: SideArtifactRowProps): JSX.Element => {
  useLocale();
  return (
    <li>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className={`chat-side-row${archived ? " is-muted" : ""}`}
            onClick={() => onOpen(artifact.id)}
            data-testid="chat-side-artifact-row"
            data-artifact-id={artifact.id}
          >
            <span className="chat-side-row-icon" aria-hidden>
              <FileTextIcon size={14} />
            </span>
            <span className="chat-side-row-title">{artifact.name}</span>
            {artifact.approval.state === "approved" && <ArtifactApprovedMark />}
            <span className="chat-side-row-end">{artifactCompactMeta(artifact)}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="left">{artifactTooltipText(artifact)}</TooltipContent>
      </Tooltip>
    </li>
  );
};

export const ChatSideArtifactsSection = ({
  artifacts,
  loading,
  fold,
  archivedFold,
  onOpenArtifact,
  onCreateArtifact
}: ChatSideArtifactsSectionProps): JSX.Element => {
  useLocale();
  const [showAll, setShowAll] = useState(false);
  const active = artifacts.filter((artifact) => !artifact.archivedAt);
  const archived = artifacts.filter((artifact) => Boolean(artifact.archivedAt));
  const empty = active.length === 0 && archived.length === 0;
  const visibleActive = showAll ? active : active.slice(0, SIDE_PANEL_PREVIEW_LIMIT);

  return (
    <SidePanelSection
      title={t("Papers")}
      count={active.length}
      fold={fold}
      loading={loading}
      staticHeader={empty}
      testId="chat-side-artifacts"
      foldTestId="chat-artifacts-fold"
      action={
        <IconButton
          size="xs"
          icon={PlusIcon}
          label={t("New paper")}
          tooltip={t("New paper")}
          data-testid="chat-side-artifacts-new"
          onClick={onCreateArtifact}
        />
      }
    >
      {visibleActive.length > 0 && (
        <ul className="chat-side-list">
          {visibleActive.map((artifact) => (
            <SideArtifactRow key={artifact.id} artifact={artifact} onOpen={onOpenArtifact} />
          ))}
        </ul>
      )}
      <SidePanelShowAll
        total={active.length}
        expanded={showAll}
        onToggle={() => setShowAll((value) => !value)}
        testId="chat-side-artifacts-show-all"
      />
      <SidePanelSubfold
        title={t("Archived")}
        count={archived.length}
        open={archivedFold.open}
        onToggle={archivedFold.toggle}
        toggleTestId="chat-side-artifacts-archived-toggle"
      >
        <ul className="chat-side-list">
          {archived.map((artifact) => (
            <SideArtifactRow key={artifact.id} artifact={artifact} archived onOpen={onOpenArtifact} />
          ))}
        </ul>
      </SidePanelSubfold>
    </SidePanelSection>
  );
};
