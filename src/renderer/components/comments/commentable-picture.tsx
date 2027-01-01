import { createContext, useRef, type ReactNode } from "react";

import type { CommentedPicture } from "../../../shared/types";
import { COMMENT_ON_PICTURE, TextActionButton } from "../artifacts/text-actions";

/** Writes a comment on a picture of the paper drawn here, by where it is `drawn`; absent, its pictures take none. */
export const PictureCommentsContext = createContext<((picture: CommentedPicture, drawn: Element) => void) | undefined>(undefined);

interface CommentablePictureProps {
  /** None, the picture takes no comment. */
  onComment?: (drawn: Element) => void;
  isCommented?: boolean;
  children: ReactNode;
}

/** A picture with the Comment button on it while it is under the pointer:
 *  the comment is on the whole of it. */
export const CommentablePicture = ({ onComment, isCommented, children }: CommentablePictureProps): JSX.Element => {
  const frame = useRef<HTMLSpanElement>(null);
  return (
    <span ref={frame} className="commentable-picture" data-commented={isCommented || undefined}>
      {children}
      {onComment && (
        <span className="text-selection-menu">
          <TextActionButton action={COMMENT_ON_PICTURE} onPress={() => { if (frame.current) onComment(frame.current); }} />
        </span>
      )}
    </span>
  );
};
