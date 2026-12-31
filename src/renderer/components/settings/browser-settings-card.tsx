import { useState } from "react";
import { XIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { t, useLocale, type AppText } from "@/renderer/lib/i18n";
import { browserSiteFromInput, type BrowserLinkTarget } from "../../../shared/browser";
import { updateBrowserPreferences } from "../browser/browser-commands";
import { useBrowserPreferences } from "../browser/use-browser-data";
import { AppSelect, IconButton } from "../primitives";
import { Card } from "./aws-row";

const LINK_TARGETS: Array<{ value: BrowserLinkTarget | ""; label: AppText }> = [
  { value: "", label: "Ask the first time" },
  { value: "pane", label: "Built-in browser" },
  { value: "browser", label: "Default browser" }
];

const AllowedSites = ({ sites }: { sites: string[] }): JSX.Element => {
  useLocale();
  const [typed, setTyped] = useState("");
  const site = browserSiteFromInput(typed);
  return (
    <div className="grid gap-2 px-4 pb-3">
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!site) return;
          setTyped("");
          void updateBrowserPreferences({ allowSite: site });
        }}
      >
        <Input
          className="max-w-72"
          aria-label={t("Site members open without asking")}
          placeholder="example.com"
          spellCheck={false}
          value={typed}
          data-testid="browser-allowed-site-input"
          onChange={(event) => setTyped(event.target.value)}
        />
        <Button type="submit" size="sm" variant="outline" disabled={!site}>{t("Add")}</Button>
      </form>
      {sites.length > 0 && (
        <ul className="grid" aria-label={t("Sites members open without asking")}>
          {sites.map((allowed) => (
            <li key={allowed} className="flex min-h-7 items-center justify-between gap-2 rounded-ui-8 pl-2 text-ui-13 hover:bg-ui-row-hover">
              <span className="min-w-0 truncate">{allowed}</span>
              <IconButton label={t("Remove {site}", { site: allowed })} icon={XIcon} onClick={() => void updateBrowserPreferences({ forgetSite: allowed })} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

/** The built-in browser: who uses it, where links open, what it keeps. */
export const BrowserSettingsCard = (): JSX.Element => {
  useLocale();
  const preferences = useBrowserPreferences();
  return (
    <Card title={t("Browser")} testId="browser-settings">
      <div className="gen-row">
        <div className="gen-row-text">
          <div className="gen-row-title">{t("Members use the browser")}</div>
          <div className="gen-row-desc">
            {t("Members on this computer open pages in the chat’s browser, read them, click and type, and start the dev servers of your project. Turned off, it stops them at once; turned on, a member has it from its next message.")}
          </div>
        </div>
        <Switch
          data-testid="browser-members-toggle"
          aria-label={t("Members use the browser")}
          checked={preferences?.membersMayUse ?? false}
          disabled={!preferences}
          onChange={(event) => void updateBrowserPreferences({ membersMayUse: event.target.checked })}
        />
      </div>
      <div className="gen-card-divider" />
      <div className="gen-row">
        <div className="gen-row-text">
          <div className="gen-row-title">{t("Sites members open without asking")}</div>
          <div className="gen-row-desc">
            {t("Pages on this computer (localhost, any port) and the project’s files never ask. Any other site asks you first, unless the member’s mode runs without questions or the site is listed here.")}
          </div>
        </div>
      </div>
      <AllowedSites sites={preferences?.allowedSites ?? []} />
      <div className="gen-card-divider" />
      <div className="gen-row">
        <div className="gen-row-text">
          <div className="gen-row-title">{t("Links in a chat")}</div>
          <div className="gen-row-desc">{t("Where a web link opens when you click it.")}</div>
        </div>
        <AppSelect
          size="sm"
          value={preferences?.linkTarget ?? ""}
          // Once chosen, there is nothing left to ask.
          options={LINK_TARGETS.filter(({ value }) => value !== "" || !preferences?.linkTarget).map((option) => ({ ...option, label: t(option.label) }))}
          placeholder={t("Links in a chat")}
          disabled={!preferences}
          testId="browser-link-target"
          onValueChange={(value) => { if (value) void updateBrowserPreferences({ linkTarget: value as BrowserLinkTarget }); }}
        />
      </div>
      <div className="gen-card-divider" />
      <div className="gen-row">
        <div className="gen-row-text">
          <div className="gen-row-title">{t("Keep cookies after quitting")}</div>
          <div className="gen-row-desc">{t("Sign-ins and site data in the built-in browser stay until you clear them. Turned off, they last until the app quits. Switching this reloads the open pages.")}</div>
        </div>
        <Switch
          data-testid="browser-keep-cookies-toggle"
          aria-label={t("Keep cookies after quitting")}
          checked={preferences?.keepCookies ?? false}
          disabled={!preferences}
          onChange={(event) => void updateBrowserPreferences({ keepCookies: event.target.checked })}
        />
      </div>
    </Card>
  );
};
