import { ModeToggle } from "../mode-toggle";
import { UpdateButton } from "./update-button";

/** The small window-level controls next to Settings: the update waiting to
 *  install, then the theme. */
export const WindowActions = () => (
  <>
    <UpdateButton />
    <ModeToggle />
  </>
);
