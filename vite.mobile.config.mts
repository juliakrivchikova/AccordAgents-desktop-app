import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";

/** An icon comes in six weights and the app draws three: regular, bold and fill. The other three are left out of the script. */
const UNUSED_WEIGHT = /^  \[\n    "(?:duotone|light|thin)",\n[\s\S]*?\n  \],?\n/gm;
/** An icon asked for in a weight that is left out would be an empty place on the screen. */
const ASKS_FOR_UNUSED_WEIGHT = /\bweight=(?:\{[^}]*)?"(?:duotone|light|thin)"/;

const iconWeights = (): Plugin => ({
  name: "icon-weights",
  enforce: "pre",
  transform(code, id) {
    if (id.endsWith(".tsx") && ASKS_FOR_UNUSED_WEIGHT.test(code)) this.error("This icon weight is left out of the phone app: see iconWeights in vite.mobile.config.mts.");
    if (!id.includes("/@phosphor-icons/react/dist/defs/")) return null;
    if (code.match(UNUSED_WEIGHT)?.length !== 3) this.error("The icons are written in another way now: correct UNUSED_WEIGHT in vite.mobile.config.mts.");
    return { code: code.replace(UNUSED_WEIGHT, ""), map: null };
  }
});

/** The page of the phone app; scripts/build-phone.mjs builds it together with the push worker. */
export default defineConfig({
  root: path.resolve(__dirname, "src/mobile"),
  base: "./",
  // Goes to the site as it is, under its own name: the policy, 404.html (without it a missing file is
  // answered with the app's page), the manifest (its addresses count from its own) and theme.js, which
  // runs before the first picture and so is no module.
  publicDir: "public",
  // Of its own: in the shared one this server and the desktop's would throw out each other's.
  cacheDir: path.resolve(__dirname, "out/vite-phone"),
  plugins: [iconWeights(), react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src")
    }
  },
  build: {
    // iOS 16.4 is the first that brings a push to a web app.
    target: ["safari16.4", "chrome120"],
    outDir: path.resolve(__dirname, "dist/mobile"),
    emptyOutDir: true,
    cssCodeSplit: false,
    // The site's policy takes a picture from a file or a `data:` address, a font only from a file.
    assetsInlineLimit: 0
  }
});
