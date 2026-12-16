import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ChatMessage, ChatParticipant, ChatParticipantSession, ChatRoleConfig, ChatSkillMention, Conversation, ParticipantConfig } from "../../../../shared/types";
import { defaultChatAgentPermissions, normalizeChatAgentPermissions } from "../../../../shared/agentPermissions";
import { DEFAULT_CHAT_PROMPT_CONTEXT } from "../../../../shared/chatPromptContext";
import { ChatService } from "../../chat";
import type { UserSkillsService } from "../../userSkills";

// The member skills tests (chat.userSkills*.test.ts) share these.

export const NOW = "2026-01-01T00:00:00.000Z";
export const ROLE: ChatRoleConfig = {
  id: "administrator",
  label: "Administrator",
  instructions: "Answer directly.",
  version: 1,
  updatedAt: NOW
};
export const GENERIC_ROLE: ChatRoleConfig = {
  id: "generic-participant",
  label: "Generic participant",
  instructions: "Answer directly.",
  version: 1,
  updatedAt: NOW
};
/** The main session's built-in role, which every install has (settings.ts). */
export const MAIN_SESSION_ROLE: ChatRoleConfig = {
  id: "main-session",
  label: "Main session",
  instructions: "Work on User's requests.",
  version: 1,
  participantDefaults: { requestParticipants: "allow", manageRolesParticipants: "allow" },
  updatedAt: NOW
};

export function testService(options: {
  conversation: Conversation;
  userSkills: UserSkillsService;
  roles?: ChatRoleConfig[];
  run: (participant: ParticipantConfig, prompt: string, ...args: any[]) => Promise<any>;
  debugWrite?: (event: string, payload: Record<string, unknown>) => Promise<void>;
}): { service: ChatService; storage: any } {
  const storage = {
    current: clone(options.conversation),
    async getConversation(id: string): Promise<Conversation | undefined> {
      return this.current?.id === id ? clone(this.current) : undefined;
    },
    async saveConversation(conversation: Conversation): Promise<void> {
      this.current = clone(conversation);
    }
  };
  const settings = {
    async getPublicSettings(): Promise<{
      chatRoleConfigs: ChatRoleConfig[];
      chatBehaviorRules: [];
      providers: Array<{ kind: string; enabled: boolean }>;
      chatPromptContext: typeof DEFAULT_CHAT_PROMPT_CONTEXT;
    }> {
      return {
        chatRoleConfigs: options.roles ?? [ROLE, GENERIC_ROLE, MAIN_SESSION_ROLE],
        chatBehaviorRules: [],
        providers: [
          { kind: "codex-cli", enabled: true },
          { kind: "claude-code", enabled: true }
        ],
        chatPromptContext: DEFAULT_CHAT_PROMPT_CONTEXT
      };
    },
    async ensureAssistantProviderDefault(): Promise<{
      chatRoleConfigs: ChatRoleConfig[];
      chatBehaviorRules: [];
      providers: Array<{ kind: string; enabled: boolean }>;
      chatPromptContext: typeof DEFAULT_CHAT_PROMPT_CONTEXT;
      assistantProviderKind: "codex-cli";
    }> {
      return {
        chatRoleConfigs: options.roles ?? [ROLE, GENERIC_ROLE, MAIN_SESSION_ROLE],
        chatBehaviorRules: [],
        providers: [
          { kind: "codex-cli", enabled: true },
          { kind: "claude-code", enabled: true }
        ],
        chatPromptContext: DEFAULT_CHAT_PROMPT_CONTEXT,
        assistantProviderKind: "codex-cli"
      };
    }
  };
  const cliRunner = {
    async detectAgents(): Promise<Array<{ kind: string; label: string; installed: boolean }>> {
      return [
        { kind: "codex-cli", label: "Codex CLI", installed: true },
        { kind: "claude-code", label: "Claude Code", installed: true }
      ];
    },
    run: options.run
  };
  const debugLogs = {
    async write(event: string, payload: Record<string, unknown>): Promise<void> {
      if (options.debugWrite) {
        await options.debugWrite(event, payload);
        return;
      }
      return undefined;
    }
  };
  return {
    service: new ChatService(storage as never, settings as never, cliRunner as never, debugLogs as never, undefined, undefined, options.userSkills),
    storage
  };
}

export function chatSession(participant: ChatParticipant): ChatParticipantSession {
  return {
    participantId: participant.id,
    sessionId: "",
    roleConfigId: participant.roleConfigId,
    roleConfigVersion: ROLE.version,
    roleRuntime: "prompt-fallback",
    participantKind: participant.kind,
    participantAgentMode: participant.agentMode,
    participantPermissions: participant.permissions,
    roleLabel: ROLE.label,
    roleInstructions: ROLE.instructions,
    updatedAt: NOW
  };
}

export function chatMessage(patch: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: patch.id ?? "user-message",
    role: patch.role ?? "user",
    content: patch.content ?? "@admin /qa",
    createdAt: patch.createdAt ?? NOW,
    status: patch.status ?? "done",
    metadata: patch.metadata,
    ...patch
  };
}

export function skillMention(): ChatSkillMention {
  return {
    skillId: "skill-1",
    displayName: "/qa",
    frontmatterName: "qa",
    contentHash: "hash-a",
    capabilityState: "invocable",
    variants: [{
      providerKind: "codex-cli",
      scope: "personal",
      rootKind: "personal",
      sourceKey: "source",
      frontmatterName: "qa",
      contentHash: "hash-a",
      capabilityState: "invocable"
    }]
  };
}

export function chatParticipant(patch: Partial<ChatParticipant> = {}): ChatParticipant {
  return {
    id: patch.id ?? "codex-admin",
    handle: patch.handle ?? "admin",
    roleConfigId: ROLE.id,
    kind: patch.kind ?? "codex-cli",
    agentMode: "default",
    permissions: normalizeChatAgentPermissions(defaultChatAgentPermissions()),
    ...patch
  };
}

export function chatConversation(participants: ChatParticipant[]): Conversation {
  return {
    id: "chat-user-skills",
    title: "Test chat",
    kind: "chat",
    createdAt: NOW,
    updatedAt: NOW,
    messages: [],
    findings: [],
    metadata: {
      participants,
      participantSessions: []
    }
  };
}

export async function writeSkill(folder: string, name: string, description: string, body: string): Promise<void> {
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "SKILL.md"), [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    "---",
    body,
    ""
  ].join("\n"), "utf8");
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor timed out");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
