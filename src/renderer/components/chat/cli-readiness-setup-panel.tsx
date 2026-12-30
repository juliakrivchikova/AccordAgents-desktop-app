import { useState, type ReactNode } from "react";
import { ArrowSquareOutIcon, ArrowsClockwiseIcon, GearSixIcon, KeyIcon, ShieldCheckIcon, TerminalIcon } from "@phosphor-icons/react";

import type {
  AgentHealth,
  AgentReadinessState,
  AppSettings,
  ChatProviderKind,
  CliSignInKind,
  CliSignInState
} from "../../../shared/types";
import {
  CLI_PROVIDER_DISPLAY_ORDER,
  cliProviderMetadata,
  deriveAgentReadiness,
  isCliSignInKind,
  isCliTerminalPlatform,
  providerEnabled
} from "../../../shared/cliReadiness";
import { Button } from "@/components/ui/button";
import { useDelayedFlag } from "@/components/ui/delayed";
import { Spinner } from "@/components/ui/spinner";
import { t, tc, useLocale, tMessage, type AppText } from "@/renderer/lib/i18n";
import { CopyButton } from "../primitives";
import { CliSignInStep, useCliSignIns } from "./cli-sign-in-step";
import { ProviderIcon } from "./provider-icon";

type ProviderMetadata = ReturnType<typeof cliProviderMetadata>;
type OnError = (message: string | undefined) => void;

/**
 * The New chat screen while no CLI is ready: one list, a row per CLI with its
 * state and its next step as one button at the row's end, and the Terminal
 * way under it (the User chose this layout, 2026-11-27). Under the list, the
 * way without a CLI account: an added provider's API key.
 */
export function CliReadinessSetupPanel(props: {
  agents: AgentHealth[];
  settings: AppSettings;
  checking: boolean;
  onRefresh: () => Promise<AgentHealth[]>;
  onOpenSettings: () => void;
}): JSX.Element {
  useLocale();
  const [refreshing, setRefreshing] = useState(false);
  const [actionError, setActionError] = useState<string | undefined>();
  const checking = props.checking || refreshing;
  // Disabled at once; the spinner only for a check that takes a while.
  const showSpinner = useDelayedFlag(checking);
  const { signIns, checkingAfterSignIn } = useCliSignIns(refreshAll);

  async function refreshAll(): Promise<void> {
    setRefreshing(true);
    setActionError(undefined);
    try {
      await props.onRefresh();
    } catch {
      setActionError("Could not check CLI readiness. Try again.");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <section className="cli-readiness-panel" data-testid="cli-readiness-panel">
      <div className="cli-readiness-heading">
        <h2>{t("Connect a CLI")}</h2>
        <Button variant="ghost" size="xs" disabled={checking} onClick={() => void refreshAll()}>
          {showSpinner ? <Spinner size={14} /> : <ArrowsClockwiseIcon aria-hidden />}
          {t("Check again")}
        </Button>
      </div>
      <p className="cli-readiness-hint">{t("AccordAgents works through the CLIs installed and signed in on this computer.")}</p>
      <ul className="cli-readiness-list">
        {CLI_PROVIDER_DISPLAY_ORDER.map((kind) => {
          const health = props.agents.find((agent) => agent.kind === kind);
          const readiness = deriveAgentReadiness(health, providerEnabled(props.settings.providers, kind));
          return (
            <CliReadinessRow
              key={kind}
              kind={kind}
              metadata={cliProviderMetadata(kind)}
              health={health}
              readiness={readiness}
              signIn={isCliSignInKind(kind) ? signIns[kind] : undefined}
              checkingAfterSignIn={isCliSignInKind(kind) && Boolean(checkingAfterSignIn[kind])}
              onOpenSettings={props.onOpenSettings}
              onError={setActionError}
            />
          );
        })}
      </ul>
      {actionError && <p className="inline-error cli-readiness-error">{tMessage(actionError)}</p>}
      <p className="cli-readiness-note">
        <KeyIcon aria-hidden />
        <span>
          {`${t("No account for these CLIs? Claude Code, once installed, also runs on another vendor's API key: Z.ai GLM, Kimi, MiniMax or DeepSeek.")} `}
          <Button variant="link" size="xs" className="h-auto p-0 text-ui-12" onClick={props.onOpenSettings}>{t("Add provider in Settings")}</Button>
        </span>
      </p>
      <p className="cli-readiness-note">
        <ShieldCheckIcon aria-hidden />
        <span>{t("AccordAgents never installs software. Sign in runs the CLI's own sign-in, and the CLI keeps your credentials.")}</span>
      </p>
    </section>
  );
}

interface CliReadinessRowProps {
  kind: ChatProviderKind;
  metadata: ProviderMetadata;
  health?: AgentHealth;
  readiness: AgentReadinessState;
  signIn?: CliSignInState;
  checkingAfterSignIn: boolean;
  onOpenSettings: () => void;
  onError: OnError;
}

/** One CLI's row: what its state allows now, and nothing it does not. */
const CliReadinessRow = (props: CliReadinessRowProps): JSX.Element => {
  useLocale();
  const { kind, metadata, readiness } = props;
  const row = (action?: ReactNode, detail?: ReactNode): JSX.Element => (
    <RowFrame kind={kind} label={metadata.label} status={<RowStatus readiness={readiness} health={props.health} />} action={action}>
      {detail}
    </RowFrame>
  );
  const terminal = <OpenTerminalButton look="action" onError={props.onError} />;
  const terminalLink = <OpenTerminalButton look="link" onError={props.onError} />;
  const guide = <GuideButton look="link" url={metadata.guideUrl} onError={props.onError} />;

  if (readiness === "ready" || readiness === "checking") return row();
  if (readiness === "disabled") {
    return row(<Button variant="outline" size="sm" onClick={props.onOpenSettings}><GearSixIcon aria-hidden />{t("Enable in Settings")}</Button>);
  }

  const platform = props.health?.platform;
  const installCommand = isCliTerminalPlatform(platform) ? metadata.installCommandByPlatform[platform] : undefined;
  if (!isCliTerminalPlatform(platform) || (readiness === "not-detected" && !installCommand)) {
    return row(<GuideButton look="action" url={metadata.guideUrl} onError={props.onError} />, <span>{t("No setup steps for this computer here; the guide has them.")}</span>);
  }
  if (readiness === "failed-to-run") {
    return row(terminal, <><span>{t("Found, but it could not run. Check it in Terminal.")}</span>{guide}</>);
  }
  if (readiness === "not-detected") {
    return row(terminal, (
      <>
        <span>{t("Install in Terminal:")} <Command command={installCommand ?? ""} label="install" /></span>
        {guide}
        <p>{t(postInstallStep(kind))}</p>
      </>
    ));
  }

  // Signed out, or its sign-in could not be checked: Claude Code and Codex
  // sign in from here, Antigravity only from Terminal.
  const tryOnly = readiness === "could-not-verify";
  const login = <Command command={metadata.loginCommand} label={tryOnly ? "try sign-in" : "sign-in"} />;
  const appSignIn: CliSignInKind | undefined = isCliSignInKind(kind) ? kind : undefined;
  if (!appSignIn) {
    return row(terminal, (
      <>
        <span>
          {tryOnly
            ? <>{`${tc("cli", "Try")} `}{login}{` ${t("in Terminal; sign in if it asks.")}`}</>
            : <>{`${tc("cli", "Run")} `}{login}{` ${t("in Terminal to sign in.")}`}</>}
        </span>
        {guide}
      </>
    ));
  }
  return (
    <CliSignInStep kind={appSignIn} label={metadata.label} signIn={props.signIn} checkingAfterSignIn={props.checkingAfterSignIn} onError={props.onError}>
      {({ action, progress }) => row(action, (
        <>
          {progress}
          <span>{t("Terminal:")} {login}</span>
          {terminalLink}
          {guide}
        </>
      ))}
    </CliSignInStep>
  );
};

const RowFrame = (props: { kind: ChatProviderKind; label: string; status: ReactNode; action?: ReactNode; children?: ReactNode }): JSX.Element => (
  <li className="cli-readiness-row" data-provider-kind={props.kind}>
    <div className="cli-readiness-row-main">
      <ProviderIcon className="chat-provider-icon is-large" kind={props.kind} label={props.label} />
      <div className="cli-readiness-row-text">
        <h3>{props.label}</h3>
        {props.status}
      </div>
      {props.action}
    </div>
    {props.children && <div className="cli-readiness-row-detail">{props.children}</div>}
  </li>
);

const STATUS: Record<AgentReadinessState, { tone: "ok" | "warning" | "danger" | "muted"; label: AppText }> = {
  "ready": { tone: "ok", label: "Ready" },
  "sign-in-required": { tone: "warning", label: "Not signed in" },
  "could-not-verify": { tone: "warning", label: "Could not verify sign-in" },
  "failed-to-run": { tone: "danger", label: "Failed to run" },
  "not-detected": { tone: "muted", label: "Not detected" },
  "disabled": { tone: "muted", label: "Disabled" },
  "checking": { tone: "muted", label: "Checking" }
};

const RowStatus = (props: { readiness: AgentReadinessState; health?: AgentHealth }): JSX.Element => {
  useLocale();
  const { tone, label } = STATUS[props.readiness];
  const installed = props.readiness === "sign-in-required" && props.health?.installed;
  const base = t(installed ? "Installed, not signed in" : label);
  return (
    <span className={`cli-readiness-status is-${tone}`}>
      <span className="cli-readiness-status-dot" aria-hidden="true" />
      {props.health?.checking && props.readiness !== "checking" ? t("{status}, checking", { status: base }) : base}
    </span>
  );
};

const Command = (props: { command: string; label: string }): JSX.Element => {
  useLocale();
  const copyLabel = props.label === "install"
    ? t("Copy install command")
    : props.label === "try sign-in"
      ? t("Copy try sign-in command")
      : t("Copy sign-in command");
  return (
    <span className="cli-readiness-command">
      <code>{props.command}</code>
      <CopyButton text={props.command} label={copyLabel} size="xs" />
    </span>
  );
};

/** A row's next step at its end, or a quiet link in the line under it. */
type Look = "action" | "link";

const LookButton = (props: { look: Look; onClick: () => void; children: ReactNode }): JSX.Element => (
  props.look === "action"
    ? <Button variant="outline" size="sm" onClick={props.onClick}>{props.children}</Button>
    : <Button variant="link" size="xs" className="h-auto p-0 text-ui-12 text-ui-text-3 hover:text-ui-text [&_svg]:hidden" onClick={props.onClick}>{props.children}</Button>
);

const OpenTerminalButton = (props: { look: Look; onError: OnError }): JSX.Element => {
  useLocale();
  return (
    <LookButton look={props.look} onClick={() => void window.consensus.openTerminal().catch(() => props.onError(t("Could not open Terminal.")))}>
      <TerminalIcon aria-hidden />{t("Open Terminal")}
    </LookButton>
  );
};

const GuideButton = (props: { look: Look; url: string; onError: OnError }): JSX.Element => {
  useLocale();
  return (
    <LookButton look={props.look} onClick={() => void window.consensus.openExternal(props.url).catch(() => props.onError(t("Could not open the official guide.")))}>
      <ArrowSquareOutIcon aria-hidden />{t("Official guide")}
    </LookButton>
  );
};

function postInstallStep(kind: ChatProviderKind): AppText {
  if (kind === "gemini-cli") return "Then open Antigravity and sign in; it is found by itself.";
  if (kind === "codex-cli") return "Then sign in with codex; it is found by itself.";
  if (kind === "grok-cli") return "Then sign in with grok login; it is found by itself.";
  return "Then sign in from Terminal.";
}
