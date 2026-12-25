import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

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
  plugins: [react(), tailwindcss()],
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
