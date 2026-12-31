import { MoonIcon, SunIcon } from "@phosphor-icons/react";

import { IconButton } from "./primitives";
import { useTheme } from "./theme-provider";
import { t } from "../lib/i18n";

export function ModeToggle(): JSX.Element {
  const { theme, toggleTheme } = useTheme();
  return (
    <IconButton
      data-testid="theme-toggle"
      label={theme === "dark" ? t("Switch to light theme") : t("Switch to dark theme")}
      icon={theme === "dark" ? SunIcon : MoonIcon}
      tooltip={theme === "dark" ? t("Light theme") : t("Dark theme")}
      onClick={toggleTheme}
    />
  );
}
