import { later } from "../app/later";
import { FilePicture } from "./message-files";

const Viewer = later(<div className="phone-picture" />, async () => (await import("./option-viewer")).OptionViewer);

interface KeptPicture {
  id: string;
  filename: string;
  width?: number;
  height?: number;
}

/** An option of a question that is a picture. */
export interface PicturedOption {
  id: string;
  file: KeptPicture;
  label: string;
  description?: string;
  isRecommended?: boolean;
  isChosen: boolean;
}

interface OptionPictureProps {
  chatId: string;
  /** Where the question stands, for the same one may stand in two places at once: its card, or what it was and what it is. */
  place?: string;
  question: string;
  /** Those of the question that are pictures: opened large, she flips through them. */
  options: readonly PicturedOption[];
  /** Which of them this is. */
  option: PicturedOption;
  many?: boolean;
  /** Picks an option, or takes back one of several. Absent where the question is only read. */
  onPick?: (id: string) => void;
}

/** An option's picture over its words: a tap opens it large, with the others of the question beside it. */
export const OptionPicture = ({ option, place = "", many = false, ...viewed }: OptionPictureProps): JSX.Element => (
  <FilePicture place="option" file={{ ...option.file, filename: option.label }} chatId={viewed.chatId} large={{ of: `${place} ${viewed.question} ${option.id}`, view: <Viewer.Screen {...viewed} many={many} startId={option.id} /> }} />
);

/** Two stand in a row when all of them are narrow. */
export const standInPairs = (options: readonly PicturedOption[]): boolean => options.length > 1 && options.every(({ file: { width = 0, height = 0 } }) => height > width);
