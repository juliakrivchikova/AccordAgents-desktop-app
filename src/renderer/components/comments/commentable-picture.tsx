import { createContext, useLayoutEffect, useRef, type ReactNode } from "react";

import type { SelectedText } from "@/components/content/markdown-notes";
import { fitNames } from "../artifacts/text-selection-menu";

/** A picture of a paper, where it stands in the text: as if it alone was selected. */
export interface PlacedPicture extends SelectedText {
  picture: string;
  /** Of the earlier text that stands beside the paper's own. */
  isBefore?: boolean;
}

/** The buttons for a picture of the paper drawn here; absent, or none for this one, and the picture has no menu. */
export const PictureActionsContext = createContext<((picture: PlacedPicture) => ReactNode) | undefined>(undefined);

/** Of the menu from the picture's edge, on both sides (comments.css). */
const INSET = 8;

interface CommentablePictureProps {
  /** What can be done with the whole of it. */
  actions?: ReactNode;
  isCommented?: boolean;
  children: ReactNode;
}

/** A picture with the menu of selected text on it while it is under the
 *  pointer or has the focus: what it does is done with the whole picture. */
export const CommentablePicture = ({ actions, isCommented, children }: CommentablePictureProps): JSX.Element => {
  const picture = useRef<HTMLSpanElement>(null);
  const menu = useRef<HTMLSpanElement>(null);
  const fit = (): void => { if (picture.current && menu.current) fitNames(menu.current, picture.current.clientWidth - 2 * INSET); };
  // What can be done changes under the pointer too: once it is approved, the way back stands there.
  useLayoutEffect(() => { if (picture.current?.matches(":hover, :focus-within")) fit(); });
  return (
    <span ref={picture} className="commentable-picture" data-commented={isCommented || undefined} onPointerEnter={fit} onFocus={fit}>
      {children}
      {actions && <span ref={menu} className="text-selection-menu">{actions}</span>}
    </span>
  );
};
