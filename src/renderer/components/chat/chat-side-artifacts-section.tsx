import { CaretRightIcon, FileTextIcon, PlusIcon } from "@phosphor-icons/react";

import type { ArtifactSummary } from "../../../shared/types";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { IconButton } from "../primitives";
import { ArtifactApprovedMark } from "../artifacts/artifact-approval-badge";
import { formatArtifactRelativeTimestamp } from "../artifacts/artifact-detail";

export interface ChatSideArtifactsSectionProps {
  artifacts: readonly ArtifactSummary[];
  loading?: boolean;
  fold: { open: boolean; toggle: () => void };
  archivedFold: { open: boolean; toggle: () => void };
  onOpenArtifact: (artifactId: string) => void;
  onCreateArtifact: () => void;
}

const artifactMetaLabel = (artifact: ArtifactSummary): string => {
  if (artifact.lifecycle === "collecting_drafts") {
    return `Drafts ${artifact.submittedDraftCount}/${artifact.requiredDraftCount}`;
  }
  return `v${artifact.headVersion}, ${formatArtifactRelativeTimestamp(artifact.updatedAt)}`;
};

interface SideArtifactRowProps {
  artifact: ArtifactSummary;
  archived?: boolean;
  onOpen: (artifactId: string) => void;
}

const SideArtifactRow = ({ artifact, archived, onOpen }: SideArtifactRowProps): JSX.Element => (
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
            <FileTextIcon size={15} />
          </span>
          <span className="chat-side-row-body">
            <span className="chat-side-row-line">
              <span className="chat-side-row-title">{artifact.name}</span>
              {artifact.approval.state === "approved" && <ArtifactApprovedMark />}
            </span>
            <span className="chat-side-row-meta">{artifactMetaLabel(artifact)}</span>
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="left">{artifact.name}</TooltipContent>
    </Tooltip>
  </li>
);

export const ChatSideArtifactsSection = ({
  artifacts,
  loading,
  fold,
  archivedFold,
  onOpenArtifact,
  onCreateArtifact
}: ChatSideArtifactsSectionProps): JSX.Element => {
  const active = artifacts.filter((artifact) => !artifact.archivedAt);
  const archived = artifacts.filter((artifact) => Boolean(artifact.archivedAt));

  return (
    <div className="chat-side-section" data-testid="chat-side-artifacts">
      <div className="chat-tasks-head">
        <button
          type="button"
          className="chat-tasks-fold"
          aria-expanded={fold.open}
          onClick={fold.toggle}
          data-testid="chat-artifacts-fold"
        >
          <CaretRightIcon className="chat-tasks-fold-caret" size={12} aria-hidden />
          <span>Artifacts</span>
          {active.length > 0 && <span className="chat-side-fold-count">{active.length}</span>}
        </button>
        <span className="grow" />
        <IconButton
          size="xs"
          icon={PlusIcon}
          label="New artifact"
          tooltip="New artifact"
          data-testid="chat-side-artifacts-new"
          onClick={onCreateArtifact}
        />
      </div>
      {fold.open && (
        active.length === 0 && archived.length === 0 ? (
          loading ? null : <p className="chat-side-empty" data-testid="chat-side-artifacts-empty">No artifacts yet</p>
        ) : (
          <>
            {active.length > 0 && (
              <ul className="chat-side-list">
                {active.map((artifact) => (
                  <SideArtifactRow key={artifact.id} artifact={artifact} onOpen={onOpenArtifact} />
                ))}
              </ul>
            )}
            {archived.length > 0 && (
              <div className="chat-side-subfold">
                <button
                  type="button"
                  className="chat-tasks-fold chat-side-subfold-toggle"
                  aria-expanded={archivedFold.open}
                  onClick={archivedFold.toggle}
                  data-testid="chat-side-artifacts-archived-toggle"
                >
                  <CaretRightIcon className="chat-tasks-fold-caret" size={12} aria-hidden />
                  <span>Archived</span>
                  <span className="chat-side-fold-count">{archived.length}</span>
                </button>
                {archivedFold.open && (
                  <ul className="chat-side-list">
                    {archived.map((artifact) => (
                      <SideArtifactRow key={artifact.id} artifact={artifact} archived onOpen={onOpenArtifact} />
                    ))}
                  </ul>
                )}
              </div>
            )}
          </>
        )
      )}
    </div>
  );
};
