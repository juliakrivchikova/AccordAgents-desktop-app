import { useContext, type ReactNode } from "react";
import { pictureNamed } from "../../shared/paperFiles";
import type { DecisionCard } from "../../shared/types";
import { OptionPicture, standInPairs, type PicturedOption } from "../chat/option-picture";
import { Option, Options } from "../kit/option";
import { DocumentFilesContext, MissingPicture } from "./document-files";

interface CardOptionsProps {
  card: DecisionCard;
  /** An option as it is shown, where its label is not. */
  nameOf?: (label: string) => string;
  chosen: readonly string[];
  /** Absent where they only show what there was to choose from. */
  onPick?: (label: string) => void;
  /** She cannot pick now. */
  disabled?: boolean;
  /** As OptionPicture's. */
  place?: string;
  /** What stands under them. */
  children?: ReactNode;
}

/** The options of a paper's question, with their pictures among its files. */
export const CardOptions = ({ card, nameOf = (label) => label, chosen, onPick, disabled, place, children }: CardOptionsProps): JSX.Element => {
  const { chatId, files } = useContext(DocumentFilesContext);
  const pictured = card.options.flatMap(({ label, description, picture }, index): PicturedOption[] => {
    const file = picture && pictureNamed(files, picture);
    return file ? [{ id: label, file, label, description, isRecommended: index === card.recommended, isChosen: chosen.includes(label) }] : [];
  });
  return (
    <Options label={card.question} pairs={standInPairs(pictured)}>
      {card.options.map(({ label, description, picture }, index) => {
        const shown = pictured.find(({ id }) => id === label);
        return (
          <Option key={label} title={nameOf(label)} note={description} badge={index === card.recommended ? "Recommended" : undefined} checked={chosen.includes(label)}
            picture={shown ? <OptionPicture chatId={chatId} place={place} question={card.question} options={pictured} option={shown} onPick={disabled ? undefined : onPick} /> : picture && <MissingPicture name={picture} />}
            disabled={disabled} onSelect={onPick && (() => onPick(label))} />
        );
      })}
      {children}
    </Options>
  );
};
