import { Fragment, useEffect, useState } from "react";
import { PlusIcon, XIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Delayed } from "@/components/ui/delayed";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import {
  MACHINE_SHARING_ITEMS, MACHINE_SHARING_LABEL, SHARE_EVERYTHING,
  type MachineFirstChoice, type MachineSharing, type MachineSharingItem, type MachineSharingSources, type MachineSharingState
} from "../../../shared/machineSharing";
import { homeRelativePath } from "../../../shared/newChat";
import { roomLine, useCopyRoom } from "../../app/use-copy-room";
import { IconButton, SearchPicker } from "../primitives";
import { AwsDialog, AwsWaiting } from "./aws-dialog";
import { Card } from "./aws-row";
import { cleanError } from "./aws-shared";
import type { MachinePlace } from "./machine-sign-in-dialog";
import { formatBytes } from "./use-aws-disk";

/** What this computer has of an item, under its name. */
export function sharingItemText(item: MachineSharingItem, sources: MachineSharingSources | undefined): string | undefined {
  if (!sources) return undefined;
  switch (item) {
    case "claudeMd": return sources.claudeMd ? t("Claude Code’s instructions for every project.") : t("None on this computer.");
    case "agentsMd": return sources.agentsMd ? t("Codex’s instructions for every project.") : t("None on this computer.");
    case "skills": return sources.skills
      ? (sources.skills === 1 ? t("1 skill of Claude Code, Codex and Antigravity.") : t("{count} skills of Claude Code, Codex and Antigravity.", { count: sources.skills }))
      : t("None on this computer.");
    case "rules": return sources.rules
      ? (sources.rules === 1 ? t("1 rule of Claude Code and Codex.") : t("{count} rules of Claude Code and Codex.", { count: sources.rules }))
      : t("None on this computer.");
    case "plugins": return sources.plugins === undefined
      ? t("Plugins of Claude Code and Codex.")
      : sources.plugins
        ? (sources.plugins === 1 ? t("1 plugin of Claude Code and Codex.") : t("{count} plugins of Claude Code and Codex.", { count: sources.plugins }))
        : t("None on this computer.");
    case "environment": return sources.environment
      ? (sources.environment === 1 ? t("1 variable from Settings → Environment.") : t("{count} variables from Settings → Environment.", { count: sources.environment }))
      : t("None in Settings → Environment.");
  }
}

/** One switch per item (mockups H1, H3). */
function SharingRows(props: { sharing: MachineSharing; sources?: MachineSharingSources; disabled?: boolean; onChange: (item: MachineSharingItem, on: boolean) => void }): JSX.Element {
  useLocale();
  return (
    <>
      {MACHINE_SHARING_ITEMS.map((item, index) => (
        <Fragment key={item}>
          {index ? <div className="gen-card-divider" /> : null}
          <div className="gen-row" data-testid={`machine-sharing-${item}`}>
            <div className="gen-row-text">
              <div className="gen-row-title">{t(MACHINE_SHARING_LABEL[item])}</div>
              {sharingItemText(item, props.sources) ? <div className="gen-row-desc">{sharingItemText(item, props.sources)}</div> : null}
            </div>
            <Switch aria-label={t(MACHINE_SHARING_LABEL[item])} checked={props.sharing[item]} disabled={props.disabled}
              data-testid={`machine-sharing-${item}-toggle`} onChange={(event) => props.onChange(item, event.target.checked)} />
          </div>
        </Fragment>
      ))}
    </>
  );
}

/** This computer's agent setup, environment and projects, read once a view
 *  that shows them opens, or why they could not be read. */
function useSharingSources(active: boolean): { sources?: MachineSharingSources; error?: string } {
  const [read, setRead] = useState<{ sources?: MachineSharingSources; error?: string }>({});
  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    void window.consensus.getMachineSharingSources().then((sources) => { if (!cancelled) setRead({ sources }); })
      .catch((cause: unknown) => { if (!cancelled) setRead({ error: cleanError(cause) }); });
    return () => { cancelled = true; };
  }, [active]);
  return read;
}

/**
 * What a machine gets from this computer, chosen at its first connection
 * (mockup H1), the same for an AWS instance and a remote VM: its global
 * instructions, skills, rules, plugins and environment variables, and the
 * projects copied to it now. Members on the machine get only what is chosen.
 */
export function MachineChoiceDialog(props: {
  open: boolean; machineName: string; machineId: string | undefined; busy?: boolean; onCancel: () => void; onContinue: (choice: MachineFirstChoice) => void;
}): JSX.Element {
  useLocale();
  const { sources, error: sourcesError } = useSharingSources(props.open);
  const [sharing, setSharing] = useState<MachineSharing>(SHARE_EVERYTHING);
  const [projects, setProjects] = useState<string[]>();
  // The newest project is ticked to start with (mockup H1).
  useEffect(() => { if (sources && projects === undefined) setProjects(sources.projects.slice(0, 1).map((project) => project.path)); }, [sources, projects]);
  // A closing dialog keeps its name and what was chosen while it fades: its
  // machine is let go at once, and a fallback name flashed (QA, 2026-12-20).
  // It starts afresh when it opens again.
  const [opened, setOpened] = useState({ open: props.open, name: props.machineName });
  if (props.open && (!opened.open || opened.name !== props.machineName)) {
    if (!opened.open) { setSharing(SHARE_EVERYTHING); setProjects(undefined); }
    setOpened({ open: true, name: props.machineName });
  } else if (!props.open && opened.open) setOpened({ ...opened, open: false });
  const chosen = projects ?? [];
  const room = useCopyRoom(props.open ? props.machineId : undefined, chosen);
  const line = room.room && roomLine(room.room);
  return (
    <AwsDialog
      open={props.open}
      wide
      title={t("What “{name}” gets from this computer", { name: props.open ? props.machineName : opened.name })}
      testId="machine-choice"
      busy={props.busy}
      dismissible={false}
      onClose={props.onCancel}
      description={t("Members on the machine get only what is chosen here. It can be changed later on the machine’s page.")}
      note={t("A copy is the machine’s own from then on and is never overwritten. A project not chosen here is copied when a chat in it first runs on the machine.")}
      actions={<>
        <Button type="button" variant="outline" size="sm" data-testid="machine-choice-cancel" disabled={props.busy} onClick={props.onCancel}>{t("Cancel")}</Button>
        <Button type="button" size="sm" data-testid="machine-choice-continue" disabled={props.busy || (!sources && !sourcesError) || line?.fits === false}
          onClick={() => props.onContinue({ sharing, projects: chosen })}>{t("Continue")}</Button>
      </>}
    >
      <Card title={t("Instructions and tools")}>
        <SharingRows sharing={sharing} sources={sources} disabled={props.busy} onChange={(item, on) => setSharing({ ...sharing, [item]: on })} />
      </Card>
      <Card title={t("Projects to copy now")} testId="machine-choice-projects">
        {sourcesError ? <div className="gen-row"><div className="gen-row-error">{t("The projects on this computer could not be read: {reason}", { reason: sourcesError })}</div></div>
          : !sources ? <div className="gen-row"><Delayed><AwsWaiting>{t("Reading the projects on this computer…")}</AwsWaiting></Delayed></div>
          : !sources.projects.length ? <div className="gen-row"><div className="gen-row-desc">{t("No projects on this computer yet.")}</div></div>
          : <>
            {/* Only the chosen ones, so a long list never pushes Continue off the screen (the User, 2026-12-20). */}
            {chosen.map((path) => {
              const label = sources.projects.find((project) => project.path === path)?.label ?? homeRelativePath(path);
              return (
                <Fragment key={path}>
                  <div className="gen-row" data-path={path} data-testid="machine-choice-project">
                    <div className="gen-row-text">
                      <div className="gen-row-title">{label}</div>
                      <div className="gen-row-desc">{homeRelativePath(path)}</div>
                    </div>
                    {room.sizes[path] !== undefined ? <span className="gen-row-desc shrink-0">{formatBytes(room.sizes[path])}</span> : null}
                    <IconButton size="xs" icon={XIcon} label={t("Do not copy {label}", { label })} disabled={props.busy} onClick={() => setProjects(chosen.filter((item) => item !== path))} />
                  </div>
                  <div className="gen-card-divider" />
                </Fragment>
              );
            })}
            <SearchPicker options={sources.projects.filter((project) => !chosen.includes(project.path)).map((project) => ({ value: project.path, label: project.label, detail: homeRelativePath(project.path) }))}
              trigger={<><PlusIcon size={15} aria-hidden />{t("Add project")}</>} triggerClassName="gen-row machine-choice-add" placeholder={t("Search projects")}
              empty={t("No other projects on this computer.")} disabled={props.busy} testId="machine-choice-add" onPick={(path) => setProjects([...chosen, path])} />
            {room.measuring || line ? <><div className="gen-card-divider" /><div className="gen-row" data-testid="machine-choice-room">
              {line ? <div className={line.fits ? "gen-row-desc" : "gen-row-error"}>{t(line.text)}</div>
                : <Delayed><AwsWaiting>{t("Measuring the projects and the machine’s free space…")}</AwsWaiting></Delayed>}
            </div></> : null}
          </>}
      </Card>
    </AwsDialog>
  );
}

/**
 * A machine's page → From this computer (mockup H3): the same switches as
 * the first choice, each change saved at once. The machine's program applies
 * a change by itself, between turns, not before one (a turn never waits for a
 * download), so what is turned off leaves it within minutes (e2e, 2026-12-20:
 * "before its next turn" was not true); a machine from before the choice
 * existed shows everything on, which is what it gets.
 */
export function MachineSharingSection(props: { machineId: string | undefined; place: MachinePlace }): JSX.Element | null {
  useLocale();
  const { machineId } = props;
  const { sources } = useSharingSources(Boolean(machineId));
  const [state, setState] = useState<MachineSharingState | null>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!machineId) return undefined;
    let cancelled = false;
    setState(undefined);
    void window.consensus.getMachineSharing(machineId).then((next) => { if (!cancelled) setState(next); })
      .catch((cause: unknown) => { if (!cancelled) setError(cleanError(cause)); });
    return () => { cancelled = true; };
  }, [machineId]);
  if (!machineId) return null;
  const sharing = state === null ? SHARE_EVERYTHING : state?.sharing;
  const change = async (item: MachineSharingItem, on: boolean): Promise<void> => {
    if (!sharing) return;
    const before = state;
    setState({ sharing: { ...sharing, [item]: on }, chosenAt: state?.chosenAt });
    setSaving(true);
    setError(undefined);
    try {
      setState(await window.consensus.saveMachineSharing(machineId, { ...sharing, [item]: on }));
    } catch (cause) {
      setState(before);
      setError(cleanError(cause));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="gen-section" data-testid="machine-sharing">
      <div className="gen-section-head">
        <h2 className="gen-section-title">{t("From this computer")}</h2>
        <span className="gen-section-meta">{t("Turning one off removes it from the {place} within a few minutes", { place: t(props.place) })}</span>
      </div>
      <div className="gen-card">
        {sharing ? <SharingRows sharing={sharing} sources={sources} disabled={saving} onChange={(item, on) => void change(item, on)} />
          : <div className="gen-row"><Delayed><AwsWaiting>{t("Reading what the {place} gets…", { place: t(props.place) })}</AwsWaiting></Delayed></div>}
        {error ? <div className="gen-row"><div className="gen-row-error">{tMessage(error)}</div></div> : null}
      </div>
    </section>
  );
}
