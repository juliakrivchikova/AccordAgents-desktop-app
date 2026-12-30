import { mkdir } from "node:fs/promises";
import path from "node:path";

import { build } from "esbuild";

import { rawText } from "./raw-text-plugin.mjs";

const outdir = path.join(process.cwd(), "dist", "renderer-tests-new-chat");
await mkdir(outdir, { recursive: true });
await build({
  entryPoints: {
    "participant-run-location.test": path.join(process.cwd(), "src/renderer/components/chat/participant-run-location.test.tsx"),
    "new-chat-screen.test": path.join(process.cwd(), "src/renderer/components/chat/new-chat-screen.test.tsx"),
    "new-chat-screen.controls.test": path.join(process.cwd(), "src/renderer/components/chat/new-chat-screen.controls.test.tsx"),
    "use-chat-actions.test": path.join(process.cwd(), "src/renderer/app/use-chat-actions.test.tsx"),
    "use-chat-actions.defaults.test": path.join(process.cwd(), "src/renderer/app/use-chat-actions.defaults.test.tsx"),
    "use-chat-actions.refusal.test": path.join(process.cwd(), "src/renderer/app/use-chat-actions.refusal.test.tsx"),
    "use-chat-actions.send.test": path.join(process.cwd(), "src/renderer/app/use-chat-actions.send.test.tsx"),
    "use-chat-actions-member-send.test": path.join(process.cwd(), "src/renderer/app/use-chat-actions-member-send.test.tsx"),
    "new-chat-accord-start.test": path.join(process.cwd(), "src/renderer/app/new-chat-accord-start.test.tsx"),
    "chat-message-drafts.test": path.join(process.cwd(), "src/renderer/app/chat-message-drafts.test.tsx"),
    "use-chat-composer-suggestions.test": path.join(process.cwd(), "src/renderer/components/chat/use-chat-composer-suggestions.test.tsx"),
    "chat-active-run-popover.test": path.join(process.cwd(), "src/renderer/components/chat/chat-active-run-popover.test.tsx")
  },
  outdir,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  jsx: "automatic",
  plugins: [rawText],
  loader: {
    ".png": "dataurl",
    ".jpg": "dataurl",
    ".jpeg": "dataurl",
    ".webp": "dataurl"
  },
  define: {
    "import.meta.env": JSON.stringify({ DEV: false, VITE_ACCORD_AGENTS_SHOW_SYSTEM_MESSAGES: "0" })
  },
  logLevel: "warning"
});
