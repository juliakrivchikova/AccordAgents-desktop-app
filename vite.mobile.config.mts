import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

/** The page of the phone app; scripts/build-phone.mjs builds it together with the push worker. */
export default defineConfig({
  root: path.resolve(__dirname, "src/mobile/page"),
  base: "./",
  publicDir: false,
  // Tailwind looks for class names from `root` down: the first stylesheet has to name src/mobile's other folders and src/components by `@source`.
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src")
    }
  },
  build: {
    // iOS 16.4 is the first that brings a push to a web app.
    target: ["safari16.4", "chrome120"],
    outDir: path.resolve(__dirname, "dist/phone"),
    emptyOutDir: true,
    cssCodeSplit: false,
    // The site's policy takes a picture from a file or a `data:` address, a font only from a file.
    assetsInlineLimit: 0
  }
});
