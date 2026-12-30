import { useState } from "react";
import { DownloadSimpleIcon } from "@phosphor-icons/react";

import { useDelayedFlag } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { IconButton } from "../primitives";
import { useAppUpdateState } from "../../app/use-app-update-state";
import { t } from "../../lib/i18n";

const SpinnerIcon = ({ className }: { className?: string }) => <Spinner size={14} className={className} />;

/**
 * The sidebar's Update button, as in Claude's desktop app (the User,
 * 2026-11-30): shown only while an update is downloaded and ready. A click
 * restarts into the newest release; the main process downloads a newer one
 * first (the spinner) and asks on the window when members are working.
 */
export const UpdateButton = () => {
  const { version, preparing } = useAppUpdateState();
  const [requesting, setRequesting] = useState(false);
  const spinning = useDelayedFlag(preparing);
  if (!version) return null;
  const label = t("Update to {version} (restarts AccordAgents)", { version });
  return (
    <IconButton
      data-testid="sidebar-update"
      size="xs"
      tone="primary"
      label={label}
      tooltip={label}
      icon={spinning ? SpinnerIcon : DownloadSimpleIcon}
      aria-busy={preparing || undefined}
      disabled={requesting || preparing}
      onClick={() => {
        setRequesting(true);
        void window.consensus?.restartToUpdate?.()
          .catch(() => undefined)
          .finally(() => setRequesting(false));
      }}
    />
  );
};
