import assert from "node:assert/strict";
import test from "node:test";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ArtifactFile, ArtifactReadResult, PublishedArtifactReadResult } from "../../../shared/types";
import { AttachmentPanelContext } from "../files/file-panel-context";
import { ArtifactDetailView } from "./artifact-detail";
import { publishedDetail } from "./artifact-drafts.test-helpers";
import { placedPictures } from "./artifact-revision";
import { usePaperFiles } from "./use-paper-files";

const file = (filename: string, extra: Partial<ArtifactFile> = {}): ArtifactFile => ({
  id: `id-${filename}`, filename, mimeType: filename.endsWith(".png") ? "image/png" : "application/pdf", sizeBytes: 2048,
  storageKey: "attachments/11111111-1111-4111-8111-111111111111.png", createdAt: "2026-12-31T00:00:00.000Z", addedBy: "user", ...extra
});

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
/** A busy computer reads a file as late as it likes. */
async function until(isDone: () => boolean): Promise<void> {
  for (let tries = 0; !isDone(); tries += 1) {
    assert.ok(tries < 1_000, `never came: ${isDone}`);
    await flush();
  }
}

/** The paper in the panel, over a stand-in for the app: what is in the paper there, and what was asked of it. */
async function mount(content: string, files: ArtifactFile[], mode: "view" | "revise" = "revise") {
  const app = { files, asked: [] as string[], opened: [] as unknown[], saved: [] as Array<[string, string | undefined]>, isSaveRefused: false, isAdding: false, add: undefined as Promise<void> | undefined };
  Object.assign(window, { consensus: {
    addArtifactFile: async ({ file: { filename } }: { file: { filename: string } }) => {
      app.isAdding = app.add !== undefined;
      await app.add;
      const added = file(filename);
      app.files = [...app.files, added];
      app.asked.push(`add ${filename}`);
      return { ok: true, value: { artifactId: "paper", file: added } };
    },
    removeArtifactFile: async ({ fileId }: { fileId: string }) => {
      app.files = app.files.filter(({ id }) => id !== fileId);
      app.asked.push(`remove ${fileId.slice(3)}`);
      return { ok: true };
    },
    saveArtifactFile: async ({ attachmentId }: { attachmentId: string }) => { app.asked.push(`download ${attachmentId.slice(3)}`); },
    chatImagePreviewUrl: async ({ attachmentId }: { attachmentId: string }) => `preview:${attachmentId}`
  } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const noop = (): void => undefined;
  const Panel = (): JSX.Element => {
    const [detail, setDetail] = useState<ArtifactReadResult | undefined>({ ...publishedDetail("paper", "Plan", content, false), files });
    const [shown, setShown] = useState(mode);
    const paper = usePaperFiles({ conversationId: "chat-1", detail, clearTransient: noop, setDetail, setError: noop });
    return (
      <ArtifactDetailView
        detail={detail as PublishedArtifactReadResult} drafts={[]} mode={shown} busy={false} canEdit canSign={false} alreadySigned={false} reviseBase={1} showDiff={false} files={paper}
        onStartRevise={noop} onCancelForm={() => setShown("view")} onSign={noop} onShowVersion={noop} onShowDiffChange={noop} onRetryDrafts={noop}
        onSubmitRevise={async (text, note) => {
          if (app.isSaveRefused) return false;
          app.saved.push([text, note]);
          setShown("view");
          return true;
        }}
      />
    );
  };
  await act(async () => {
    root.render(
      <TooltipProvider><AttachmentPanelContext.Provider value={{ requestOpenAttachment: (request: unknown) => { app.opened.push(request); } } as never}><Panel /></AttachmentPanelContext.Provider></TooltipProvider>
    );
  });
  await flush();
  const press = async (label: string) => {
    await act(async () => { host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click(); });
    await flush();
  };
  /** The User picks files in the system's window: the pictures' own button, or the one of the list. */
  const pick = async (kind: "picture" | "file", ...names: string[]) => {
    const input = host.querySelector<HTMLInputElement>(kind === "picture" ? "input[type=file][accept]" : "input[type=file]:not([accept])")!;
    Object.defineProperty(input, "files", { configurable: true, value: names.map((name) => new window.File(["x"], name)) });
    const { length } = app.asked;
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    if (!app.add) await until(() => app.asked.length === length + names.length);
    await flush();
  };
  const listed = () => [...host.querySelectorAll(".paper-file")].map((row) => row.querySelector(".paper-file-name")!.textContent);
  const field = () => host.querySelector("textarea")!;
  return { app, host, press, pick, listed, field, unmount: () => act(async () => { root.unmount(); host.remove(); }) };
}

test("a picture stands in the text by its name; the other files are listed under it, opened and downloaded there", async () => {
  const { app, host, press, listed, unmount } = await mount("See ![The menu](menu.png) and ![x](gone.png)", [file("menu.png", { width: 400, height: 200 }), file("plan.pdf"), file("old.png", { inText: true })], "view");
  assert.equal(host.querySelector("img")?.getAttribute("src"), "preview:id-menu.png");
  assert.equal(host.querySelector("img")?.alt, "The menu");
  assert.equal(host.querySelector(".paper-picture-missing")?.textContent, " gone.png not in this paper");
  assert.deepEqual(listed(), ["plan.pdf"], "a picture an older version shows is no attachment");
  await press("Open The menu");
  await act(async () => { host.querySelector<HTMLElement>("button.paper-file-name")!.click(); });
  assert.deepEqual(app.opened.map((request) => (request as { filename: string; kind: string }).kind), ["image", "file"]);
  await press("Download plan.pdf");
  assert.deepEqual(app.asked, ["download plan.pdf"]);
  await unmount();
});

test("a picture that did not load says so, and a press tries again", async () => {
  const { host, press, unmount } = await mount("![The menu](menu.png)", [file("menu.png")], "view");
  await act(async () => { host.querySelector("img")!.dispatchEvent(new Event("error")); });
  assert.match(host.textContent!, /Could not load The menu/);
  await press("Load The menu again");
  assert.ok(host.querySelector("img"));
  await unmount();
});

test("pictures added while writing go where the caret is, and into the paper for good once the text is saved", async () => {
  const { app, press, pick, field, listed, unmount } = await mount("One\n\nTwo", []);
  await act(async () => { field().focus(); field().setSelectionRange(3, 3); });
  await pick("picture", "a.png", "b.png");
  assert.equal(field().value, "One\n\n![a](a.png)\n\n![b](b.png)\n\nTwo");
  assert.deepEqual(listed(), [], "they stand in the text");
  app.isSaveRefused = true;
  await press("Save as v2");
  assert.equal(app.asked.length, 2, "a save that was refused gives nothing up");
  app.isSaveRefused = false;
  await press("Save as v2");
  assert.deepEqual(app.saved, [["One\n\n![a](a.png)\n\n![b](b.png)\n\nTwo", undefined]]);
  await unmount();
  assert.deepEqual(app.files.map(({ filename }) => filename), ["a.png", "b.png"]);
});

test("an edit given up takes its files with it, one still going up too, and gives back what it took out", async () => {
  const { app, press, pick, listed, unmount } = await mount("Text", [file("plan.pdf")]);
  await press("Remove plan.pdf");
  assert.deepEqual([listed(), app.asked], [[], []], "nothing leaves the paper before Save");
  await pick("file", "a.pdf");
  let arrive = (): void => undefined;
  app.add = new Promise((resolve) => { arrive = resolve; });
  await pick("file", "slow.pdf", "never-sent.pdf");
  await until(() => app.isAdding);
  await press("Cancel editing");
  arrive();
  await until(() => app.asked.length === 4);
  await flush();
  assert.deepEqual(app.asked, ["add a.pdf", "remove a.pdf", "add slow.pdf", "remove slow.pdf"]);
  assert.deepEqual([listed(), app.files.map(({ filename }) => filename)], [["plan.pdf"], ["plan.pdf"]]);
  await unmount();
});

test("an edit of the files alone is saved without a new version", async () => {
  const { app, press, pick, listed, unmount } = await mount("Text", [file("plan.pdf")]);
  await pick("file", "a.pdf");
  await press("Remove plan.pdf");
  await press("Save as v2");
  assert.deepEqual([app.saved, listed()], [[], ["a.pdf"]]);
  await unmount();
  assert.deepEqual(app.asked, ["add a.pdf", "remove plan.pdf"]);
});

test("a picture gets a paragraph of its own but within a line", () => {
  const at = (text: string): string => {
    const caret = text.indexOf("|");
    const [before, after] = [text.slice(0, caret), text.slice(caret + 1)];
    return `${before}${placedPictures(before + after, caret, caret, "P")}${after}`;
  };
  assert.deepEqual(["|", "One|", "One\n|", "One\n\n|\n\nTwo", "|One", "One |two"].map(at), ["P", "One\n\nP", "One\n\nP", "One\n\nP\n\nTwo", "P\n\nOne", "One Ptwo"]);
});
