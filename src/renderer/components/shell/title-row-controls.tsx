import { createContext, useContext } from "react";
import { ArrowLeftIcon, ArrowRightIcon } from "@phosphor-icons/react";

import { isMacPlatform } from "../../lib/platform";
import { IconButton } from "../primitives";
import { SidebarToggleButton } from "./sidebar-toggle-button";

/** Back and Forward through the window's screens; one that has nowhere to go is absent. */
export interface ScreenNavigation {
  back?: () => void;
  forward?: () => void;
}

export const ScreenNavigationContext = createContext<ScreenNavigation>({});

/** What stands by the traffic lights in every view: the sidebar's toggle, Back and Forward. */
export const TitleRowControls = ({ sidebarExpanded, onToggleSidebar }: { sidebarExpanded: boolean; onToggleSidebar: () => void }): JSX.Element => {
  const { back, forward } = useContext(ScreenNavigationContext);
  const mac = isMacPlatform();
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <SidebarToggleButton expanded={sidebarExpanded} onToggle={onToggleSidebar} />
      <IconButton label="Back" tooltip={mac ? "Back (⌘[)" : "Back (Alt+Left)"} icon={ArrowLeftIcon}
        aria-keyshortcuts={mac ? "Meta+[" : "Alt+ArrowLeft"} disabled={!back} data-testid="screen-back" onClick={back} />
      <IconButton label="Forward" tooltip={mac ? "Forward (⌘])" : "Forward (Alt+Right)"} icon={ArrowRightIcon}
        aria-keyshortcuts={mac ? "Meta+]" : "Alt+ArrowRight"} disabled={!forward} data-testid="screen-forward" onClick={forward} />
    </div>
  );
};
