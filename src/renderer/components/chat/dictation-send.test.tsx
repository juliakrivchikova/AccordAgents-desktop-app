import assert from "node:assert/strict";
import test from "node:test";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import { EMPTY_MOBILE_CONTROL_SETTINGS } from "../../../shared/mobilePairing";
import type { AgentHealth, AppSettings, SpeechToTextState } from "../../../shared/types";
import { draftKey, isEmptyDraftList, setStoredDraft, storedDraft } from "../../app/composer-draft-store";
import { ChatComposer, type ChatComposerProps } from "./chat-composer";
import { ChatMemberSessionPanel } from "./chat-member-session-panel";
import { installFakes, type Fakes } from "./dictation-harness.test";
import { NewChatScreen } from "./new-chat-screen";
import type { PendingChatImage } from "./use-chat-composer-images";
import { useDictation, type DictationStopResult } from "./use-dictation";

assert.ok(
  (globalThis as unknown as { ACCORD_RENDERER_JSDOM?: boolean }).ACCORD_RENDERER_JSDOM,
  "this test needs a DOM installed before its imports; run via `npm run test:renderer-components`"
);

const READY: SpeechToTextState = { status: "ready", modelInstalled: true, downloadedBytes: 1, totalBytes: 1, holdKey: "option" };
const noop = (): void => undefined;
const settle = (): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const sendButton = (host: HTMLElement): HTMLButtonElement | null => host.querySelector('button[aria-label="Send message"]');
const click = async (host: HTMLElement, selector: string): Promise<void> => {
  const button = host.querySelector(selector) as HTMLButtonElement | null;
  assert.ok(button, `expected element ${selector}`);
  await act(async () => { button.click(); });
  await settle();
};
const mouseClick = async (host: HTMLElement, selector: string): Promise<MouseEvent> => {
  const button = host.querySelector(selector) as HTMLButtonElement | null;
  assert.ok(button, `expected element ${selector}`);
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 });
  await act(async () => {
    button.dispatchEvent(down);
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  });
  await settle();
  return down;
};
const pressEnter = async (target: Element | null, init: KeyboardEventInit = {}): Promise<void> => {
  assert.ok(target, "expected active target for Enter");
  await act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init })); });
  await settle();
};

function installComposerFakes(): Fakes {
  const fakes = installFakes(READY);
  const speech = (window as unknown as { consensus: Record<string, unknown> }).consensus;
  const defaults: Record<string, unknown> = {
    ...speech, listMachines: async () => ({ machines: [], status: [] }), listProviderModels: async () => undefined,
    getCliStartDefaults: async () => undefined, searchUserSkills: async () => [], searchPlugins: async () => [], listRepoFiles: async () => []
  };
  (window as unknown as { consensus: unknown }).consensus = new Proxy(defaults, {
    get: (target, name) => (name in target ? target[String(name)] : String(name).startsWith("on") ? () => noop : async () => undefined)
  });
  return fakes;
}

const SETTINGS: AppSettings = {
  roundLimitDefault: 2, betaUpdates: false, agentsAfterRestart: "ask", crashReports: true, crashReportsNotice: false,
  cliAgentRunTimeoutMs: 86_400_000, chatParticipantRequestMaxDepth: 2, chatParticipantRequestPromptMaxChars: 50_000,
  chatAutoWatchWakeLimit: 3, chatPromptContext: { thread: { mode: "off" }, timeline: { mode: "off" } },
  mobileControl: EMPTY_MOBILE_CONTROL_SETTINGS,
  cloudRuns: { enabled: false, mode: "ssh", worker: {}, hasAwsCredentials: false, awsInstanceType: "t3.small", awsRootVolumeSizeGb: 8, maxRuntimeMs: 86_400_000, pollIntervalMs: 2_500 },
  providers: [{ kind: "codex-cli", label: "Codex", enabled: true }],
  chatRoleConfigs: [{ id: "main-session", label: "Main session", instructions: "Work.", version: 1, appToolCapabilities: [], builtIn: true, updatedAt: "2026-11-20T00:00:00.000Z" }],
  chatBehaviorRules: [], chatSavedPrompts: [], chatParticipantConfigs: [], cliProviderHosts: []
};
const READY_CODEX: AgentHealth[] = [{
  kind: "codex-cli", label: "Codex", installed: true, detection: "detected", runnable: "ready", authentication: "ready", platform: "darwin"
}];

function mountComposer(initial: {
  initialDraft?: string; conversationId?: string; dictationSession?: string; draftKey?: string;
  isRunning?: boolean; stop?: ChatComposerProps["stop"]; sendNow?: ChatComposerProps["sendNow"];
  onSend: (content: string) => boolean | void | Promise<boolean | void>;
}) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let state = { ...initial };
  let currentDraft = initial.initialDraft ?? "";
  function Harness(props: { cfg: typeof state }): JSX.Element {
    const [draft, setDraft] = useState(currentDraft);
    const updateDraft = (value: string): void => { currentDraft = value; setDraft(value); };
    return (
      <TooltipProvider>
        <ChatComposer
          participants={[]} savedPrompts={[]} conversationId={props.cfg.conversationId ?? "chat-1"}
          dictationSession={props.cfg.dictationSession} draftKey={props.cfg.draftKey ?? `chat:${props.cfg.conversationId ?? "chat-1"}`}
          draft={draft} placeholder="Message" isRunning={props.cfg.isRunning ?? false} stop={props.cfg.stop} sendNow={props.cfg.sendNow}
          renderParticipantAvatar={() => null} participantRoleLabel={() => "Member"} onDraftChange={updateDraft}
          onSend={async (_f, _i, _s, content) => { const result = await props.cfg.onSend(content ?? ""); if (result !== false) updateDraft(""); return result; }}
        />
      </TooltipProvider>
    );
  }
  const rerender = async (next: Partial<typeof initial>): Promise<void> => { state = { ...state, ...next }; await act(async () => { root.render(<Harness cfg={state} />); }); await settle(); };
  return { host, root, draft: () => currentDraft, field: () => host.querySelector("textarea")!, rerender, unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

test("useDictation.stop({ suppressOnText }) awaits recording, joins recognizing without double onText, and cancels when idle or discarded", async () => {
  const fakes = installFakes(READY);
  const onTexts: string[] = [];
  let api!: ReturnType<typeof useDictation>;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function Probe(props: { session: string }): null {
    api = useDictation({ session: props.session, onText: (text) => onTexts.push(text) });
    return null;
  }
  try {
    await act(async () => { root.render(<Probe session="s-1" />); });
    assert.deepEqual(await api.stop({ suppressOnText: true }), { text: "", failed: false, cancelled: true }, "idle stop cancels safely");

    await act(async () => { await api.start(); });
    await settle();
    let p1!: Promise<void>, res1: DictationStopResult | undefined;
    await act(async () => { p1 = api.stop({ suppressOnText: true }).then((r) => { res1 = r; }); });
    await settle();
    assert.equal(api.phase, "recognizing");
    fakes.transcribe[0]!.resolve({ text: "Direct stop" });
    await act(async () => { await p1; });
    assert.deepEqual(res1, { text: "Direct stop", failed: false, cancelled: false });
    assert.deepEqual(onTexts, []);

    await act(async () => { await api.start(); });
    await settle();
    let normalStop!: Promise<DictationStopResult>, joinStop!: Promise<void>, joined: DictationStopResult | undefined;
    await act(async () => { normalStop = api.stop(); });
    await settle();
    await act(async () => { joinStop = api.stop({ suppressOnText: true }).then((r) => { joined = r; }); });
    fakes.transcribe[1]!.resolve({ text: "Joined once" });
    await act(async () => { await Promise.all([normalStop, joinStop]); });
    assert.deepEqual(joined, { text: "Joined once", failed: false, cancelled: false });
    assert.deepEqual(onTexts, []);

    await act(async () => { await api.start(); });
    await settle();
    let pendingStop!: Promise<void>, cancelled: DictationStopResult | undefined;
    await act(async () => { pendingStop = api.stop({ suppressOnText: true }).then((r) => { cancelled = r; }); });
    await settle();
    await act(async () => { root.render(<Probe session="s-2" />); });
    await act(async () => { await pendingStop; });
    assert.deepEqual(cancelled, { text: "", failed: false, cancelled: true });
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test("ChatComposer mic mouse-click keeps textarea focused so Enter sends, keyboard focus follows toggle, and Send stays visible during runs", async () => {
  const fakes = installComposerFakes();
  const sent: string[] = [];
  const didNow: string[] = [];
  const view = mountComposer({
    stop: { label: "Stop run", onStop: noop },
    sendNow: { runId: "run-1", waiting: true, onSendNow: () => didNow.push("now") },
    onSend: (content) => { sent.push(content); return true; }
  });
  try {
    await view.rerender({});
    assert.equal(sendButton(view.host), null, "empty idle draft shows Stop instead of Send");

    const down = await mouseClick(view.host, "[data-testid=composer-dictation-start]");
    assert.equal(down.defaultPrevented, true, "mousedown prevents focus steal");
    assert.equal(document.activeElement, view.field(), "mouse click on mic leaves focus in textarea");
    const btn = sendButton(view.host);
    assert.ok(btn && !btn.disabled, "recording makes Send visible and enabled");

    // Enter on document.activeElement (textarea) transcribes and sends instead of firing sendNow.
    await pressEnter(document.activeElement);
    assert.ok(sendButton(view.host)?.disabled, "Send stays visible and disabled while recognizing");
    assert.deepEqual(didNow, []);
    fakes.transcribe[0]!.resolve({ text: "Queue this message." });
    await settle();
    assert.deepEqual(sent.splice(0), ["Queue this message."]);
    assert.deepEqual(didNow, []);

    // Mouse-clicking mic while textarea is already focused keeps focus and Cmd+Enter sends + sendNow.
    view.field().focus();
    await mouseClick(view.host, "[data-testid=composer-dictation-start]");
    assert.equal(document.activeElement, view.field());
    await pressEnter(document.activeElement, { metaKey: true });
    fakes.transcribe[1]!.resolve({ text: "Urgent follow-up." });
    await settle();
    assert.deepEqual(sent.splice(0), ["Urgent follow-up."]);
    assert.deepEqual(didNow, ["now"]);

    // Keyboard activation (detail: 0) moves focus from Dictate button to Stop button.
    const startBtn = view.host.querySelector("[data-testid=composer-dictation-start]") as HTMLButtonElement;
    startBtn.focus();
    await act(async () => { startBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })); });
    await settle();
    assert.equal(document.activeElement, view.host.querySelector("[data-testid=composer-dictation-stop]"));
  } finally {
    await view.unmount();
  }
});

test("ChatComposer merges draft, joins recognizing without duplication, cancels starting, and restores originating thread attachments on failure", async () => {
  const fakes = installComposerFakes();
  const sent: string[] = [];
  const view = mountComposer({ initialDraft: "Prefix.", onSend: (content) => { sent.push(content); return true; } });
  try {
    await view.rerender({});
    view.field().setSelectionRange(7, 7);
    await click(view.host, "[data-testid=composer-dictation-start]");
    await click(view.host, "[data-testid=composer-dictation-stop]");
    await click(view.host, 'button[aria-label="Send message"]');
    fakes.transcribe[0]!.resolve({ text: "Added by voice." });
    await settle();
    assert.deepEqual(sent.splice(0), ["Prefix. Added by voice."]);

    await click(view.host, "[data-testid=composer-dictation-start]");
    await click(view.host, "[data-testid=composer-dictation-stop]");
    fakes.transcribe[1]!.resolve({ text: "Keep this draft." });
    await settle();
    fakes.holdMicrophone = true;
    await click(view.host, "[data-testid=composer-dictation-start]");
    await click(view.host, 'button[aria-label="Send message"]');
    assert.deepEqual(sent.splice(0), ["Keep this draft."]);
    fakes.answerMicrophone();
    await settle();
    assert.equal(fakes.tracks.length, 2, "cancelled starting dictation never opens the mic");

    // Failed send after switching threads restores originating thread A's image without clobbering thread B.
    const picture = (id: string): PendingChatImage => ({ id, filename: `${id}.png`, mimeType: "image/png", sizeBytes: 1, dataBase64: "AA==", status: "ready" });
    const imgA = picture("a");
    const imgB = picture("b");
    setStoredDraft(draftKey("images", "thread:c:a"), [imgA], [] as PendingChatImage[], isEmptyDraftList);
    setStoredDraft(draftKey("images", "thread:c:b"), [imgB], [] as PendingChatImage[], isEmptyDraftList);
    let settleSend!: (ok: boolean) => void;
    await view.rerender({
      draftKey: "thread:c:a", dictationSession: "c:a",
      onSend: () => new Promise<boolean>((resolve) => { settleSend = resolve; })
    });
    await click(view.host, 'button[aria-label="Send message"]');
    await view.rerender({ draftKey: "thread:c:b", dictationSession: "c:b" });
    await act(async () => { settleSend(false); });
    assert.deepEqual(storedDraft<PendingChatImage[]>(draftKey("images", "thread:c:a"), []), [imgA]);
    assert.deepEqual(storedDraft<PendingChatImage[]>(draftKey("images", "thread:c:b"), []), [imgB]);
  } finally {
    await view.unmount();
  }
});

test("ChatComposer handles empty transcript (blocks empty draft, sends existing draft), partial failure + repeat Enter, and conversation switch", async () => {
  const fakes = installComposerFakes();
  const sent: string[] = [];
  const view = mountComposer({ initialDraft: "", onSend: (content) => { sent.push(content); return true; } });
  try {
    await view.rerender({});

    // Empty draft + empty speech: shows notice, does not send.
    await click(view.host, "[data-testid=composer-dictation-start]");
    await click(view.host, 'button[aria-label="Send message"]');
    fakes.transcribe[0]!.resolve({ text: "" });
    await settle();
    assert.deepEqual(sent, []);
    assert.match(view.host.querySelector("[data-testid=composer-dictation-notice]")?.textContent ?? "", /No speech/);

    // Partial transcription failure: keeps partial transcript, blocks send, and repeat Enter does not send it.
    await click(view.host, "[data-testid=composer-dictation-start]");
    await act(async () => { fakes.speak(30); });
    await settle();
    fakes.transcribe[1]!.resolve({ text: "First piece." });
    await settle();
    await click(view.host, 'button[aria-label="Send message"]');
    fakes.transcribe[2]!.reject(new Error("engine crashed"));
    await settle();
    assert.deepEqual(sent, []);
    assert.equal(view.draft(), "First piece.");
    await pressEnter(view.field(), { repeat: true });
    assert.deepEqual(sent, [], "repeated Enter must not send partial transcript");

    // Conversation switch while awaiting transcription cancels send.
    await click(view.host, "[data-testid=composer-dictation-start]");
    await click(view.host, 'button[aria-label="Send message"]');
    await view.rerender({ conversationId: "chat-2", draftKey: "chat:chat-2" });
    fakes.transcribe[3]!.resolve({ text: "Stale chat text." });
    await settle();
    assert.deepEqual(sent, []);

    // Non-empty draft + empty speech still sends the existing draft.
    await click(view.host, "[data-testid=composer-dictation-start]");
    await click(view.host, 'button[aria-label="Send message"]');
    fakes.transcribe[4]!.resolve({ text: "" });
    await settle();
    assert.deepEqual(sent, ["First piece."]);
  } finally {
    await view.unmount();
  }
});

test("NewChatScreen submits dictated transcript, ignores repeat Enter, and cancels send when project switches during recognition", async () => {
  const fakes = installComposerFakes();
  const starts: Array<{ repo: string; content: string | undefined }> = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let setRepo!: (value: string) => void;
  function Harness(): JSX.Element {
    const [prompt, setPrompt] = useState("");
    const [repoPath, setRepoPath] = useState("/repo-a");
    setRepo = setRepoPath;
    const [ids, setIds] = useState(() => new Set<string>());
    const [overrides, setOverrides] = useState({});
    return (
      <TooltipProvider>
        <NewChatScreen
          prompt={prompt} pendingImages={[]} selectedFileMentions={[]} selectedPluginMentions={[]} selectedSkillMentions={[]}
          repoPath={repoPath} selectedParticipantIds={ids} selectedParticipantRuntimeOverrides={overrides}
          settings={SETTINGS} summaries={[]} agents={READY_CODEX} busy={false}
          renderParticipantAvatar={() => null} participantRoleLabel={() => "Main"}
          onPromptChange={setPrompt} onPendingImagesChange={noop} onSelectedFileMentionsChange={noop}
          onSelectedPluginMentionsChange={noop} onSelectedSkillMentionsChange={noop}
          onRepoPathChange={setRepoPath} onRepoBlur={noop} onSelectRepo={noop}
          onSelectedParticipantIdsChange={setIds} onSelectedParticipantRuntimeOverridesChange={setOverrides}
          onOpenProviderSettings={noop} onRefreshAgents={async () => READY_CODEX}
          onStart={(_f, _i, _s, _fa, content) => { starts.push({ repo: repoPath, content }); return true; }}
        />
      </TooltipProvider>
    );
  }
  try {
    await act(async () => { root.render(<Harness />); });
    await settle();
    const startBtn = () => host.querySelector("[data-testid=new-chat-start]") as HTMLButtonElement;
    assert.equal(startBtn().disabled, true);

    await mouseClick(host, "[data-testid=composer-dictation-start]");
    assert.equal(startBtn().disabled, false);
    await pressEnter(document.activeElement);
    assert.equal(startBtn().disabled, true);
    fakes.transcribe[0]!.resolve({ text: "Start a new chat by voice" });
    await settle();
    assert.deepEqual(starts.splice(0), [{ repo: "/repo-a", content: "Start a new chat by voice" }]);

    await pressEnter(host.querySelector("[data-testid=new-chat-prompt]"), { repeat: true });
    assert.deepEqual(starts, []);

    await click(host, "[data-testid=composer-dictation-start]");
    await click(host, "[data-testid=new-chat-start]");
    await act(async () => { setRepo("/repo-b"); });
    await settle();
    fakes.transcribe[1]!.resolve({ text: "Wrong project text" });
    await settle();
    assert.deepEqual(starts, []);
    assert.match((host.querySelector("[data-testid=new-chat-prompt]") as HTMLTextAreaElement).value, /Wrong project text/);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test("ChatMemberSessionPanel restores full dictated draft when send fails", async () => {
  const fakes = installComposerFakes();
  const attempted: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <ChatMemberSessionPanel
            member={{ id: "m-1", kind: "codex-cli" }} title="Worker" detail="Codex" readOnly={false}
            mainSessionId="main" status="idle" runIds={[]} messages={[]} messageProps={() => ({} as never)}
            appSettings={SETTINGS} conversationId="chat-member-dictation" busy={false}
            hasOlderMessages={false} olderMessagesLoading={false} onLoadOlderMessages={noop}
            onSend={async (request) => { attempted.push(request.content); return false; }}
            onBack={noop} onClose={noop}
          />
        </TooltipProvider>
      );
    });
    await settle();
    await click(host, "[data-testid=composer-dictation-start]");
    await click(host, 'button[aria-label="Send message"]');
    fakes.transcribe[0]!.resolve({ text: "Member dictated prompt" });
    await settle();
    assert.deepEqual(attempted, ["Member dictated prompt"]);
    assert.equal((host.querySelector("textarea") as HTMLTextAreaElement).value, "Member dictated prompt");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});
