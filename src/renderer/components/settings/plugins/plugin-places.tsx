import { CheckIcon, ClockIcon, MinusCircleIcon, WarningIcon } from "@phosphor-icons/react";

import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t, useLocale, tMessage, tOwn } from "@/renderer/lib/i18n";
import type { PluginPlace } from "../../../../shared/pluginMirror";

/** Where an installed plugin stands on each of the User's computers: this
 *  one and every cloud machine it set up (shared/pluginMirror.ts). */
export const PluginPlaces = ({ places }: { places: PluginPlace[] }): JSX.Element => {
  useLocale();
  return (
    <div className="plugins-card-places" data-testid="plugin-places">
      {places.map((place) => {
        const mark = (
          <span className={`plugins-card-place is-${place.state}`} data-state={place.state} key={place.machineId ?? "local"}>
            <PlaceMark state={place.state} />
            {tOwn(place.name, "This Mac", "This computer")}
          </span>
        );
        if (!place.message) return mark;
        return (
          <Tooltip key={place.machineId ?? "local"}>
            <TooltipTrigger asChild>{mark}</TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-80">{tMessage(place.message)}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
};

const PlaceMark = ({ state }: { state: PluginPlace["state"] }): JSX.Element => {
  useLocale();
  switch (state) {
    case "installed":
      return <CheckIcon size={12} aria-label={t("Installed")} />;
    case "installing":
      return <Spinner size={12} label={t("Installing")} />;
    case "waiting":
      return <ClockIcon size={12} aria-label={t("Waiting")} />;
    case "failed":
      return <WarningIcon size={12} aria-label={t("Not installed")} />;
    case "unavailable":
      return <MinusCircleIcon size={12} aria-label={t("Not available")} />;
  }
};
