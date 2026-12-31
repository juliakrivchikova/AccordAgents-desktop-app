import { t, useLocale } from "@/renderer/lib/i18n";
import type { PluginCatalogItem } from "../../../../shared/types";
import { PluginCard } from "./plugin-card";

/** The CLIs offer thousands of plugins: the first ones that match are
 *  shown, and search finds the rest. */
const AVAILABLE_SHOWN = 60;

export function PluginCatalog(props: {
  plugins: PluginCatalogItem[];
  loading: boolean;
  diagnostics: string[];
  onTryPluginInChat: (plugin: PluginCatalogItem) => void;
  onChanged: () => void;
  showProviderChip: boolean;
}): JSX.Element {
  useLocale();
  const installedPlugins = props.plugins.filter((plugin) => plugin.installedProviderKinds.length > 0);
  const availablePlugins = props.plugins.filter((plugin) => plugin.installedProviderKinds.length === 0);
  if (!props.loading && props.plugins.length === 0) {
    return (
      <div className="plugins-empty-state" data-testid="plugins-empty-state">
        {t("No plugins match this view.")}
      </div>
    );
  }
  const card = (plugin: PluginCatalogItem): JSX.Element => (
    <PluginCard plugin={plugin} onTryInChat={props.onTryPluginInChat} onChanged={props.onChanged} showProviderChip={props.showProviderChip} key={plugin.id} />
  );
  return (
    <div className="plugins-catalog" data-testid="plugins-catalog">
      {installedPlugins.length > 0 && (
        <section className="plugins-catalog-section" data-testid="plugins-installed-section">
          <div className="plugins-catalog-heading">
            <h2>{t("Installed")}</h2>
            <span>{installedPlugins.length}</span>
          </div>
          <div className="plugins-card-grid plugins-plugin-list">{installedPlugins.map(card)}</div>
        </section>
      )}
      {availablePlugins.length > 0 && (
        <section className="plugins-catalog-section" data-testid="plugins-available-section">
          <div className="plugins-catalog-heading">
            <h2>{t("Available")}</h2>
            <span>{availablePlugins.length}</span>
          </div>
          <div className="plugins-card-grid plugins-plugin-list">{availablePlugins.slice(0, AVAILABLE_SHOWN).map(card)}</div>
          {availablePlugins.length > AVAILABLE_SHOWN && (
            <div className="plugins-more-note" data-testid="plugins-more-note">
              {t("Showing {shown} of {total}. Search to find the others.", { shown: AVAILABLE_SHOWN, total: availablePlugins.length })}
            </div>
          )}
        </section>
      )}
      {props.diagnostics.length > 0 && (
        <div className="plugins-diagnostics">
          {props.diagnostics.slice(0, 4).map((message) => <span key={message}>{message}</span>)}
        </div>
      )}
    </div>
  );
}
