// The User reads a paper while a member goes on with it (the User, 2027-01-01):
// a version stays on screen until she opens the newer text, and a change of
// the Draft she has open waits for her.
import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ArtifactSummary, DecidePaperChangeRequest, PaperChange, PapersInWindows, PublishedArtifactReadResult } from "../../../shared/types";
import { draftKey, isEmptyDraftList, isEmptyDraftText, setStoredDraft, storedDraft } from "../../app/composer-draft-store";
import type { PendingChatImage } from "../chat/use-chat-composer-images";
import { ChatCommentsContext, type ChatCommentsView } from "../comments/chat-comments-context";
import type { CommentDraft } from "../comments/use-comment-drafts";
import { draftsByWords } from "../comments/use-gone-words";
import { ArtifactsPanel } from "./artifacts-panel";
import { hearPapersInWindows } from "./papers-in-windows";
import type { ArtifactFocusRequest } from "./use-artifacts";
import type { TextBeside } from "./use-text-beside";

const NOW = "2027-01-01T12:00:00.000Z";

const COMMENTS: ChatCommentsView = {
  conversationId: "chat", members: [], waiting: [], sent: [], recipient: () => undefined, signs: () => [], keepsAnswers: () => false, save: async () => undefined, remove: async () => undefined, send: async () => true
};

/** A server with one paper: its published versions, and the Draft after them. */
function server() {
  const texts: { id: string; author: string; content: string }[] = [{ id: "v1", author: "main", content: "First" }];
  const at = { isDraft: false, change: undefined as PaperChange | undefined, decided: [] as DecidePaperChangeRequest[] };
  const summary = (): ArtifactSummary => {
    const inForce = texts.length - (at.isDraft ? 1 : 0);
    const approval = { state: "none-required" as const, requiredSigners: [], signedCurrent: [] };
    return {
      id: "p", conversationId: "chat", name: "Plan", owner: "main", contributors: [], labels: [], lifecycle: "published", headVersion: texts.length, draftRosterRevision: 0,
      requiredDraftCount: 0, submittedDraftCount: 0, createdAt: NOW, updatedAt: NOW, approval,
      paper: {
        status: at.isDraft ? "draft" : "published", signable: false, ...(inForce ? { inForce: { version: inForce, versionEventId: texts[inForce - 1]!.id, approval } } : {}),
        ...(at.change ? { change: at.change } : {})
      }
    };
  };
  const meta = (index: number) => ({
    version: index + 1, versionEventId: texts[index]!.id, contentHash: texts[index]!.id, author: texts[index]!.author, createdAt: new Date().toISOString(), signatures: [],
    ...(at.isDraft && index === texts.length - 1 ? { draft: true as const } : {})
  });
  const read = ({ version = texts.length, versionEventId }: { version?: number; versionEventId?: string }): PublishedArtifactReadResult => ({
    lifecycle: "published", summary: summary(), history: texts.map((_text, index) => meta(index)),
    version: { ...meta(version - 1), content: versionEventId === "changed" ? "Changed" : texts[version - 1]!.content }
  });
  Object.defineProperty(window, "consensus", {
    configurable: true,
    value: {
      readArtifact: async (request: { version?: number; versionEventId?: string }) => ({ ok: true, value: read(request) }),
      listArtifactDrafts: async () => ({ ok: true, value: [] }),
      paperView: async () => undefined,
      decidePaperChange: async (request: DecidePaperChangeRequest) => {
        at.decided.push(request);
        at.change = undefined;
        return { ok: true, value: read({}) };
      }
    }
  });
  return { texts, at, summary };
}

/** Her window is minimized or covered, or is on her screen again. */
const turn = (visibilityState: DocumentVisibilityState): Promise<void> => act(async () => {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: visibilityState });
  document.dispatchEvent(new Event("visibilitychange"));
});

const settled = (ms = 0): Promise<void> => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

async function open({ summary }: Pick<ReturnType<typeof server>, "summary">) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  /** The list of papers is read again, as after every change on the server. */
  const changed = async (focus?: ArtifactFocusRequest): Promise<void> => {
    await act(async () => root.render(<TooltipProvider><ChatCommentsContext.Provider value={COMMENTS}><ArtifactsPanel conversationId="chat" members={["main"]} artifacts={[summary()]} selectedId="p" focus={focus} onSelect={() => undefined} onClose={() => undefined} /></ChatCommentsContext.Provider></TooltipProvider>));
    await settled();
  };
  await changed();
  return {
    changed,
    text: () => host.querySelector('[data-testid="artifact-version-content"] .markdown-text')?.textContent,
    line: () => host.querySelector(".newer-paper-line")?.textContent,
    since: () => host.querySelector(".artifact-text-strip-since")?.textContent,
    marks: () => host.querySelector<HTMLInputElement>('input[aria-label="Show changes"]'),
    window: () => document.querySelector('[role="dialog"] h2')?.textContent,
    press: async (name: string) => {
      // What is pressed as the window comes answers nothing.
      await settled(650);
      const button = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button, .newer-paper-line button')].find(({ textContent }) => textContent === name);
      assert.ok(button, name);
      await act(async () => button.click());
      await settled();
    },
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
    }
  };
}

test("a version stays on screen while the next one is written, and each kind of news is told once", async () => {
  const paper = server();
  const panel = await open(paper);
  paper.texts.push({ id: "d1", author: "main", content: "Second" });
  paper.at.isDraft = true;
  await panel.changed();
  assert.deepEqual([panel.text(), panel.window()], ["First", "A new draft has just been created"]);
  await panel.press("Stay on v1");
  paper.texts[1] = { id: "d2", author: "main", content: "Second, again" };
  await panel.changed();
  assert.deepEqual([panel.text(), panel.window(), panel.line()], ["First", undefined, "A new draft has been createdOpen draft"], "the same Draft goes on");

  paper.at.isDraft = false;
  await panel.changed();
  assert.equal(panel.window(), "v2 has just been published");
  await panel.press("Stay on v1");
  paper.texts.push({ id: "v3", author: "main", content: "Third" });
  await panel.changed();
  assert.deepEqual([panel.text(), panel.window(), panel.line()], ["First", undefined, "v1 is outdatedOpen v3"], "only the number changes");
  await panel.press("Open v3");
  assert.deepEqual([panel.text(), panel.line()], ["Third", undefined]);
  paper.texts.push({ id: "v4", author: "main", content: "Fourth" });
  await panel.changed();
  assert.deepEqual([panel.text(), panel.window()], ["Third", "v4 has just been published"], "told anew of the one she opened");
  await panel.close();
});

test("what comes out while her window is not on her screen asks nothing: it is there when she is back, and over a version she stayed on is the line", async () => {
  const paper = server();
  const panel = await open(paper);
  const comesAway = async (id: string, isDraft: boolean): Promise<void> => {
    await turn("hidden");
    paper.texts.splice(paper.texts.length - (paper.at.isDraft ? 1 : 0), 1, { id, author: "main", content: id });
    paper.at.isDraft = isDraft;
    await panel.changed();
    await turn("visible");
  };
  try {
    await comesAway("d2", true);
    assert.deepEqual([panel.text(), panel.window(), panel.line()], ["d2", undefined, undefined]);
    await comesAway("v2", false);
    paper.texts.push({ id: "d3", author: "main", content: "d3" });
    paper.at.isDraft = true;
    await panel.changed();
    assert.deepEqual([panel.text(), panel.window()], ["v2", "A new draft has just been created"], "she reads again");
    await panel.press("Stay on v2");
    await comesAway("v3", false);
    assert.deepEqual([panel.text(), panel.window(), panel.line()], ["v2", undefined, "v2 is outdatedOpen v3"]);
  } finally {
    await turn("visible");
    await panel.close();
  }
});

test("the next version is compared with the one she stayed on, also beside a Draft after it, and only her press moves Show changes", async () => {
  const paper = server();
  const panel = await open(paper);
  // A press on her comment in the list above the composer: the version it is on stays as any other.
  await panel.changed({ artifactId: "p", seq: 1, place: { version: 1, at: "comment" } });
  paper.texts.push({ id: "v2", author: "main", content: "Second" }, { id: "d3", author: "main", content: "Third" });
  paper.at.isDraft = true;
  await panel.changed();
  assert.deepEqual([panel.text(), panel.window()], ["First", "v2 has just been published"]);
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await settled();
  assert.equal(panel.window(), "v2 has just been published", "not seen yet");
  await panel.press("Open v2");
  assert.deepEqual([panel.since()?.includes("since"), panel.line()], [true, "A new draft has been createdOpen draft"]);

  await panel.press("Open draft");
  assert.equal(panel.marks()!.checked, false, "never pressed in this paper");
  // The same number, another text: first as v2 was, where she can still switch it off.
  for (const [isOn, content, since] of [[true, "Second", "No changes since"], [false, "Third, again", "1 change since"]] as const) {
    await act(async () => panel.marks()!.click());
    paper.texts[2] = { id: content, author: "main", content };
    await panel.changed();
    assert.deepEqual([panel.text(), panel.marks()!.checked, panel.since()?.startsWith(since)], [content, isOn, true]);
  }
  await panel.close();
});

test("the Draft the User began herself takes the place of the version", async () => {
  const paper = server();
  const panel = await open(paper);
  paper.texts.push({ id: "d1", author: "user", content: "Hers" });
  paper.at.isDraft = true;
  await panel.changed();
  assert.deepEqual([panel.text(), panel.window()], ["Hers", undefined]);
  await panel.close();
});

test("a change of the Draft she has open waits for her answer, with what is wrong", async () => {
  const paper = server();
  paper.at.isDraft = true;
  paper.at.change = { id: "c", by: "main", at: NOW, from: "v1", to: "changed" };
  let inWindows!: (told: PapersInWindows) => void;
  Object.assign(window.consensus, { onPapersInWindows: (hear: typeof inWindows) => { inWindows = hear; } });
  hearPapersInWindows();
  const panel = await open(paper);
  assert.deepEqual([panel.text(), panel.window()], ["First", "This paper has changed"]);
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await panel.press("Decline");
  assert.equal(paper.at.decided.length, 0, "she may say what is wrong first");
  const field = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, " Too short ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => inWindows({ papers: ["p"], onScreen: ["p"] }));
  assert.equal(document.querySelector("textarea"), field, "she looks at it in the window of papers meanwhile");
  await panel.press("Decline");
  assert.deepEqual(paper.at.decided.map(({ accept, words }) => [accept, words]), [[false, "Too short"]]);
  assert.equal(panel.window(), undefined);
  paper.at.change = { id: "next", by: "main", at: NOW, from: "v1", to: "changed" };
  await panel.changed();
  assert.equal(panel.window(), undefined, "the next one is asked there alone");
  await act(async () => inWindows({ papers: [], onScreen: [] }));
  assert.equal(panel.window(), "This paper has changed");
  await panel.close();
});

const on = (quote: string, more = {}) => ({ kind: "artifact" as const, artifactId: "p", name: "Plan", version: 1, passage: { from: 0, to: quote.length, quote, before: "", after: "" }, ...more });
const draft = (id: string, place: CommentDraft["place"], more: Partial<CommentDraft> = {}): CommentDraft => ({ id, text: "Hm", createdAt: NOW, place, ...more });

test("only what she writes on words or a question that are gone goes to the composer", () => {
  const day = { kind: "decision" as const, artifactId: "p", name: "Plan", version: 1, decisionId: "day", question: "Which day?" };
  const drafts = [
    draft("stays", on("Bring")), draft("gone", on("a laptop")), draft("waits", on("a laptop"), { editing: "batch" }), draft("own", day), draft("other", { ...day, artifactId: "q" }), draft("earlier", on("a laptop"), { isOnEarlier: true }), draft("back", on("Bring"), { isOnEarlier: true })
  ];
  const sorted = (beside?: TextBeside) => {
    const { gone, back } = draftsByWords(drafts, { summary: { id: "p" }, version: { content: "Bring a pen" } } as PublishedArtifactReadResult, beside);
    return [gone.map(({ draft: { id }, words }) => `${id}: ${words}`), back];
  };
  assert.deepEqual(sorted(), [["gone: a laptop", "own: Which day?"], ["back"]]);
  assert.deepEqual(sorted({ id: "version:1", content: "Bring a laptop", rows: [] }), [["own: Which day?"], ["back"]], "on screen in the version beside");
});

const [COMMENTS_KEPT, TEXT_KEPT] = [draftKey("comments", "files:chat"), draftKey("text", "chat:chat")];
const write = (drafts: CommentDraft[], text = "") => {
  setStoredDraft<readonly CommentDraft[]>(COMMENTS_KEPT, drafts, [], isEmptyDraftList);
  setStoredDraft(TEXT_KEPT, text, "", isEmptyDraftText);
};
const pictures = (composer: string, ...all: PendingChatImage[]) => setStoredDraft(draftKey("images", composer), all, [], isEmptyDraftList);
const left = () => storedDraft<readonly CommentDraft[]>(COMMENTS_KEPT, []).map(({ id }) => id);
const picture = { id: "room", kind: "image", filename: "room.png", mimeType: "image/png", sizeBytes: 3, status: "ready", dataBase64: "AAAA" } satisfies PendingChatImage;

test("words taken out while the paper is not on her screen: what she was writing is in the composer once she is back, whole, and with its pictures", async () => {
  const paper = server();
  paper.at.isDraft = true;
  write([draft("gone", on("First"), { text: "Why first? " }), draft("blank", on("First"), { text: "" }), draft("reading", on("First"))], "Hello\n");
  pictures("comment:chat:gone", picture);
  pictures("comment:chat:reading", { ...picture, status: "loading", dataBase64: undefined });
  const before = await open(paper);
  assert.deepEqual(left(), ["gone", "blank", "reading"]);
  await before.close();
  paper.texts[0] = { id: "d2", author: "main", content: "Second" };
  const after = await open(paper);
  assert.deepEqual([after.text(), left(), storedDraft(TEXT_KEPT, "")], ["Second", ["reading"], "Hello\n\n> First\n\nWhy first?"], "one whose picture is still read stays");
  const held = () => storedDraft<PendingChatImage[]>(draftKey("images", "chat:chat"), []).map(({ id }) => id);
  assert.deepEqual(held(), ["room"]);
  pictures("comment:chat:reading", { ...picture, id: "hall" });
  await settled(600);
  assert.deepEqual([left(), held()], [[], ["room", "hall"]], "until it is whole");
  await after.close();
});

test("what she writes on words she took out herself, or on an earlier text, stays in the paper whatever a member changes next", async () => {
  const paper = server();
  paper.at.isDraft = true;
  write([draft("hers", on("First"))]);
  const panel = await open(paper);
  for (const [id, author] of [["d2", "user"], ["d3", "main"]] as const) {
    paper.texts[0] = { id, author, content: id };
    await panel.changed();
    assert.deepEqual([panel.text(), left(), storedDraft(TEXT_KEPT, "")], [id, ["hers"], ""]);
  }
  await panel.close();
});
