import assert from "node:assert/strict";
import test from "node:test";
import { freeFileName, isArtifactFile, listedFiles, missingPictures, paperFileNamed, pictureMarkdown, picturesIn, withPicturesOf } from "./paperFiles";
import type { ArtifactFile } from "./types/artifacts";

const file = (filename: string, mimeType = "image/png"): ArtifactFile => ({
  id: Buffer.from(filename).toString("hex"), filename, mimeType, sizeBytes: 1, storageKey: "attachments/11111111-1111-4111-8111-111111111111.png", createdAt: "2026-12-31T00:00:00.000Z", addedBy: "user"
});
const names = (files: ArtifactFile[]): string[] => files.map(({ filename }) => filename);

test("a text's pictures are found wherever they stand, and nowhere else", () => {
  const text = [
    "# Head ![one](one.png)", "", "Words **bold ![two](<two (2).png>)**", "", "- item ![three](three.png)", "  - deeper ![four](four.png)", "",
    "> quoted ![five](five.png)", "", "| a | b |", "| - | - |", "| ![six](six.png) | ![one again](one.png) |", "",
    "`![code](code.png)`", "", "```", "![block](block.png)", "```", "", "![web](https://example.com/web.png) ![data](data:image/png;base64,AA) [link](link.png)"
  ].join("\n");
  assert.deepEqual(picturesIn(text), ["one.png", "two (2).png", "three.png", "four.png", "five.png", "six.png"]);
  const question = "```decision\nid: a\nquestion: Q?\noption: A | ![a](option a.png)\noption: B\n```";
  assert.deepEqual(picturesIn(`${question}\n\n![one](one.png)`), ["option a.png", "one.png"]);
  assert.deepEqual(missingPictures(question, []), ["option a.png"], "as any picture of the text it is waited for");
});

test("a text names a file as it is written, as an address or as a path", () => {
  const files = [file("Меню чата.png"), file("cafe\u0301 100%.png"), file("notes.txt", "text/plain")];
  for (const [written, found] of [
    ["Меню чата.png", 0], ["Меню  чата.png", 0], ["%D0%9C%D0%B5%D0%BD%D1%8E%20%D1%87%D0%B0%D1%82%D0%B0.png", 0], ["shots/Меню чата.png", 0], ["C:\\shots\\Меню чата.png", 0],
    ["caf\u00e9 100%.png", 1], ["меню чата.png", undefined], ["", undefined]
  ] as const) assert.equal(paperFileNamed(files, written), found === undefined ? undefined : files[found], written);
  assert.deepEqual(missingPictures("![a](notes.txt) ![b](Меню чата.png) ![c](gone.png)", files), ["notes.txt", "gone.png"], "a file that is no picture is not shown as one");
});

test("no file takes the name of another one of the paper", () => {
  const files = [file("a.png"), file("a 2.png"), file("LICENSE"), file(".env")];
  assert.equal(freeFileName("b.png", files), "b.png");
  assert.equal(freeFileName("A.png", files), "A 3.png");
  assert.equal(freeFileName("LICENSE", files), "LICENSE 2");
  assert.equal(freeFileName(" a\u00a0 b.png ", files), "a b.png");
});

test("the markdown of a picture reads back as that picture", () => {
  for (const name of ["Меню чата.png", "a (1).png", "a) b.png", "100% [x].png", "a_b_c.png", "no extension", "a <b> c.png", "a*b*.png", "back\\slash.png"]) {
    assert.deepEqual(picturesIn(`Before ${pictureMarkdown(name)} after`), [name], pictureMarkdown(name));
  }
});

test("a picture a version showed is never listed under the text again", () => {
  const files = withPicturesOf("![a](a.png)", [file("a.png"), file("b.png"), file("c.pdf", "application/pdf")]);
  assert.deepEqual(files.map(({ inText }) => inText), [true, undefined, undefined]);
  assert.deepEqual(names(listedFiles("No pictures.", files)), ["b.png", "c.pdf"]);
  // One an edit has just named, before it is saved.
  assert.deepEqual(names(listedFiles("![b](b.png)", files)), ["c.pdf"]);
});

test("a file's record is taken only whole", () => {
  assert.ok(isArtifactFile({ ...file("a.png"), width: 2, height: 3, inText: true }));
  for (const wrong of [{ storageKey: "../../secret" }, { id: "../x" }, { filename: "" }, { sizeBytes: -1 }, { width: 0 }, { addedBy: undefined }, { hubBlob: { blobHash: "x" } }, { inText: false }]) {
    assert.equal(isArtifactFile({ ...file("a.png"), ...wrong }), false, JSON.stringify(wrong));
  }
});
