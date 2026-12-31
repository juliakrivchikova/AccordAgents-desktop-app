import { useEffect, useState } from "react";
import { DesktopIcon, DeviceMobileIcon, DeviceTabletIcon, FrameCornersIcon, MoonIcon, SunIcon, XIcon } from "@phosphor-icons/react";

import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { BROWSER_VIEWPORT_PRESETS, type BrowserColorScheme, type BrowserTabState, type BrowserViewport } from "../../../shared/browser";
import { t, useLocale } from "@/renderer/lib/i18n";
import { IconButton } from "../primitives";
import { browserCommand } from "./browser-commands";

const { mobile: MOBILE, tablet: TABLET } = BROWSER_VIEWPORT_PRESETS;

function isViewport(viewport: BrowserViewport | undefined, preset: BrowserViewport): boolean {
  return viewport?.width === preset.width && viewport.height === preset.height && viewport.mobile === preset.mobile;
}

function sizeLabel({ width, height }: BrowserViewport): string {
  return `${width} × ${height}`;
}

interface ViewportMenuProps {
  conversationId: string;
  tab?: BrowserTabState;
  /** The page's own size now: where a custom size starts from. */
  pageSize: () => { width: number; height: number };
}

/** The size and the color scheme the page is shown in. */
export const ViewportMenu = ({ conversationId, tab, pageSize }: ViewportMenuProps): JSX.Element => {
  useLocale();
  const viewport = tab?.viewport;
  const setViewport = (next?: BrowserViewport): void => void browserCommand(conversationId, { type: "viewport", viewport: next });
  const custom = Boolean(viewport) && !isViewport(viewport, MOBILE) && !isViewport(viewport, TABLET);
  const scheme = (value: BrowserColorScheme): { checked: boolean; onCheckedChange: () => void } => ({
    checked: tab?.colorScheme === value,
    onCheckedChange: () => void browserCommand(conversationId, { type: "color-scheme", colorScheme: tab?.colorScheme === value ? undefined : value })
  });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label={t("Page size and theme")} tooltip={t("Page size and theme")} tooltipSide="top" icon={viewport?.mobile ? DeviceMobileIcon : DesktopIcon} pressed={Boolean(viewport ?? tab?.colorScheme)} disabled={!tab?.url || Boolean(tab.problem)} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuCheckboxItem checked={!viewport} onCheckedChange={() => setViewport()}>
          <DesktopIcon aria-hidden />
          <span>{t("Fit the panel")}</span>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={isViewport(viewport, MOBILE)} onCheckedChange={() => setViewport(MOBILE)}>
          <DeviceMobileIcon aria-hidden />
          <span>{t("Mobile")}</span>
          <DropdownMenuShortcut className="tracking-normal">{sizeLabel(MOBILE)}</DropdownMenuShortcut>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={isViewport(viewport, TABLET)} onCheckedChange={() => setViewport(TABLET)}>
          <DeviceTabletIcon aria-hidden />
          <span>{t("Tablet")}</span>
          <DropdownMenuShortcut className="tracking-normal">{sizeLabel(TABLET)}</DropdownMenuShortcut>
        </DropdownMenuCheckboxItem>
        <DropdownMenuItem disabled={custom} onSelect={() => setViewport({ ...pageSize(), mobile: false })}>
          <FrameCornersIcon className="size-4" aria-hidden />
          <span>{t("Custom size")}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem {...scheme("light")}>
          <SunIcon aria-hidden />
          <span>{t("Light theme")}</span>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem {...scheme("dark")}>
          <MoonIcon aria-hidden />
          <span>{t("Dark theme")}</span>
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

const SideField = ({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }): JSX.Element => {
  const [typed, setTyped] = useState(String(value));
  useEffect(() => setTyped(String(value)), [value]);
  const apply = (): void => {
    const side = Math.round(Number(typed));
    if (side > 0 && side !== value) onChange(side);
    else setTyped(String(value));
  };
  return (
    <Input
      aria-label={label}
      inputMode="numeric"
      className="h-6 w-16 text-center text-ui-12 tabular-nums"
      value={typed}
      onChange={(event) => setTyped(event.target.value.replace(/\D/g, ""))}
      onBlur={apply}
      onKeyDown={(event) => { if (event.key === "Enter") apply(); }}
    />
  );
};

/** The set size over the page, to change it or go back to the panel's own. */
export const ViewportBar = ({ conversationId, viewport }: { conversationId: string; viewport: BrowserViewport }): JSX.Element => {
  useLocale();
  const change = (next: Partial<BrowserViewport>): void => void browserCommand(conversationId, { type: "viewport", viewport: { ...viewport, ...next } });
  return (
    <div className="flex items-center justify-center gap-1.5 pb-1.5 text-ui-12 text-ui-text-3" data-testid="browser-viewport-bar">
      <SideField label={t("Width")} value={viewport.width} onChange={(width) => change({ width })} />
      <span aria-hidden>×</span>
      <SideField label={t("Height")} value={viewport.height} onChange={(height) => change({ height })} />
      <IconButton size="xs" label={t("Fit the panel")} tooltip={t("Fit the panel")} tooltipSide="top" icon={XIcon} onClick={() => void browserCommand(conversationId, { type: "viewport" })} />
    </div>
  );
};
