import { Fragment, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Delayed } from "@/components/ui/delayed";
import {
  MACHINE_SHARING_ITEMS, MACHINE_SHARING_LABEL, SHARE_EVERYTHING,
  type MachineFirstChoice, type MachineSharing, type MachineSharingItem, type MachineSharingSources, type MachineSharingState
} from "../../../shared/machineSharing";
import { homeRelativePath } from "../../../shared/newChat";
import { AwsDialog, AwsWaiting } from "./aws-dialog";
import { cleanError } from "./aws-shared";
import { plural } from "./use-aws-disk";

/** What this computer has of an item, under its name. */
export function sharingItemText(item: MachineSharingItem, sources: MachineSharingSources | undefined): string | undefined {
  if (!sources) return undefined;
  switch (item) {
    case "claudeMd": return sources.claudeMd ? "Claude Code’s instructions for every project." : "None on this computer.";
    case "agentsMd": return sources.agentsMd ? "Codex’s instructions for every project." : "None on this computer.";
    case "skills": return sources.skills ? `${plural(sources.skills, "skill")} of Claude Code, Codex and Antigravity.` : "None on this computer.";
    case "rules": return sources.rules ? `${plural(sources.rules, "rule")} of Claude Code and Codex.` : "None on this computer.";
    case "environment": return sources.environment ? `${plural(sources.environment, "variable")} from Settings → Environment.` : "None in Settings → Environment.";
  }
}

/** One switch per item (mockups H1, H3). */
function SharingRows(props: { sharing: MachineSharing; sources?: MachineSharingSources; disabled?: boolean; onChange: (item: MachineSharingItem, on: boolean) => void }): JSX.Element {
  return (
    <>
      {MACHINE_SHARING_ITEMS.map((item, index) => (
        <Fragment key={item}>
          {index ? <div className="gen-card-divider" /> : null}
          <div className="gen-row" data-testid={`machine-sharing-${item}`}>
            <div className="gen-row-text">
              <div className="gen-row-title">{MACHINE_SHARING_LABEL[item]}</div>
              {sharingItemText(item, props.sources) ? <div className="gen-row-desc">{sharingItemText(item, props.sources)}</div> : null}
            </div>
            <Switch aria-label={MACHINE_SHARING_LABEL[item]} checked={props.sharing[item]} disabled={props.disabled}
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
 * The machines whose owner has not chosen yet what they get: their rows
 * offer Finish setup, which asks first (mockup H1), so a choice put off is
 * never lost. Read again whenever `key` changes (a page closed, a setup
 * ended).
 */
export function useWaitingForChoice(machineIds: readonly string[], key: string): ReadonlySet<string> {
  const [waiting, setWaiting] = useState<ReadonlySet<string>>(new Set());
  const ids = machineIds.join("\n");
  useEffect(() => {
    let cancelled = false;
    void Promise.all(machineIds.map(async (id) => {
      const state = await window.consensus.getMachineSharing(id).catch(() => null);
      return state && !state.chosenAt ? [id] : [];
    })).then((found) => { if (!cancelled) setWaiting(new Set(found.flat())); });
    return () => { cancelled = true; };
  }, [ids, key]);
  return waiting;
}

/**
 * What a machine gets from this computer, chosen at its first connection
 * (mockup H1), the same for an AWS instance and a remote VM: its global
 * instructions, skills, rules and environment variables, and the projects
 * copied to it now. Members on the machine get only what is chosen.
 */
export function MachineChoiceDialog(props: { open: boolean; machineName: string; busy?: boolean; onCancel: () => void; onContinue: (choice: MachineFirstChoice) => void }): JSX.Element {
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
  const toggle = (path: string, on: boolean): void => setProjects(on ? [...chosen, path] : chosen.filter((item) => item !== path));
  return (
    <AwsDialog
      open={props.open}
      wide
      title={`What “${props.open ? props.machineName : opened.name}” gets from this computer`}
      testId="machine-choice"
      busy={props.busy}
      dismissible={false}
      onClose={props.onCancel}
      description="Members on the machine get only what is chosen here. It can be changed later on the machine’s page."
      note="A copy is the machine’s own from then on and is never overwritten. A project not chosen here is copied when a chat in it first runs on the machine."
      actions={<>
        <Button type="button" variant="outline" size="sm" data-testid="machine-choice-cancel" disabled={props.busy} onClick={props.onCancel}>Cancel</Button>
        <Button type="button" size="sm" data-testid="machine-choice-continue" disabled={props.busy || (!sources && !sourcesError)}
          onClick={() => props.onContinue({ sharing, projects: chosen })}>Continue</Button>
      </>}
    >
      <section className="gen-section">
        <h2 className="gen-section-title gen-section-title-solo">Instructions and tools</h2>
        <div className="gen-card">
          <SharingRows sharing={sharing} sources={sources} disabled={props.busy} onChange={(item, on) => setSharing({ ...sharing, [item]: on })} />
        </div>
      </section>
      <section className="gen-section">
        <h2 className="gen-section-title gen-section-title-solo">Projects to copy now</h2>
        <div className="gen-card" data-testid="machine-choice-projects">
          {sourcesError ? <div className="gen-row"><div className="gen-row-error">The projects on this computer could not be read: {sourcesError}</div></div>
            : !sources ? <div className="gen-row"><Delayed><AwsWaiting>Reading the projects on this computer…</AwsWaiting></Delayed></div>
            : !sources.projects.length ? <div className="gen-row"><div className="gen-row-desc">No projects on this computer yet.</div></div>
            : sources.projects.map((project, index) => (
              <Fragment key={project.path}>
                {index ? <div className="gen-card-divider" /> : null}
                <label className="gen-row cursor-pointer justify-start gap-2.5" data-path={project.path}>
                  <Checkbox checked={chosen.includes(project.path)} disabled={props.busy} aria-label={`Copy ${project.label} now`}
                    onChange={(event) => toggle(project.path, event.target.checked)} />
                  <div className="gen-row-text">
                    <div className="gen-row-title">{project.label}</div>
                    <div className="gen-row-desc">{homeRelativePath(project.path)}</div>
                  </div>
                </label>
              </Fragment>
            ))}
        </div>
      </section>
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
export function MachineSharingSection(props: { machineId: string | undefined; place: string }): JSX.Element | null {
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
        <h2 className="gen-section-title">From this computer</h2>
        <span className="gen-section-meta">Turning one off removes it from the {props.place} within a few minutes</span>
      </div>
      <div className="gen-card">
        {sharing ? <SharingRows sharing={sharing} sources={sources} disabled={saving} onChange={(item, on) => void change(item, on)} />
          : <div className="gen-row"><Delayed><AwsWaiting>Reading what the {props.place} gets…</AwsWaiting></Delayed></div>}
        {error ? <div className="gen-row"><div className="gen-row-error">{error}</div></div> : null}
      </div>
    </section>
  );
}
