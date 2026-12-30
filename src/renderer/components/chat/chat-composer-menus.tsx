import type { ReactNode } from "react";
import { FilesIcon, FileTextIcon } from "@phosphor-icons/react";

import { t, useLocale } from "@/renderer/lib/i18n";
import type {
  ArtifactSummary,
  ChatParticipant,
  RepoFileSearchResult
} from "../../../shared/types";
import { artifactSummaryStatusLabel } from "../../../shared/artifacts";
import { chatParticipantDisplayName } from "../conversation/conversation-display";
import { repoFileBasename } from "./chat-composer-draft-utils";
import { ChatSlashMenu, type ChatSlashMenuProps } from "./chat-slash-menu";
import { ComposerPopup, ComposerPopupFooter, ComposerPopupGroup, ComposerPopupItem, ComposerPopupList } from "./composer-popup";

interface ChatComposerMenusProps {
  artifactOptions?: ArtifactSummary[];
  fileIndex: number;
  insertArtifactMention?: (artifact: ArtifactSummary) => void;
  insertFileMention: (file: RepoFileSearchResult) => void;
  insertMention: (participant: ChatParticipant) => void;
  mentionIndex: number;
  mentionOptions: ChatParticipant[];
  onFileIndexChange: (index: number) => void;
  onMentionIndexChange: (index: number) => void;
  participantRoleLabel: (participant: ChatParticipant) => string;
  renderParticipantAvatar: (participant: ChatParticipant) => ReactNode;
  slashMenu?: ChatSlashMenuProps;
  visibleFileOptions: RepoFileSearchResult[];
}

const NO_ARTIFACTS: ArtifactSummary[] = [];

/** What the composer offers while a "@", "#" or "/" is being typed. */
export const ChatComposerMenus = (props: ChatComposerMenusProps) => {
  const artifacts = props.artifactOptions ?? NO_ARTIFACTS;
  return (
    <>
      {props.mentionOptions.length > 0 && <MembersMenu {...props} />}
      {artifacts.length + props.visibleFileOptions.length > 0 && <HashMenu {...props} artifacts={artifacts} />}
      {props.slashMenu && <ChatSlashMenu {...props.slashMenu} />}
    </>
  );
};

const MembersMenu = (props: ChatComposerMenusProps) => {
  useLocale();
  return (
    <ComposerPopup>
      <ComposerPopupList
        label={t("Members")}
        activeIndex={props.mentionIndex}
        count={props.mentionOptions.length}
        onHover={props.onMentionIndexChange}
      >
        {(onHover) => (
          <>
            <ComposerPopupGroup title={t("Members")} count={props.mentionOptions.length} />
            {props.mentionOptions.map((participant, index) => (
              <ComposerPopupItem
                key={participant.id}
                index={index}
                active={index === props.mentionIndex}
                onHover={onHover}
                onActivate={() => props.insertMention(participant)}
                icon={props.renderParticipantAvatar(participant)}
                name={chatParticipantDisplayName(participant)}
                nameText={chatParticipantDisplayName(participant)}
                description={props.participantRoleLabel(participant)}
                descriptionText={props.participantRoleLabel(participant)}
              />
            ))}
          </>
        )}
      </ComposerPopupList>
      <ComposerPopupFooter canInsert />
    </ComposerPopup>
  );
};

/** Artifacts and project files share the "#" popup and one index space. */
const HashMenu = (props: ChatComposerMenusProps & { artifacts: ArtifactSummary[] }) => {
  useLocale();
  const { artifacts, visibleFileOptions: files } = props;
  const label = artifacts.length === 0 ? t("Project files") : files.length === 0 ? t("Artifacts") : t("Artifacts and project files");
  return (
    <ComposerPopup>
      <ComposerPopupList
        label={label}
        activeIndex={props.fileIndex}
        count={artifacts.length + files.length}
        onHover={props.onFileIndexChange}
      >
        {(onHover) => (
          <>
            {/* No counts: both lists hold only the best matches, not all of them. */}
            {artifacts.length > 0 && <ComposerPopupGroup title={t("Artifacts")} />}
            {artifacts.map((artifact, index) => {
              const statusLabel = t(artifactSummaryStatusLabel(artifact));
              return (
                <ComposerPopupItem
                  key={artifact.id}
                  index={index}
                  active={index === props.fileIndex}
                  onHover={onHover}
                  onActivate={() => props.insertArtifactMention?.(artifact)}
                  icon={<FilesIcon size={14} />}
                  name={artifact.name}
                  nameText={artifact.name}
                  description={statusLabel}
                  descriptionText={statusLabel}
                />
              );
            })}
            {files.length > 0 && <ComposerPopupGroup title={t("Project files")} />}
            {files.map((file, fileIndex) => {
              const index = artifacts.length + fileIndex;
              return (
                <ComposerPopupItem
                  key={file.path}
                  index={index}
                  active={index === props.fileIndex}
                  onHover={onHover}
                  onActivate={() => props.insertFileMention(file)}
                  icon={<FileTextIcon size={14} />}
                  name={repoFileBasename(file.path)}
                  nameText={repoFileBasename(file.path)}
                  description={file.path}
                  descriptionText={file.path}
                />
              );
            })}
          </>
        )}
      </ComposerPopupList>
      <ComposerPopupFooter canInsert />
    </ComposerPopup>
  );
};
