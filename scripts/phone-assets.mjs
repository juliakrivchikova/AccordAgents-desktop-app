import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rendererAssets = path.join(repoRoot, "src/renderer/assets");

/**
 * The pictures the phone app shows by address, into `assets/` of a build:
 * the app's mark, the providers' logos and every built-in avatar. Their
 * addresses stay the same from build to build: a page open since before an
 * update still asks for them.
 */
export async function copyPhoneAssets(target) {
  const assetTarget = path.join(target, "assets");
  const providerTarget = path.join(assetTarget, "providers");
  const avatarTarget = path.join(assetTarget, "avatars");
  await mkdir(providerTarget, { recursive: true });
  await mkdir(avatarTarget, { recursive: true });
  await cp(path.join(rendererAssets, "accordagents-mark.png"), path.join(assetTarget, "accordagents-mark.png"));
  // The providers' logo tiles the sessions view marks members with (the
  // desktop's ProviderIcon pictures; Codex's mark is drawn inline).
  await cp(path.join(rendererAssets, "claude-avatar.png"), path.join(providerTarget, "claude.png"));
  await cp(path.join(rendererAssets, "antigravity-logo.png"), path.join(providerTarget, "antigravity.png"));
  await cp(path.join(rendererAssets, "grok-logo.png"), path.join(providerTarget, "grok.png"));
  // Every built-in avatar the desktop can show, copied under its catalog id so
  // the phone resolves `assetId` -> file without a list of its own. The catalog
  // is read from the same module the desktop ships, bundled as ESM in memory:
  // nothing temporary is written into the directory that gets deployed.
  const catalogBundle = await build({ entryPoints: [path.join(repoRoot, "src/shared/chatAvatarCatalog.ts")],
    bundle: true, format: "esm", platform: "neutral", target: "es2022", write: false });
  const { CHAT_AVATAR_CATALOG, chatAvatarAssetFileName } = await import(
    "data:text/javascript;base64," + Buffer.from(catalogBundle.outputFiles[0].text, "utf8").toString("base64")
  );
  for (const entry of CHAT_AVATAR_CATALOG) {
    await cp(path.join(rendererAssets, entry.assetFile), path.join(avatarTarget, chatAvatarAssetFileName(entry)));
  }
}
