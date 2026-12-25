import type { MouseEvent } from "react";

const HAS_ITS_OWN_TAP = "a, button, summary, input, textarea, select, img, [role='button'], [data-own-tap]";

/** A tap on the row's own ground: not on something in it that answers itself, nor on a picture or a sheet it opened, nor the end of selecting its text. */
export const isOnRow = ({ target, currentTarget }: MouseEvent): boolean =>
  target instanceof Element && currentTarget.contains(target) && !target.closest(HAS_ITS_OWN_TAP) && getSelection()?.isCollapsed !== false;
