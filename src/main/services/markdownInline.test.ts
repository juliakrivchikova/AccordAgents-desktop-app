import assert from "node:assert/strict";
import test from "node:test";
import {
  parseInlineCodeFileLinkTarget,
  parseMarkdownInline,
  type MarkdownInlineNode
} from "../../shared/markdownInline";

function externalLinks(nodes: MarkdownInlineNode[]): Array<{ url: string; label: string }> {
  return nodes.flatMap((node): Array<{ url: string; label: string }> => {
    if (node.type === "externalLink") {
      return [{ url: node.url, label: node.label }];
    }
    if (node.type === "strong") {
      return externalLinks(node.children);
    }
    return [];
  });
}

function fileLinks(nodes: MarkdownInlineNode[]): Array<{ path: string; label: string; line?: number; column?: number }> {
  return nodes.flatMap((node): Array<{ path: string; label: string; line?: number; column?: number }> => {
    if (node.type === "fileLink") {
      const link: { path: string; label: string; line?: number; column?: number } = {
        path: node.path,
        label: node.label
      };
      if (node.line !== undefined) {
        link.line = node.line;
      }
      if (node.column !== undefined) {
        link.column = node.column;
      }
      return [link];
    }
    if (node.type === "strong") {
      return fileLinks(node.children);
    }
    return [];
  });
}

function messageLinks(nodes: MarkdownInlineNode[]): Array<{ messageId: string; label?: string }> {
  return nodes.flatMap((node): Array<{ messageId: string; label?: string }> => {
    if (node.type === "messageLink") {
      const link: { messageId: string; label?: string } = { messageId: node.messageId };
      if (node.label !== undefined) {
        link.label = node.label;
      }
      return [link];
    }
    if (node.type === "strong") {
      return messageLinks(node.children);
    }
    return [];
  });
}

function commands(nodes: MarkdownInlineNode[]): string[] {
  return nodes.flatMap((node): string[] => {
    if (node.type === "command") {
      return [node.command];
    }
    if (node.type === "strong") {
      return commands(node.children);
    }
    return [];
  });
}

test("parseMarkdownInline links bare URLs and trims trailing punctuation", () => {
  const nodes = parseMarkdownInline("Visit https://example.com.");
  assert.deepEqual(externalLinks(nodes), [{ url: "https://example.com", label: "https://example.com" }]);
  assert.deepEqual(nodes[nodes.length - 1], { type: "text", text: "." });
});

test("parseMarkdownInline links markdown external URLs", () => {
  const nodes = parseMarkdownInline("Read [Example](https://example.com/docs).");
  assert.deepEqual(externalLinks(nodes), [{ url: "https://example.com/docs", label: "Example" }]);
});

test("parseMarkdownInline keeps message links out of external link parsing", () => {
  const nodes = parseMarkdownInline("See [the message](#msg:abc123).");
  assert.equal(externalLinks(nodes).length, 0);
  assert.deepEqual(nodes[1], { type: "messageLink", messageId: "abc123", label: "the message" });
});

test("parseMarkdownInline links non-hex message ids", () => {
  const nodes = parseMarkdownInline("See [the message](#msg:message-2) and #msg:request-message.");
  assert.deepEqual(messageLinks(nodes), [
    { messageId: "message-2", label: "the message" },
    { messageId: "request-message" }
  ]);
  assert.deepEqual(nodes[nodes.length - 1], { type: "text", text: "." });
});

test("parseMarkdownInline finds URLs after bold and code tokens", () => {
  const nodes = parseMarkdownInline("**bold** https://one.example `https://skip.example` https://two.example");
  assert.deepEqual(externalLinks(nodes), [
    { url: "https://one.example", label: "https://one.example" },
    { url: "https://two.example", label: "https://two.example" }
  ]);
});

test("parseMarkdownInline does not link URLs inside inline code", () => {
  const nodes = parseMarkdownInline("`https://example.com`");
  assert.equal(externalLinks(nodes).length, 0);
  assert.deepEqual(nodes, [{ type: "code", text: "https://example.com" }]);
});

test("parseMarkdownInline trims angle-bracket autolink suffixes", () => {
  const nodes = parseMarkdownInline("<https://example.com>");
  assert.deepEqual(externalLinks(nodes), [{ url: "https://example.com", label: "https://example.com" }]);
  assert.deepEqual(nodes[0], { type: "text", text: "<" });
  assert.deepEqual(nodes[nodes.length - 1], { type: "text", text: ">" });
});

test("parseMarkdownInline links markdown absolute file paths", () => {
  const nodes = parseMarkdownInline("[types.ts](/Users/dev/projects/AccordAgents/src/shared/types.ts): added contracts.");
  assert.deepEqual(fileLinks(nodes), [{
    path: "/Users/dev/projects/AccordAgents/src/shared/types.ts",
    label: "types.ts"
  }]);
  assert.deepEqual(nodes[nodes.length - 1], { type: "text", text: ": added contracts." });
});

test("parseMarkdownInline decodes file:// URLs with spaces, #L fragments, Windows drives, and rejects remote hosts", () => {
  assert.deepEqual(
    fileLinks(parseMarkdownInline("[kit.md](file:///Users/dev/.gemini/brain/kit.md)")),
    [{ path: "/Users/dev/.gemini/brain/kit.md", label: "kit.md" }]
  );
  assert.deepEqual(
    fileLinks(parseMarkdownInline("[Landing.astro](file:///Users/dev/My%20App/Landing.astro#L39-L60)")),
    [{ path: "/Users/dev/My App/Landing.astro", label: "Landing.astro", line: 39 }]
  );
  assert.deepEqual(
    fileLinks(parseMarkdownInline("[win.ts](file:///C:/Users/dev/win.ts#L12C4)")),
    [{ path: "C:/Users/dev/win.ts", label: "win.ts", line: 12, column: 4 }]
  );
  assert.deepEqual(
    fileLinks(parseMarkdownInline("[local.md](file://localhost/Users/dev/local.md)")),
    [{ path: "/Users/dev/local.md", label: "local.md" }]
  );
  assert.deepEqual(
    fileLinks(parseMarkdownInline("[remote.md](file://other-host/share/remote.md)")),
    []
  );
});

test("parseMarkdownInline links relative file paths with line and column", () => {
  const nodes = parseMarkdownInline("See [main.ts](src/main/main.ts:12:4).");
  assert.deepEqual(fileLinks(nodes), [{
    path: "src/main/main.ts",
    label: "main.ts",
    line: 12,
    column: 4
  }]);
});

test("parseMarkdownInline supports angle-bracket file targets with spaces", () => {
  const nodes = parseMarkdownInline("Open [file](<src/main/file with spaces.ts:3>).");
  assert.deepEqual(fileLinks(nodes), [{
    path: "src/main/file with spaces.ts",
    label: "file",
    line: 3
  }]);
});

test("parseMarkdownInline does not treat anchors, URLs, mailto, or plain words as file links", () => {
  const nodes = parseMarkdownInline("[anchor](#section) [site](https://example.com) [mail](mailto:a@example.com) [plain](word)");
  assert.equal(fileLinks(nodes).length, 0);
  assert.deepEqual(externalLinks(nodes), [{ url: "https://example.com", label: "site" }]);
});

test("parseInlineCodeFileLinkTarget accepts strict source-like paths", () => {
  assert.deepEqual(
    parseInlineCodeFileLinkTarget("src/renderer/components/settings/general-settings-section.tsx"),
    { path: "src/renderer/components/settings/general-settings-section.tsx" }
  );
  assert.deepEqual(
    parseInlineCodeFileLinkTarget("src/shared/types.ts:120:4"),
    { path: "src/shared/types.ts", line: 120, column: 4 }
  );
  assert.deepEqual(
    parseInlineCodeFileLinkTarget("app/[id]/page.tsx"),
    { path: "app/[id]/page.tsx" }
  );
  assert.deepEqual(
    parseInlineCodeFileLinkTarget("src/routes/[slug]/+page.svelte"),
    { path: "src/routes/[slug]/+page.svelte" }
  );
});

test("a file named the way Windows writes it is a link: with backslashes, a drive, a line", () => {
  const link = (target: string) => parseMarkdownInline(`[a](${target})`)[0];
  assert.deepEqual(link("C:\\app\\src\\a.ts:12"), { type: "fileLink", label: "a", path: "C:/app/src/a.ts", line: 12 });
  assert.deepEqual(link("/C:/app/src/a.ts"), { type: "fileLink", label: "a", path: "C:/app/src/a.ts" });
  assert.deepEqual(link("<C:\\My app\\a.ts>"), { type: "fileLink", label: "a", path: "C:/My app/a.ts" });
  assert.deepEqual(parseInlineCodeFileLinkTarget("src\\math.js:3:1"), { path: "src/math.js", line: 3, column: 1 });
  for (const [windows, path] of [["C:\\my\\b+tree\\d\\a.ts", "C:/my/b+tree/d/a.ts"], ["app\\(tabs)\\[id]\\_layout.tsx", "app/(tabs)/[id]/_layout.tsx"], ["app\\.storybook\\main.ts", "app/.storybook/main.ts"],
    [".\\.prettierrc.json", "./.prettierrc.json"], ["..\\src/utils.ts", "../src/utils.ts"], [".\\packages\\ui\\.eslintrc.json", "./packages/ui/.eslintrc.json"]]) {
    assert.equal(parseInlineCodeFileLinkTarget(windows!)?.path, path);
  }
  // Text with a backslash that names no file: a pattern, an escape, a share.
  for (const other of ["\\d+\\.js", ".\\d+\\.ts", ".\\w+.ts", "page-\\d+.ts", "test-\\d.ts", "src/file-\\d.ts", "file\\.spec.ts", "index\\.test\\.js", "a\\(1\\).ts", "src/foo\\_bar.ts", "src\\*.ts", "\\\\server\\share\\a.ts", "a\\\\b.ts"]) {
    assert.equal(parseInlineCodeFileLinkTarget(other), undefined, other);
    assert.notEqual(link(other)?.type, "fileLink", other);
  }
});

test("parseInlineCodeFileLinkTarget rejects illustrative launcher tokens and broad paths", () => {
  assert.equal(parseInlineCodeFileLinkTarget("idea.sh"), undefined);
  assert.equal(parseInlineCodeFileLinkTarget("/opt/idea*/bin/idea.sh"), undefined);
  assert.equal(parseInlineCodeFileLinkTarget("/Applications/IntelliJ IDEA.app"), undefined);
  assert.equal(parseInlineCodeFileLinkTarget("C:\\Program Files\\JetBrains\\idea64.exe"), undefined);
  assert.equal(parseInlineCodeFileLinkTarget("~/.local/share/JetBrains/Toolbox/scripts"), undefined);
  assert.equal(parseInlineCodeFileLinkTarget("package.json"), undefined);
});

test("parseMarkdownInline keeps inline code as code for renderer-side linkification", () => {
  const nodes = parseMarkdownInline("Open `src/renderer/components/settings/general-settings-section.tsx`.");
  assert.deepEqual(nodes, [
    { type: "text", text: "Open " },
    { type: "code", text: "src/renderer/components/settings/general-settings-section.tsx" },
    { type: "text", text: "." }
  ]);
});

test("parseMarkdownInline recognizes /goal only when message metadata enables it", () => {
  assert.deepEqual(commands(parseMarkdownInline("@drew finish it /goal")), []);
  assert.deepEqual(commands(parseMarkdownInline("@drew finish it /goal", { recognizedCommand: "goal" })), ["goal"]);
  assert.deepEqual(commands(parseMarkdownInline("**/goal** finish it", { recognizedCommand: "goal" })), ["goal"]);
  assert.deepEqual(commands(parseMarkdownInline("Use `/goal` as text", { recognizedCommand: "goal" })), []);
  assert.deepEqual(commands(parseMarkdownInline("/goalkeeper is not a command", { recognizedCommand: "goal" })), []);
  assert.deepEqual(commands(parseMarkdownInline("/Goal is not the native command", { recognizedCommand: "goal" })), []);
});
