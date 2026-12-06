import type { ChatProviderKind, PluginCatalogItem, UserSkillSummary } from "../../../../shared/types";

export type ProviderFilter = "all" | ChatProviderKind;

export function matchesSkill(skill: UserSkillSummary, query: string, provider: ProviderFilter): boolean {
  const queryMatch = !query ||
    skill.displayName.toLowerCase().includes(query) ||
    skill.frontmatterName.toLowerCase().includes(query) ||
    (skill.description?.toLowerCase().includes(query) ?? false);
  const providerMatch = provider === "all" || skill.providerKinds.includes(provider);
  return queryMatch && providerMatch;
}

export function matchesPlugin(plugin: PluginCatalogItem, query: string, provider: ProviderFilter): boolean {
  const queryMatch = !query ||
    plugin.displayName.toLowerCase().includes(query) ||
    plugin.name.toLowerCase().includes(query) ||
    (plugin.description?.toLowerCase().includes(query) ?? false) ||
    (plugin.category?.toLowerCase().includes(query) ?? false);
  const providerMatch = provider === "all" || plugin.providerKind === provider;
  return queryMatch && providerMatch;
}
