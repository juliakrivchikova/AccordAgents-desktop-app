import type { ArtifactSummary, ChatParticipant } from "../../../shared/types";
import type { SharedSidePanelResize } from "../primitives";
import type { ArtifactFocusRequest } from "./use-artifacts";

export interface ArtifactsPanelProps {
  conversationId: string;
  members: string[];
  /** The chat's members, for their marks and names beside a document's signers. */
  participants?: ChatParticipant[];
  artifacts: ArtifactSummary[];
  loading?: boolean;
  selectedId?: string;
  /** The last open of the selected document, and taking it once. */
  focus?: ArtifactFocusRequest;
  /** Nonce incremented when opened from the side panel's + New artifact button. */
  createRequest?: number;
  takeFocus?: (seq: number) => boolean;
  onSelect: (artifactId: string | undefined) => void;
  /** To what the side panel showed before; none where there is nowhere to go. */
  onBack?: () => void;
  /** Shared side panel width controller in sessions view so drill-down never jumps width. */
  sharedResize?: SharedSidePanelResize;
  onClose: () => void;
}
