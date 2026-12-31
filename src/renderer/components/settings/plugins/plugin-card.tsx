import { type CSSProperties, useState } from "react";
import { PlugIcon, TrashIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Delayed } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { t, useLocale, tMessage, type AppText } from "@/renderer/lib/i18n";
import { IconButton } from "../../primitives";
import type { PluginCatalogItem, PluginChangeResult } from "../../../../shared/types";
import { ProviderMark } from "./plugin-provider-mark";
import { PluginPlaces } from "./plugin-places";

type Problem = Extract<PluginChangeResult, { ok: false }>;

export const PluginCard = (props: {
  plugin: PluginCatalogItem;
  onTryInChat: (plugin: PluginCatalogItem) => void;
  onChanged: () => void;
  showProviderChip: boolean;
}): JSX.Element => {
  useLocale();
  const { plugin } = props;
  const [busy, setBusy] = useState<"install" | "remove">();
  const [problem, setProblem] = useState<Problem>();
  const action = pluginAction(plugin);
  const installed = plugin.installedProviderKinds.length > 0;
  const target = plugin.installTarget;

  // Install and Remove run the CLI's own command here, then every cloud
  // machine follows (shared/pluginMirror.ts).
  const change = async (kind: "install" | "remove", acceptCommandSha256?: string): Promise<void> => {
    if (!target) return;
    setBusy(kind);
    setProblem(undefined);
    try {
      const result = kind === "install"
        ? await window.consensus.installPlugin({ ...target, ...(acceptCommandSha256 ? { acceptCommandSha256 } : {}) })
        : await window.consensus.removePlugin(target);
      if (result.ok) props.onChanged();
      else setProblem(result);
    } catch (error) {
      setProblem({ ok: false, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <article className={["plugins-card", installed ? "is-installed" : ""].filter(Boolean).join(" ")} data-testid="plugin-card">
      <div className="plugins-card-main">
        <PluginIcon plugin={plugin} />
        <div className="plugins-card-copy">
          <div className="plugins-card-title-row">
            <h2>{plugin.displayName}</h2>
            {props.showProviderChip && <ProviderMark providerKind={plugin.providerKind} />}
          </div>
          <p>{plugin.description ?? (plugin.statusMessage ? tMessage(plugin.statusMessage) : t("Local plugin manifest"))}</p>
        </div>
      </div>
      <div className="plugins-row-actions">
        {action && (installed || !target) && (
          <Button type="button" variant="outline" size="sm" onClick={() => props.onTryInChat(plugin)}>
            {t(action.button)}
          </Button>
        )}
        {installed && target && (busy === "remove"
          ? <span className="plugins-card-busy"><Delayed><Spinner size={14} label={t("Removing")} /></Delayed></span>
          : (
            <IconButton
              icon={TrashIcon}
              label={t("Remove {name}", { name: plugin.displayName })}
              tooltip={plugin.places ? t("Remove here and on cloud machines") : t("Remove")}
              tone="danger"
              disabled={Boolean(busy)}
              onClick={() => void change("remove")}
              data-testid="plugin-remove"
            />
          ))}
        {!installed && (target || !action) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!target || Boolean(busy)}
            onClick={() => void change("install", problem?.review?.sha256)}
            data-testid="plugin-install"
          >
            {busy === "install" && <Delayed><Spinner size={14} /></Delayed>}
            {t(problem?.review ? "Allow and install" : "Install")}
          </Button>
        )}
      </div>
      {(plugin.places || problem) && (
        <div className="plugins-card-extra">
          {plugin.places && <PluginPlaces places={plugin.places} />}
          {problem && (
            <div className="plugins-card-problem" data-testid="plugin-problem">
              {problem.review
                ? <>{t("Installs by running")} <code>{problem.review.command}</code> {t("on this computer.")}</>
                : problem.message}
            </div>
          )}
        </div>
      )}
    </article>
  );
};

const PluginIcon = ({ plugin }: { plugin: PluginCatalogItem }): JSX.Element => {
  const style = plugin.brandColor ? ({ "--plugin-brand-color": plugin.brandColor } as CSSProperties) : undefined;
  if (plugin.iconUrl) {
    return (
      <span className="plugins-card-icon has-image" style={style}>
        <img src={plugin.iconUrl} alt="" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="plugins-card-icon" style={style}>
      <PlugIcon size={18} aria-hidden />
    </span>
  );
};

function pluginAction(plugin: PluginCatalogItem): { button: AppText } | undefined {
  if (plugin.invocation.kind === "skill-mention" || plugin.invocation.kind === "prompt-insert") return { button: "Try in chat" };
  if (plugin.invocation.kind === "mcp-passive" && plugin.installedProviderKinds.length > 0) return { button: "Try in chat" };
  return undefined;
}
