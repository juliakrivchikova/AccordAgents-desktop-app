import { useEffect, useState } from "react";
import { WarningIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { t, useLocale } from "../../lib/i18n";
import { requestServerSetup } from "../../app/server-setup-request";

/** The address of this network while the server does not let it in. */
const useRefusedAddress = (): string | undefined => {
  const [address, setAddress] = useState<string>();
  useEffect(() => {
    let told = false;
    const stop = window.consensus.onHubSetupProgress((state) => { told = true; setAddress(state.refusedAddress); });
    // What was said meanwhile is newer than this read.
    void window.consensus.getHubSetupState().then((state) => { if (!told) setAddress(state.refusedAddress); }).catch(() => undefined);
    return () => { told = true; stop(); };
  }, []);
  return address;
};

interface ServerRefusalProps {
  /** Opens Settings → General, where the server is set up. */
  onOpen: () => void;
}

/**
 * Above Settings while the server does not let this computer in because its
 * network's address is not among the allowed ones (the User, 2026-12-28,
 * mockup B): otherwise it looks like the app hangs. Goes by itself once the
 * server answers.
 */
export const ServerRefusal = ({ onOpen }: ServerRefusalProps): JSX.Element | null => {
  useLocale();
  const address = useRefusedAddress();
  if (!address) return null;
  return (
    <div className="shrink-0 px-2 pb-2">
      <div role="status" data-testid="sidebar-server-refusal" className="grid justify-items-start gap-2 rounded-ui-8 border border-ui-warning/30 bg-[var(--app-warning-soft)] p-2.5 text-ui-13">
        <div className="flex items-start gap-2">
          <WarningIcon className="mt-0.5 size-4 shrink-0 text-ui-warning" aria-hidden />
          <div className="min-w-0">
            <div className="font-medium text-ui-text">{t("Server does not let you in")}</div>
            <div className="text-ui-12 text-ui-text-2">{t("{address} is not an allowed address", { address })}</div>
          </div>
        </div>
        <Button variant="outline" size="sm" data-testid="sidebar-allow-address" onClick={() => { requestServerSetup(); onOpen(); }}>
          {t("Allow this address…")}
        </Button>
      </div>
    </div>
  );
};
