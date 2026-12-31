import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ListChecksIcon, PlugIcon, ArrowsClockwiseIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";

import { IconButton } from "../../primitives";
import type {
  PluginCatalogItem,
  PluginListResult,
  UserSkillListResult
} from "../../../../shared/types";
import { Delayed } from "@/components/ui/delayed";
import { useTabSlide } from "@/components/ui/use-tab-slide";
import { t, useLocale } from "@/renderer/lib/i18n";
import { matchesPlugin, matchesSkill, type ProviderFilter } from "./plugin-catalog-filters";
import { PluginCatalog } from "./plugin-catalog";
import { SkillCatalog } from "./skill-catalog";

type CatalogTab = "plugins" | "skills";

interface CatalogState {
  skills?: UserSkillListResult;
  plugins?: PluginListResult;
  loading: boolean;
  error?: string;
}

export function PluginsSettingsSection(props: {
  repoPath?: string;
  onTryPluginInChat: (plugin: PluginCatalogItem) => void;
  onHeaderActionChange?: (action: ReactNode | undefined) => void;
}): JSX.Element {
  useLocale();
  const [activeTab, setActiveTab] = useState<CatalogTab>("plugins");
  const catalogTabs = useTabSlide<HTMLDivElement>(activeTab);
  const [search, setSearch] = useState("");
  const [providerFilter, setProviderFilter] = useState<ProviderFilter>("all");
  const [state, setState] = useState<CatalogState>({ loading: true });
  const [copyStatus, setCopyStatus] = useState<string | undefined>();
  // Only the newest answer is shown: a reload started after it wins.
  const pluginsRequest = useRef(0);

  const load = useCallback(async (refreshPlugins: boolean): Promise<void> => {
    setState((current) => ({ ...current, loading: true, error: undefined }));
    const request = ++pluginsRequest.current;
    try {
      const repoPath = props.repoPath?.trim() || undefined;
      const [skills, plugins] = await Promise.all([
        window.consensus.listUserSkills({ repoPath, limit: 100 }),
        refreshPlugins
          ? window.consensus.refreshPlugins({ repoPath, limit: 100, includeAvailable: true })
          : window.consensus.listPlugins({ repoPath, limit: 100, includeAvailable: true })
      ]);
      setState((current) => ({ skills, plugins: request === pluginsRequest.current ? plugins : current.plugins, loading: false }));
    } catch (error) {
      setState((current) => ({
        ...current,
        loading: false,
        error: error instanceof Error ? error.message : String(error)
      }));
    }
  }, [props.repoPath]);

  // Installed here, or a machine said where a plugin stands: the list is
  // read again in place, without the loading line.
  const reloadPlugins = useCallback(async (): Promise<void> => {
    const request = ++pluginsRequest.current;
    const plugins = await window.consensus.listPlugins({ repoPath: props.repoPath?.trim() || undefined, limit: 100, includeAvailable: true })
      .catch(() => undefined);
    if (plugins && request === pluginsRequest.current) setState((current) => ({ ...current, plugins }));
  }, [props.repoPath]);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => window.consensus.onPluginsChanged(() => { void reloadPlugins(); }), [reloadPlugins]);

  useEffect(() => {
    props.onHeaderActionChange?.(
      <IconButton
        size="sm"
        icon={ArrowsClockwiseIcon}
        label={t("Refresh plugins and skills")}
        tooltip={t("Refresh")}
        disabled={state.loading}
        data-testid="plugins-refresh"
        onClick={() => void load(true)}
      />
    );
    return () => props.onHeaderActionChange?.(undefined);
  }, [load, props.onHeaderActionChange, state.loading]);

  const normalizedSearch = search.trim().toLowerCase();
  const visibleSkills = useMemo(() => {
    return (state.skills?.skills ?? [])
      .filter((skill) => matchesSkill(skill, normalizedSearch, providerFilter))
      .sort((left, right) => left.frontmatterName.localeCompare(right.frontmatterName));
  }, [normalizedSearch, providerFilter, state.skills?.skills]);
  const visiblePlugins = useMemo(() => {
    return (state.plugins?.plugins ?? [])
      .filter((plugin) => matchesPlugin(plugin, normalizedSearch, providerFilter))
      .sort((left, right) => left.displayName.localeCompare(right.displayName));
  }, [normalizedSearch, providerFilter, state.plugins?.plugins]);

  async function copyText(label: string, text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus(t("{label} copied", { label }));
      window.setTimeout(() => setCopyStatus(undefined), 1600);
    } catch {
      setCopyStatus(t("Copy failed"));
      window.setTimeout(() => setCopyStatus(undefined), 1600);
    }
  }

  const activeCount = activeTab === "plugins" ? visiblePlugins.length : visibleSkills.length;
  return (
    <section className="plugins-settings-screen" data-testid="plugins-settings-section">
      <div className="plugins-settings-toolbar">
        <div ref={catalogTabs} className="plugins-tabs" role="tablist" aria-label={t("Plugin and skill catalog")}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "plugins"}
            onClick={() => setActiveTab("plugins")}
          >
            <PlugIcon size={15} aria-hidden />
            {t("Plugins")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "skills"}
            onClick={() => setActiveTab("skills")}
          >
            <ListChecksIcon size={15} aria-hidden />
            {t("Skills")}
          </button>
        </div>
        <label className="plugins-search" aria-label={t("Search plugins and skills")}>
          <MagnifyingGlassIcon size={16} aria-hidden />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("Search")}
            data-testid="plugins-search"
          />
        </label>
        <ProviderFilterSwitch value={providerFilter} onChange={setProviderFilter} />
        <span className="plugins-count">{t("{count} shown", { count: activeCount })}</span>
      </div>

      <div className="plugins-status-row">
        {state.loading ? (
          <Delayed><span>{t("Loading local catalog...")}</span></Delayed>
        ) : state.error ? (
          <span className="plugins-error">{state.error}</span>
        ) : (
          <span>
            {t("Start a new chat after adding skills on disk.")}
          </span>
        )}
        {copyStatus && <span className="plugins-copy-status">{copyStatus}</span>}
      </div>

      {activeTab === "plugins" ? (
        <PluginCatalog
          plugins={visiblePlugins}
          loading={state.loading}
          diagnostics={state.plugins?.diagnostics.errors ?? []}
          onTryPluginInChat={props.onTryPluginInChat}
          onChanged={() => void reloadPlugins()}
          showProviderChip={providerFilter === "all"}
        />
      ) : (
        <SkillCatalog
          skills={visibleSkills}
          loading={state.loading}
          onCopy={copyText}
          showProviderMarks={providerFilter === "all"}
        />
      )}
    </section>
  );
}

function ProviderFilterSwitch(props: {
  value: ProviderFilter;
  onChange: (value: ProviderFilter) => void;
}): JSX.Element {
  useLocale();
  const options: Array<{ value: ProviderFilter; label: string }> = [
    { value: "all", label: t("All") },
    { value: "codex-cli", label: "Codex" },
    { value: "claude-code", label: "Claude" },
    { value: "gemini-cli", label: "Gemini" }
  ];
  return (
    <div className="plugins-provider-switch" aria-label={t("Provider filter")}>
      {options.map((option) => (
        <button
          type="button"
          aria-pressed={props.value === option.value}
          onClick={() => props.onChange(option.value)}
          key={option.value}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
