import { useState } from "react";
import { CheckIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { t, useLocale } from "../../lib/i18n";
import type { PictureChoice } from "./file-panel-context";

interface PictureChoiceBarProps {
  choice: PictureChoice;
  pictureId: string;
  /** "1 of 3"; none for the only one. */
  count?: string;
  onClose: () => void;
}

/** Under an option opened large: what it is, and the press that picks it, at one
 *  place for every option. Picking sends nothing. */
export const PictureChoiceBar = ({ choice: { options, chosen: chosenAtFirst, pick, several }, pictureId, count, onClose }: PictureChoiceBarProps): JSX.Element | null => {
  useLocale();
  const [chosen, setChosen] = useState(chosenAtFirst);
  const option = options.find(({ id }) => id === pictureId);
  if (!option) return null;
  const isChosen = chosen.includes(pictureId);
  const press = (): void => {
    if (several || !isChosen) pick?.(pictureId);
    if (several) setChosen(isChosen ? chosen.filter((id) => id !== pictureId) : [...chosen, pictureId]);
    else onClose();
  };
  return (
    <div className="picture-choice-bar" data-testid="picture-choice">
      <span className="chat-choice-num" aria-hidden="true">{option.number}.</span>
      <span className="picture-choice-words">
        <span><strong>{option.label}</strong>{option.isRecommended && <small>{t("Recommended")}</small>}</span>
        {option.description && <span>{option.description}</span>}
      </span>
      {count && <span className="picture-choice-count" role="status">{count}</span>}
      {pick ? (
        <Button type="button" variant={isChosen ? "outline" : "default"} aria-pressed={isChosen} onClick={press}>
          {isChosen && <CheckIcon size={14} aria-hidden />}{isChosen ? t("Chosen") : t("Choose")}
        </Button>
      ) : isChosen && <span className="picture-choice-count"><CheckIcon size={14} aria-hidden /> {t("Chosen")}</span>}
    </div>
  );
};
