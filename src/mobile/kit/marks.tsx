import { BellRingingIcon } from "@phosphor-icons/react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import antigravity from "@/renderer/assets/antigravity-logo.png";
import claude from "@/renderer/assets/claude-avatar.png";
import codex from "@/renderer/assets/codex-cli.svg";
import grok from "@/renderer/assets/grok-logo.png";
import type { ChatProviderKind } from "../../shared/types/providers";

export type Tone = "quiet" | "accent" | "success" | "warning" | "danger";

const DOTS: Record<Tone, string> = {
  quiet: "bg-ui-text-3",
  accent: "bg-ui-primary",
  success: "bg-ui-success-dot",
  warning: "bg-ui-warning-dot",
  danger: "bg-ui-danger-dot"
};

/** Without a name it is decoration beside words that say the same. */
export const Dot = ({ tone, label }: { tone: Tone; label?: string }): JSX.Element => (
  <span role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} className={cn("inline-block size-2 shrink-0 rounded-full", DOTS[tone])} />
);

export type Signal = "urgent" | "running" | "waiting" | "unread";

/** The one thing a chat or a session has to say, in this order when it has several. */
export const SignalMark = ({ signal }: { signal: Signal }): JSX.Element => {
  switch (signal) {
    case "urgent":
      return <BellRingingIcon role="img" aria-label="Urgent alert" size={16} weight="fill" className="shrink-0 text-ui-danger" />;
    case "running":
      return <Spinner size={14} label="Running" className="text-ui-primary" />;
    case "waiting":
      return <Dot tone="warning" label="Waiting for you" />;
    case "unread":
      return <Dot tone="accent" label="Unread" />;
  }
};

const PROVIDERS: Record<ChatProviderKind, { name: string; file: string; cut?: string }> = {
  "claude-code": { name: "Claude Code", file: claude, cut: "bg-(--brand-anthropic)" },
  "codex-cli": { name: "Codex", file: codex },
  "gemini-cli": { name: "Antigravity", file: antigravity },
  "grok-cli": { name: "Grok", file: grok, cut: "bg-current" }
};

/** 14 in a chat's header, 16 on members and tasks, 18 on requests, 20 in New chat. */
export type ProviderMarkSize = 14 | 16 | 18 | 20;

/** A provider's own mark. `cut`: the file is only a shape, cut out of a color. */
export const ProviderMark = ({ provider, size }: { provider: ChatProviderKind; size: ProviderMarkSize }): JSX.Element => {
  const { name, file, cut } = PROVIDERS[provider];
  const picture = `url("${file}") center / contain no-repeat`;
  return <span role="img" aria-label={name} className={cn("inline-block shrink-0", cut)} style={{ width: size, height: size, ...(cut ? { mask: picture, WebkitMask: picture } : { background: picture }) }} />;
};

/** By its address in the site (scripts/phone-assets.mjs): the worker keeps that copy for its notifications. */
const LOGO = "assets/accordagents-mark.png";

/** The app's own mark: 28 beside a title, larger where a screen begins with it. */
export const Logo = ({ size = 28 }: { size?: number }): JSX.Element => <img src={LOGO} alt="" width={size} height={size} className="shrink-0" />;
