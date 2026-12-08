import type { PluginCatalogItem, PluginListResult } from "../../../shared/types";
import { PLUGIN_MIRROR_PROVIDERS, isPluginId, isPluginMirrorProviderKind } from "../../../shared/pluginMirror";
import type { DesktopPluginMirror } from "./desktopPluginMirror";

/**
 * Settings → Plugins as the CLIs see it: each plugin a CLI has in its user
 * scope gets its id for Remove and where it stands on the User's computers;
 * each one a CLI offers from its marketplaces is listed with its id for
 * Install (the CLI's own catalog, as `/plugin` shows it).
 */
export function withPluginInstalls(result: PluginListResult, mirror: Pick<DesktopPluginMirror, "installedOn" | "availableOn" | "places">): PluginListResult {
  const targeted = new Set<string>();
  const plugins = result.plugins.map((item) => {
    const provider = item.providerKind;
    if (!isPluginMirrorProviderKind(provider)) return item;
    const installed = mirror.installedOn(provider) ?? [];
    const record = item.installRecords.find((entry) => entry.providerKind === provider && isPluginId(entry.key) &&
      installed.some((plugin) => plugin.pluginId === entry.key));
    if (record) {
      targeted.add(`${provider}\0${record.key}`);
      const places = mirror.places(provider, record.key);
      return { ...item, installTarget: { providerKind: provider, pluginId: record.key }, ...(places ? { places } : {}) };
    }
    if (item.installedProviderKinds.length > 0) return item;
    const offered = mirror.availableOn(provider).filter((plugin) => plugin.name === item.name);
    if (offered.length !== 1) return item;
    targeted.add(`${provider}\0${offered[0].pluginId}`);
    return { ...item, installTarget: { providerKind: provider, pluginId: offered[0].pluginId } };
  });
  for (const provider of PLUGIN_MIRROR_PROVIDERS) {
    const installed = new Set((mirror.installedOn(provider) ?? []).map((plugin) => plugin.pluginId));
    for (const plugin of mirror.availableOn(provider)) {
      const key = `${provider}\0${plugin.pluginId}`;
      if (targeted.has(key) || installed.has(plugin.pluginId)) continue;
      targeted.add(key);
      plugins.push(offeredItem(provider, plugin));
    }
  }
  return { ...result, plugins };
}

function offeredItem(provider: PluginCatalogItem["providerKind"], plugin: { pluginId: string; name: string; description?: string; marketplaceName: string }): PluginCatalogItem {
  return {
    id: `cli-plugin:${provider}:${plugin.pluginId}`,
    name: plugin.name,
    displayName: plugin.name.split(/[-_]+/).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(" ") || plugin.name,
    ...(plugin.description ? { description: plugin.description } : {}),
    providerKind: provider,
    sourceScope: "marketplace",
    sourceLabel: plugin.marketplaceName,
    installRecords: [],
    installedProviderKinds: [],
    invocation: { kind: "mcp-passive" },
    providerAvailability: [],
    installTarget: { providerKind: provider, pluginId: plugin.pluginId }
  };
}
