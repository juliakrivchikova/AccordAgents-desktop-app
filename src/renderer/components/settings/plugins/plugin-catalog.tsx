import { type CSSProperties } from "react";
import { PlugIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import type { PluginCatalogItem } from "../../../../shared/types";
import { ProviderMark } from "./plugin-provider-mark";

export function PluginCatalog(props: {
  plugins: PluginCatalogItem[];
  loading: boolean;
  diagnostics: string[];
  onCopy: (label: string, text: string) => Promise<void>;
  onTryPluginInChat: (plugin: PluginCatalogItem) => void;
  showProviderChip: boolean;
}): JSX.Element {
  const installedPlugins = props.plugins.filter((plugin) => plugin.installedProviderKinds.length > 0);
  const availablePlugins = props.plugins.filter((plugin) => plugin.installedProviderKinds.length === 0);
  if (!props.loading && props.plugins.length === 0) {
    return (
      <div className="plugins-empty-state" data-testid="plugins-empty-state">
        No local plugins match this view.
      </div>
    );
  }
  return (
    <div className="plugins-catalog" data-testid="plugins-catalog">
      {installedPlugins.length > 0 && (
        <section className="plugins-catalog-section" data-testid="plugins-installed-section">
          <div className="plugins-catalog-heading">
            <h2>Installed</h2>
            <span>{installedPlugins.length}</span>
          </div>
          <div className="plugins-card-grid plugins-plugin-list">
            {installedPlugins.map((plugin) => (
              <PluginCard plugin={plugin} onCopy={props.onCopy} onTryInChat={props.onTryPluginInChat} showProviderChip={props.showProviderChip} key={plugin.id} />
            ))}
          </div>
        </section>
      )}
      {availablePlugins.length > 0 && (
        <section className="plugins-catalog-section" data-testid="plugins-available-section">
          <div className="plugins-catalog-heading">
            <h2>Available</h2>
            <span>{availablePlugins.length}</span>
          </div>
          <div className="plugins-card-grid plugins-plugin-list">
            {availablePlugins.map((plugin) => (
              <PluginCard plugin={plugin} onCopy={props.onCopy} onTryInChat={props.onTryPluginInChat} showProviderChip={props.showProviderChip} key={plugin.id} />
            ))}
          </div>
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

function PluginCard(props: {
  plugin: PluginCatalogItem;
  onCopy: (label: string, text: string) => Promise<void>;
  onTryInChat: (plugin: PluginCatalogItem) => void;
  showProviderChip: boolean;
}): JSX.Element {
  const action = pluginAction(props.plugin);
  const className = [
    "plugins-card",
    props.plugin.installedProviderKinds.length > 0 ? "is-installed" : ""
  ].filter(Boolean).join(" ");
  return (
    <article className={className} data-testid="plugin-card">
      <div className="plugins-card-main">
        <PluginIcon plugin={props.plugin} />
        <div className="plugins-card-copy">
          <div className="plugins-card-title-row">
            <h2>{props.plugin.displayName}</h2>
            {props.showProviderChip && <ProviderMark providerKind={props.plugin.providerKind} />}
          </div>
          <p>{props.plugin.description ?? props.plugin.statusMessage ?? "Local plugin manifest"}</p>
        </div>
      </div>
      <div className="plugins-row-actions">
        {action ? (
          <Button type="button" variant="outline" size="sm" onClick={() => props.onTryInChat(props.plugin)}>
            {action.button}
          </Button>
        ) : (
          <Button type="button" variant="outline" size="sm" disabled>
            Install
          </Button>
        )}
      </div>
    </article>
  );
}

function PluginIcon(props: { plugin: PluginCatalogItem }): JSX.Element {
  const style = props.plugin.brandColor
    ? ({ "--plugin-brand-color": props.plugin.brandColor } as CSSProperties)
    : undefined;
  if (props.plugin.iconUrl) {
    return (
      <span className="plugins-card-icon has-image" style={style}>
        <img src={props.plugin.iconUrl} alt="" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="plugins-card-icon" style={style}>
      <PlugIcon size={18} aria-hidden />
    </span>
  );
}

function pluginAction(plugin: PluginCatalogItem): { button: string; label: string; text: string } | undefined {
  if (plugin.invocation.kind === "skill-mention") {
    return {
      button: "Try in chat",
      label: plugin.displayName,
      text: `/${plugin.invocation.skill.frontmatterName}`
    };
  }
  if (plugin.invocation.kind === "prompt-insert") {
    return {
      button: "Try in chat",
      label: plugin.displayName,
      text: plugin.invocation.prompt
    };
  }
  if (plugin.invocation.kind === "mcp-passive" && plugin.installedProviderKinds.length > 0) {
    return {
      button: "Try in chat",
      label: plugin.displayName,
      text: `/${plugin.name}`
    };
  }
  return undefined;
}
