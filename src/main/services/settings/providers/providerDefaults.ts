import { applyNewChatDefaultsUpdate, newChatDefaultsForProvider, normalizeNewChatDefaults } from "../../../../shared/newChatDefaults";
import type { AppSettings, AgentHealth, ChatProviderKind, NewChatDefaultsUpdate, ProviderSettingsUpdate, SubagentDefaultUpdate } from "../../../../shared/types";
import { applySubagentDefaultUpdate, normalizeSubagentProviderEntries } from "../../../../shared/subagentProviders";
import { preferredReadyAssistantProviderKind } from "../../../../shared/cliReadiness";
import { normalizeChatProviderKind } from "../stored/storedDefaults";
import type { SettingsModules } from "../modules";

/** Providers, the Assistant's provider and what a new chat starts with. */
export class ProviderDefaults {
  private assistantProviderMutation: Promise<void> = Promise.resolve();

  constructor(private readonly settings: Pick<SettingsModules, "publicSettings" | "settingsStore">) {}

  async updateProvider(update: ProviderSettingsUpdate): Promise<AppSettings> {
    const stored = await this.settings.settingsStore.readStored();
    const provider = stored.providers.find((item) => item.kind === update.kind);
    if (!provider) {
      throw new Error(`Unknown provider: ${update.kind}`);
    }

    if (typeof update.enabled === "boolean") {
      provider.enabled = update.enabled;
    }
    if (typeof update.model === "string") {
      provider.model = update.model.trim();
    }

    await this.settings.settingsStore.writeStored(stored);
    return this.settings.publicSettings.getPublicSettings();
  }

  async setAssistantProviderKind(kind: ChatProviderKind): Promise<AppSettings> {
    const normalized = normalizeChatProviderKind(kind);
    if (!normalized) {
      throw new Error(`Unknown Assistant provider: ${kind}`);
    }
    return this.withAssistantProviderMutation(async () => {
      const stored = await this.settings.settingsStore.readStored();
      if (stored.assistantProviderKind === normalized) {
        return this.settings.publicSettings.getPublicSettings();
      }
      stored.assistantProviderKind = normalized;
      // Another CLI: a new chat's model, effort and mode go back to its own.
      stored.newChatDefaults = newChatDefaultsForProvider(stored.newChatDefaults);
      await this.settings.settingsStore.writeStored(stored);
      return this.settings.publicSettings.getPublicSettings();
    });
  }

  /** One CLI's model, effort and permission mode for new chats and delegated
   *  tasks (Settings → General → Agents, shared/subagentProviders.ts). */
  async setSubagentDefault(update: SubagentDefaultUpdate): Promise<AppSettings> {
    if (!update || typeof update !== "object" || !normalizeChatProviderKind(update.kind)) {
      throw new Error(`Unknown provider: ${String(update?.kind)}`);
    }
    const valueOk = (value: unknown): boolean => value === undefined || value === null || typeof value === "string";
    if (!valueOk(update.model) || !valueOk(update.reasoningEffort) || !valueOk(update.access)) {
      throw new Error("Invalid agent model, effort or mode.");
    }
    return this.withAssistantProviderMutation(async () => {
      const stored = await this.settings.settingsStore.readStored();
      const current = normalizeSubagentProviderEntries(stored.subagentDefaults, false);
      const next = applySubagentDefaultUpdate(current, update);
      const legacy = stored.newChatDefaults ? normalizeNewChatDefaults(stored.newChatDefaults) : undefined;
      let nextLegacy = stored.newChatDefaults;
      if (legacy?.kind === update.kind) {
        // readStored() already migrated compatible legacy fields into `current`,
        // so clearing all three here prevents discarded legacy fields (e.g. an
        // effort for a different model) from resurfacing after a reset.
        const cleared = applyNewChatDefaultsUpdate(legacy, {
          kind: update.kind,
          model: null,
          reasoningEffort: null,
          access: null
        });
        if (JSON.stringify(cleared) !== JSON.stringify(legacy)) nextLegacy = cleared;
      }
      if (JSON.stringify(next) === JSON.stringify(current) && nextLegacy === stored.newChatDefaults) {
        return this.settings.publicSettings.getPublicSettings();
      }
      stored.subagentDefaults = next;
      stored.newChatDefaults = nextLegacy;
      await this.settings.settingsStore.writeStored(stored);
      return this.settings.publicSettings.getPublicSettings();
    });
  }

  /** How a new chat starts besides its CLI (Settings → General → New chats,
   *  shared/newChatDefaults.ts). */
  async setNewChatDefaults(update: NewChatDefaultsUpdate): Promise<AppSettings> {
    if (!update || typeof update !== "object" || Array.isArray(update)) {
      throw new Error("Invalid new chat settings.");
    }
    if (update.kind !== undefined && !normalizeChatProviderKind(update.kind)) {
      throw new Error(`Unknown provider: ${String(update.kind)}`);
    }
    return this.withAssistantProviderMutation(async () => {
      const stored = await this.settings.settingsStore.readStored();
      const next = applyNewChatDefaultsUpdate(stored.newChatDefaults, update);
      if (JSON.stringify(next) === JSON.stringify(normalizeNewChatDefaults(stored.newChatDefaults))) {
        return this.settings.publicSettings.getPublicSettings();
      }
      stored.newChatDefaults = next;
      await this.settings.settingsStore.writeStored(stored);
      return this.settings.publicSettings.getPublicSettings();
    });
  }

  async ensureAssistantProviderDefault(agents: AgentHealth[]): Promise<AppSettings> {
    return this.withAssistantProviderMutation(async () => {
      const stored = await this.settings.settingsStore.readStored();
      const existing = normalizeChatProviderKind(stored.assistantProviderKind);
      if (existing) {
        return this.settings.publicSettings.getPublicSettings();
      }

      const migrated = normalizeChatProviderKind(stored.lastSuccessfulChatProviderKind);
      const selected = migrated ?? preferredReadyAssistantProviderKind(agents, stored.providers);
      if (!selected) {
        return this.settings.publicSettings.getPublicSettings();
      }

      if (normalizeChatProviderKind(stored.assistantProviderKind)) {
        return this.settings.publicSettings.getPublicSettings();
      }
      stored.assistantProviderKind = selected;
      await this.settings.settingsStore.writeStored(stored);
      return this.settings.publicSettings.getPublicSettings();
    });
  }

  async recordSuccessfulChatProvider(kind: ChatProviderKind): Promise<void> {
    const stored = await this.settings.settingsStore.readStored();
    if (stored.lastSuccessfulChatProviderKind === kind) {
      return;
    }
    stored.lastSuccessfulChatProviderKind = kind;
    await this.settings.settingsStore.writeStored(stored);
  }

  private withAssistantProviderMutation<T>(mutation: () => Promise<T>): Promise<T> {
    const run = (this.assistantProviderMutation ?? Promise.resolve()).then(mutation);
    this.assistantProviderMutation = run.then(() => undefined, () => undefined);
    return run;
  }
}
