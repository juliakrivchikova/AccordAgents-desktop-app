import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { APPEARANCE_STORAGE_KEY, LEGACY_THEME_STORAGE_KEY, type WindowAppearanceSync } from "../../../shared/appearance";
import { ACCENT_SWATCHES, presetFor } from "../../../shared/appearancePresets";
import { ThemeProvider } from "../theme-provider";
import { AppearanceSettingsSection } from "./appearance-settings-section";

assert.ok(
  (globalThis as unknown as { ACCORD_RENDERER_JSDOM?: boolean }).ACCORD_RENDERER_JSDOM,
  "this test needs a DOM installed before its imports"
);

async function mountAppearance() {
  window.localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("style");
  const windowSyncs: WindowAppearanceSync[] = [];
  (globalThis as unknown as { window: { consensus: unknown } }).window.consensus = {
    setWindowAppearance: (sync: WindowAppearanceSync) => { windowSyncs.push(sync); }
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <ThemeProvider>
        <TooltipProvider>
          <AppearanceSettingsSection />
        </TooltipProvider>
      </ThemeProvider>
    );
  });
  return {
    windowSyncs,
    unmount: () => act(async () => { root.unmount(); host.remove(); })
  };
}

function click(testId: string): Promise<void> {
  return act(async () => {
    const el = document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
    assert.ok(el, `expected element [data-testid="${testId}"]`);
    el.click();
  });
}

test("switching mode, contrast, accent swatch, and code preview updates document tokens and Electron sync", async () => {
  const view = await mountAppearance();
  try {
    await click("appearance-mode-dark");
    assert.equal(document.documentElement.classList.contains("dark"), true);
    assert.equal(document.documentElement.dataset.theme, "dark");
    assert.equal(window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY), "dark");

    const revBeforeContrast = document.documentElement.dataset.appearanceRev;
    await click("appearance-contrast-strong");
    assert.equal(document.documentElement.dataset.contrast, "strong");
    assert.notEqual(document.documentElement.dataset.appearanceRev, revBeforeContrast);

    const blueSwatch = ACCENT_SWATCHES.find((swatch) => swatch.id === "blue")!;
    await click("appearance-accent-swatch-blue");
    assert.equal(document.documentElement.style.getPropertyValue("--ui-primary"), blueSwatch.dark);
    assert.ok(document.querySelector('[data-testid="appearance-accent-reset"]'));

    // Clicking the preset's own accent clears the override instead of keeping a redundant reset button.
    const violetSwatch = ACCENT_SWATCHES.find((swatch) => swatch.id === "violet")!;
    await click("appearance-accent-swatch-violet");
    assert.equal(document.querySelector('[data-testid="appearance-accent-reset"]'), null);
    assert.equal(violetSwatch.dark, presetFor("dark", "accord").accent);

    assert.equal(document.querySelector('[data-testid="appearance-code-preview-body"]'), null);
    await click("appearance-code-preview-toggle");
    assert.ok(document.querySelector('[data-testid="appearance-code-preview-body"]'));

    await click("appearance-reset-all");
    assert.equal(document.documentElement.dataset.contrast, "default");
    assert.equal(document.documentElement.style.getPropertyValue("--ui-primary"), "");
    assert.ok(view.windowSyncs.length >= 2);
  } finally {
    await view.unmount();
  }
});

test("legacy storage events from another window never overwrite System mode", async () => {
  const view = await mountAppearance();
  try {
    await click("appearance-mode-system");
    assert.equal(
      (document.querySelector('[data-testid="appearance-mode-system"] input') as HTMLInputElement).checked,
      true
    );

    // Simulate another window (e.g. Tasks Board) writing resolved dark/light to legacy key.
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: LEGACY_THEME_STORAGE_KEY, newValue: "dark" }));
    });
    const stored = JSON.parse(window.localStorage.getItem(APPEARANCE_STORAGE_KEY) || "{}");
    assert.equal(stored.mode, "system");
    assert.equal(
      (document.querySelector('[data-testid="appearance-mode-system"] input') as HTMLInputElement).checked,
      true
    );
  } finally {
    await view.unmount();
  }
});

test("storage events from another window sync preset and custom colors immediately", async () => {
  const view = await mountAppearance();
  try {
    const tokyo = presetFor("dark", "tokyo-night");
    const nextPayload = JSON.stringify({
      mode: "dark",
      contrast: "default",
      font: "system",
      fontSize: 16,
      light: { preset: "accord" },
      dark: { preset: "tokyo-night" }
    });
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, nextPayload);
    const originalSetItem = Storage.prototype.setItem;
    let echoedWrites = 0;
    Storage.prototype.setItem = function (...args) {
      echoedWrites += 1;
      return originalSetItem.apply(this, args);
    };
    try {
      await act(async () => {
        window.dispatchEvent(new StorageEvent("storage", { key: APPEARANCE_STORAGE_KEY, newValue: nextPayload }));
      });
      assert.equal(echoedWrites, 0);
    } finally {
      Storage.prototype.setItem = originalSetItem;
    }
    assert.equal(document.documentElement.classList.contains("dark"), true);
    assert.equal(document.documentElement.dataset.preset, "tokyo-night");
    assert.equal(document.documentElement.style.getPropertyValue("--ui-bg"), tokyo.bg);
    assert.equal(document.documentElement.style.getPropertyValue("--ui-font-delta"), "2px");
  } finally {
    await view.unmount();
  }
});

test("Escape in hex field reverts draft without committing shorthand hex, and low custom contrast warns", async () => {
  const view = await mountAppearance();
  try {
    await click("appearance-mode-light");
    const fgInput = document.querySelector('[data-testid="appearance-fg-hex"]') as HTMLInputElement;
    assert.ok(fgInput);
    const original = fgInput.value;

    // Type shorthand "abc" then press Escape -> must NOT commit the expanded hex color.
    await act(async () => {
      fgInput.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(fgInput, "abc");
      fgInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      fgInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    assert.equal(fgInput.value, original);
    assert.equal(document.querySelector('[data-testid="appearance-fg-reset"]'), null);

    // Setting a near-white foreground on light bg triggers the quiet low-contrast warning.
    const lightPreset = presetFor("light", "tokyo-night");
    await act(async () => {
      fgInput.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(fgInput, lightPreset.bg);
      fgInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      fgInput.blur();
    });
    assert.ok(document.querySelector('[data-testid="appearance-contrast-warning"]'));
  } finally {
    await view.unmount();
  }
});

test("System mode lets the user edit the inactive palette without switching the active theme", async () => {
  const view = await mountAppearance();
  try {
    await click("appearance-mode-system");
    // In jsdom matchMedia defaults to light; switch editor to Dark while window stays light.
    await click("appearance-edit-mode-dark");
    assert.equal(document.documentElement.classList.contains("dark"), false);
    const blueSwatch = ACCENT_SWATCHES.find((swatch) => swatch.id === "blue")!;
    await click("appearance-accent-swatch-blue");
    const stored = JSON.parse(window.localStorage.getItem(APPEARANCE_STORAGE_KEY) || "{}");
    assert.equal(stored.mode, "system");
    assert.equal(stored.dark.accent, blueSwatch.dark);
    assert.equal(stored.light.accent, undefined);
  } finally {
    await view.unmount();
  }
});
