import type { ChatSkillMention, RepoFileMention } from "../../../shared/types";
import type { DraftPluginMention } from "./chat-composer-draft-utils";
import type { ChatComposerPicks } from "./chat-composer-types";
import { draftKey, isEmptyDraftList, useStoredDraft } from "../../app/composer-draft-store";

const NO_SKILLS: ChatSkillMention[] = [];
const NO_PLUGINS: DraftPluginMention[] = [];
const NO_FILES: RepoFileMention[] = [];

/** The picks a composer keeps with its draft when its owner does not. */
export function useStoredPicks(composerKey: string | undefined): ChatComposerPicks {
  const key = (part: "skills" | "plugins" | "files"): string | undefined => composerKey === undefined ? undefined : draftKey(part, composerKey);
  const [skillMentions, onSkillMentionsChange] = useStoredDraft(key("skills"), NO_SKILLS, isEmptyDraftList);
  const [pluginMentions, onPluginMentionsChange] = useStoredDraft(key("plugins"), NO_PLUGINS, isEmptyDraftList);
  const [fileMentions, onFileMentionsChange] = useStoredDraft(key("files"), NO_FILES, isEmptyDraftList);
  return { skillMentions, onSkillMentionsChange, pluginMentions, onPluginMentionsChange, fileMentions, onFileMentionsChange };
}
