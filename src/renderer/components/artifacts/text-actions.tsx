import { useEffect } from "react";
import { ChatTextIcon, LockIcon, LockOpenIcon, PencilSimpleIcon, type Icon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, useLocale, type AppText } from "../../lib/i18n";
import { storedValue } from "../../lib/stored-value";

interface TextAction {
  icon: Icon;
  name: AppText;
  about: AppText;
}

/** What can be done with selected text of an artifact, in the words the User approved (2026-12-30). */
export const TEXT_ACTIONS = {
  comment: { icon: ChatTextIcon, name: "Comment", about: "Ask the agent about this text or say what to change" },
  lock: { icon: LockIcon, name: "Approve & lock", about: "Agents can't change this text without your permission" }
} satisfies Record<string, TextAction>;

/** She changes the words herself, where they stand (the User, 2027-01-01). */
export const EDIT_ACTION: TextAction = { icon: PencilSimpleIcon, name: "Edit", about: "Change these words yourself" };

/** A picture takes the comment whole. */
export const COMMENT_ON_PICTURE: TextAction = { ...TEXT_ACTIONS.comment, about: "Ask the agent about this picture or say what to change" };

/** So is it approved. */
export const LOCK_PICTURE: TextAction = { ...TEXT_ACTIONS.lock, about: "Agents can't change this picture without your permission" };

/** With selected text that is locked, or has locked text in it. */
export const UNLOCK_ACTION: TextAction = { icon: LockOpenIcon, name: "Unlock", about: "Agents will be able to change it without your permission." };

export const TextActionButton = ({ action: { icon: Mark, name, about }, disabled, onPress }: { action: TextAction; disabled?: boolean; onPress: () => void }): JSX.Element => {
  useLocale();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A double click is one press: another button may stand in the place of the one it pressed. */}
        <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={({ detail }) => { if (detail < 2) onPress(); }}><Mark size={14} aria-hidden /> <span className="text-action-name">{t(name)}</span></Button>
      </TooltipTrigger>
      <TooltipContent className="max-w-none">{t(about)}</TooltipContent>
    </Tooltip>
  );
};

const hintSeen = storedValue("accordagents.artifacts.textHintSeen.v1", (kept) => kept === true);

/** The User selected text: she knows now what the hint says. */
export const useTextSelectedOnce = (selected: boolean): void => {
  useEffect(() => { if (selected && !hintSeen.read()) hintSeen.write(true); }, [selected]);
};

/** Once per installation, over the bottom of the first artifact's text, so
 *  that it does not move (the User, 2026-12-30). What stands under the text is not covered. */
export const TextHint = (): JSX.Element | null => {
  useLocale();
  if (hintSeen.use()) return null;
  return (
    <div className="artifact-text-end">
      <section className="artifact-text-hint" aria-label={t("Working with the text")}>
        <strong>{t("Select any text to comment on it or lock it")}</strong>
        {Object.values(TEXT_ACTIONS).map(({ icon: Mark, name, about }) => (
          <div key={name}><Mark size={16} aria-hidden /><p><b>{t(name)}</b>{t(about)}</p></div>
        ))}
        <Button type="button" variant="outline" size="sm" onClick={() => hintSeen.write(true)}>{t("Got it")}</Button>
      </section>
    </div>
  );
};
