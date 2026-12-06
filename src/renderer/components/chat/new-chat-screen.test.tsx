import assert from "node:assert/strict";
import test from "node:test";
import { useState } from "react";
import { act, create } from "react-test-renderer";
import type { ChatParticipantConfig, ChatImageInput, ChatSkillMention, RepoFileMention } from "../../../shared/types";
import { NewChatScreen } from "./new-chat-screen";
import { ChatParticipantSelectableRosterRow } from "./chat-participant-roster-row";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { DraftPluginMention } from "./chat-composer-draft-utils";
import type { PendingChatImage } from "./use-chat-composer-images";
import { SETTINGS, GoalCommandHarness, baseProps, readyAgents, readyAgent, installWindowBridge, click, textOf } from "./new-chat-screen.test-helpers";

test("multiple ready providers silently use Codex without rendering a chooser", () => {
  installWindowBridge();
  const renderer = create(<NewChatScreen {...baseProps(readyAgents(), { settings: SETTINGS })} />);

  assert.doesNotMatch(textOf(renderer.root), /Choose the Assistant provider/);
  assert.equal(renderer.root.findAllByProps({ "data-testid": "new-chat-provider-choice" }).length, 0);
  assert.equal(renderer.root.findByProps({ "data-testid": "new-chat-prompt" }).props.value, "Draft");
  renderer.unmount();
});

test("saved Assistant provider hides the provider choice", () => {
  installWindowBridge();
  const renderer = create(<NewChatScreen
    {...baseProps(readyAgents(), { settings: { ...SETTINGS, assistantProviderKind: "codex-cli" } })}
  />);

  assert.doesNotMatch(textOf(renderer.root), /Choose the Assistant provider/);
  renderer.unmount();
});

test("a saved CLI that is not ready gives way to a ready one, says so under the composer naming the main session, and send stays open", async () => {
  installWindowBridge();
  let startCalls = 0;
  const renderer = create(<NewChatScreen
    {...baseProps([readyAgent("codex-cli"), { ...readyAgent("claude-code"), authentication: "required" }], {
      settings: { ...SETTINGS, assistantProviderKind: "claude-code" },
      onStart: async () => { startCalls += 1; return false; }
    })}
  />);

  assert.equal(renderer.root.findAllByProps({ "data-testid": "new-chat-provider-unavailable" }).length, 0);
  assert.equal(
    textOf(renderer.root.findByProps({ "data-testid": "new-chat-assistant-note" })),
    "Codex runs this chat: Claude Code, your saved choice, needs sign-in."
  );
  const start = renderer.root.findByProps({ "data-testid": "new-chat-start" });
  assert.equal(start.props.disabled, false);
  await click(start);
  assert.equal(startCalls, 1);
  assert.equal(renderer.root.findByProps({ "data-testid": "new-chat-prompt" }).props.value, "Draft");
  renderer.unmount();
});

test("settings made for the main session on one CLI are dropped when it moves to another", async () => {
  installWindowBridge();
  let overrides: Record<string, unknown> = { "__new-chat-main-session__": { model: "opus" }, "saved-member": { model: "keep" } };
  const onSelectedParticipantRuntimeOverridesChange = (next: unknown) => {
    overrides = typeof next === "function" ? (next as (current: typeof overrides) => typeof overrides)(overrides) : next as typeof overrides;
  };
  const settings = { ...SETTINGS, assistantProviderKind: "claude-code" as const };
  const renderer = create(<NewChatScreen {...baseProps(readyAgents(), { settings, onSelectedParticipantRuntimeOverridesChange })} />);
  assert.deepEqual(Object.keys(overrides), ["__new-chat-main-session__", "saved-member"], "nothing dropped while the CLI stays");
  await act(async () => {
    renderer.update(<NewChatScreen {...baseProps([readyAgent("codex-cli"), { ...readyAgent("claude-code"), authentication: "required" }], { settings, onSelectedParticipantRuntimeOverridesChange })} />);
  });
  assert.deepEqual(overrides, { "saved-member": { model: "keep" } });
  renderer.unmount();
});

test("the saved Assistant CLI, when ready, is used with no note", () => {
  installWindowBridge();
  const renderer = create(<NewChatScreen
    {...baseProps(readyAgents(), { settings: { ...SETTINGS, assistantProviderKind: "claude-code" } })}
  />);
  assert.equal(renderer.root.findAllByProps({ "data-testid": "new-chat-assistant-note" }).length, 0);
  renderer.unmount();
});

test("send without a stored Assistant provider uses the priority preview", async () => {
  installWindowBridge();
  let startCalls = 0;
  const renderer = create(<NewChatScreen {...baseProps(readyAgents(), {
    onStart: async () => {
      startCalls += 1;
      return false;
    }
  })} />);

  const start = renderer.root.findByProps({ "data-testid": "new-chat-start" });
  assert.equal(start.props.disabled, false);
  await click(start);
  assert.equal(startCalls, 1);
  renderer.unmount();
});

test("plain project folders do not render as repository errors", () => {
  installWindowBridge();
  const renderer = create(<NewChatScreen {...baseProps(readyAgents(), {
    repoPath: "/tmp/plain-project",
    repoInfo: {
      repoPath: "/tmp/plain-project",
      isRepo: false,
      branches: [],
      statusLines: []
    }
  })} />);

  assert.doesNotMatch(textOf(renderer.root), /Not a git repository/);
  assert.doesNotMatch(textOf(renderer.root), /fatal:/);
  renderer.unmount();
});

test("folder inspection failures still render as repository errors", () => {
  installWindowBridge();
  const renderer = create(<NewChatScreen {...baseProps(readyAgents(), {
    repoPath: "/tmp/missing-project",
    repoInfo: {
      repoPath: "/tmp/missing-project",
      isRepo: false,
      branches: [],
      statusLines: [],
      error: "Folder does not exist."
    }
  })} />);

  assert.match(textOf(renderer.root), /Folder does not exist/);
  renderer.unmount();
});

test("complete controlled New Chat draft survives unmount and is submitted intact", async () => {
  installWindowBridge();
  const fileMentions: RepoFileMention[] = [{ path: "src/main.ts" }];
  const skillMentions: ChatSkillMention[] = [{
    skillId: "skill-1",
    displayName: "Office Hours",
    frontmatterName: "office-hours",
    contentHash: "hash",
    capabilityState: "invocable",
    variants: [{
      providerKind: "claude-code",
      scope: "personal",
      rootKind: "personal",
      sourceKey: "fixture",
      frontmatterName: "office-hours",
      contentHash: "hash",
      capabilityState: "invocable"
    }]
  }];
  const pluginMentions: DraftPluginMention[] = [{ name: "fixture-plugin", displayName: "Fixture Plugin" }];
  const pendingImages: PendingChatImage[] = [{
    id: "image-1",
    filename: "qa.png",
    mimeType: "image/png",
    sizeBytes: 3,
    dataBase64: "YWJj",
    status: "ready"
  }];
  let submitted: {
    files?: RepoFileMention[];
    images?: ChatImageInput[];
    skills?: ChatSkillMention[];
  } | undefined;
  const props = baseProps([readyAgent("claude-code")], {
    prompt: "/fixture-plugin /office-hours #src/main.ts Draft",
    pendingImages,
    selectedFileMentions: fileMentions,
    selectedPluginMentions: pluginMentions,
    selectedSkillMentions: skillMentions,
    onStart: async (files: RepoFileMention[] | undefined, images: ChatImageInput[] | undefined, skills: ChatSkillMention[] | undefined) => {
      submitted = { files, images, skills };
      return true;
    }
  });

  const first = create(<NewChatScreen {...props} />);
  assert.match(textOf(first.root), /Office Hours/);
  assert.match(textOf(first.root), /main.ts/);
  assert.match(textOf(first.root), /qa.png/);
  first.unmount();

  const restored = create(<NewChatScreen {...props} />);
  await click(restored.root.findByProps({ "aria-label": "Start chat" }));

  assert.deepEqual(submitted?.files, fileMentions);
  assert.deepEqual(submitted?.skills, skillMentions);
  assert.deepEqual(submitted?.images, [{ filename: "qa.png", mimeType: "image/png", dataBase64: "YWJj" }]);
  restored.unmount();
});

test("New Chat suggests /goal for one clear target and selection inserts /goal space", async () => {
  let searchCalls = 0;
  installWindowBridge({
    searchUserSkills: async () => {
      searchCalls += 1;
      return {
        target: {
          participantIds: ["assistant-preview"],
          providerKinds: ["codex-cli"],
          hasClearTargets: true
        },
        skills: []
      };
    }
  });
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<GoalCommandHarness />);
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  const textarea = renderer.root.findByProps({ "data-testid": "new-chat-prompt" });
  await act(async () => {
    textarea.props.onChange({ target: { value: "/go" } });
    await new Promise((resolve) => setTimeout(resolve, 450));
  });
  assert.equal(searchCalls, 1);
  const goalOption = renderer.root.findAllByType("button").find((button) => textOf(button).includes("/goal"));
  assert.ok(goalOption, textOf(renderer.root));
  await act(async () => {
    goalOption.props.onMouseDown({ preventDefault: () => undefined });
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  assert.equal(renderer.root.findByProps({ "data-testid": "new-chat-prompt" }).props.value, "/goal ");
  renderer.unmount();
});

test("a member that cannot run where it is set to cannot be added, and once added can still be taken out", async () => {
  const member = { id: "member-claude", handle: "claude", roleConfigId: "engineer", kind: "claude-code" } as ChatParticipantConfig;
  const toggled: string[] = [];
  const check = (selected: boolean) => create(<TooltipProvider><ChatParticipantSelectableRosterRow
    participant={member}
    selected={selected}
    disabledReason="Claude Code requires sign-in."
    controlsDisabled={false}
    roleLabel="Engineer"
    renderParticipantAvatar={() => null}
    onToggleSelected={(id) => toggled.push(id)}
    onRuntimeChange={() => undefined}
  /></TooltipProvider>).root.findByProps({ role: "checkbox" });

  assert.equal(check(false).props.disabled, true);
  const selected = check(true);
  assert.equal(selected.props.disabled, false, "a member set back to run here after it was added would be stuck in the chat");
  await click(selected);
  assert.deepEqual(toggled, [member.id]);
});

test("Enter does not start the chat while a typed /query is still being searched", async () => {
  installWindowBridge({ searchUserSkills: () => new Promise(() => undefined) });
  let starts = 0;
  const Harness = () => {
    const [prompt, setPrompt] = useState("");
    return <NewChatScreen {...baseProps(readyAgents(), { prompt, onPromptChange: setPrompt, onStart: async () => { starts += 1; return true; } })} />;
  };
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<Harness />);
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  const prompt = () => renderer.root.findByProps({ "data-testid": "new-chat-prompt" });
  await act(async () => prompt().props.onChange({ target: { value: "/zz" } }));
  await act(async () => {
    prompt().props.onKeyDown({ key: "Enter", shiftKey: false, metaKey: false, ctrlKey: false, repeat: false, preventDefault: () => undefined });
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  assert.equal(starts, 0);
  assert.equal(prompt().props.value, "/zz");
  renderer.unmount();
});
