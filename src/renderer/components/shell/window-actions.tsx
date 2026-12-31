import { useLocale } from "../../lib/i18n";
import { ModeToggle } from "../mode-toggle";
import { UpdateButton } from "./update-button";

/** The small window-level controls next to Settings: the update waiting to
 *  install, then the theme. Its element is kept by the app (App.tsx), so it
 *  follows a change of language itself. */
export const WindowActions = () => {
  useLocale();
  return (
    <>
      <UpdateButton />
      <ModeToggle />
    </>
  );
};
