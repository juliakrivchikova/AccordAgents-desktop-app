import { useEffect, useState } from "react";

import type { AppSettings } from "../../shared/types";

/** What she picked in Settings, as it was when the window opened (the board's, the papers'). */
export function useWindowSettings(): AppSettings | undefined {
  const [settings, setSettings] = useState<AppSettings>();
  useEffect(() => { void window.consensus.getSettings().then(setSettings, () => undefined); }, []);
  return settings;
}
