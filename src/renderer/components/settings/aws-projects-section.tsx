import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { FolderSimpleIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { t, useLocale, tMessage } from "@/renderer/lib/i18n";
import type { AwsInstanceProject, AwsInstanceProjects } from "../../../shared/types";
import { AwsConfirmDialog, AwsDialog, AwsWaiting } from "./aws-dialog";
import { Row } from "./aws-row";
import { cleanError } from "./aws-shared";
import { formatBytes, keptText, LOCK_TEXT, WORK_TEXT, type AwsDiskControl } from "./use-aws-disk";
import { Spinner } from "@/components/ui/spinner";
import { Delayed } from "@/components/ui/delayed";
import { homeRelativePath } from "../../../shared/newChat";
import { useMachineFiles } from "./machine-files-api";
import type { MachinePlace } from "./machine-sign-in-dialog";

function workText(copy: AwsInstanceProject): string | undefined {
  return copy.work?.length ? copy.work.map((kind) => t(WORK_TEXT[kind])).join(" · ") : undefined;
}

/**
 * Settings → Machines → AWS instance → Projects: the one place where the projects on the
 * instance are seen, added and deleted. Deleting asks the instance, which
 * keeps whatever is in use; adding makes the same copy a cloud member's
 * first turn in a project makes.
 */
export function AwsProjectsSection(props: { running: boolean; locked?: boolean; disk: AwsDiskControl }): JSX.Element {
  useLocale();
  const api = useMachineFiles();
  const place = api.place;
  const [projects, setProjects] = useState<AwsInstanceProjects>();
  const [error, setError] = useState<string>();
  const [deleting, setDeleting] = useState<AwsInstanceProject>();
  const [adding, setAdding] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback(async (): Promise<void> => {
    setError(undefined);
    try {
      const next = await api.projects();
      if (mounted.current) setProjects(next);
    } catch (cause) {
      if (mounted.current) setError(cleanError(cause));
    }
  }, [api]);
  useEffect(() => { if (props.running) void load(); }, [props.running, load]);

  const copies = projects?.copies ?? [];
  const available = projects?.available ?? [];
  const totalCount = copies.length + available.length;
  return (
    <section className="gen-section" data-testid="aws-projects">
      <div className="gen-section-head">
        <h2 className="gen-section-title">{t("Projects on the {place}", { place: t(place) })}</h2>
        {props.running && projects ? (
          <span className="gen-section-meta">
            {totalCount === 1 ? t("{copied} of 1 project", { copied: copies.length }) : t("{copied} of {total} projects", { copied: copies.length, total: totalCount })}
          </span>
        ) : null}
      </div>
      <div className="gen-card">
        {!props.running ? (
          <Row title={t("Projects")} desc={t("Shown while the {place} runs.", { place: t(place) })} />
        ) : !projects ? (
          <Row title={t("Projects")} desc={error ? undefined : <AwsWaiting>{t("Reading the projects on the {place}…", { place: t(place) })}</AwsWaiting>} error={error ? tMessage(error) : undefined} />
        ) : (
          <>
            {copies.map((copy) => {
              const lock = copy.lock ? t(LOCK_TEXT[copy.lock] ?? "protected") : undefined;
              const work = workText(copy);
              return (
                <Fragment key={copy.path}>
                  <Row testId="aws-project" title={`${copy.name} · ${formatBytes(copy.bytes)}`}
                    desc={<>
                      {copy.localPath ? homeRelativePath(copy.localPath) : t("Not linked to a project on this computer")}
                      {work ? ` · ${t("holds members' work: {work}", { work })}` : ""}
                      {lock ? ` · ${lock}` : ""}
                    </>}
                    action={{ label: t("Delete…"), ariaLabel: t("Delete {name} from the {place}", { name: copy.name, place: t(place) }), onClick: () => setDeleting(copy),
                      disabled: Boolean(copy.lock) || props.locked, testId: "aws-project-delete" }} />
                  <div className="gen-card-divider" />
                </Fragment>
              );
            })}
            <Row title={t("Add a project")} testId="aws-project-add-row"
              desc={projects.addUnavailable ? tMessage(projects.addUnavailable) : (available.length
                ? t("Copies a project from this computer to the {place}, so its members can work in it. The copy is theirs from then on and is never overwritten.", { place: t(place) })
                : t("Every project on this computer is on the {place}.", { place: t(place) }))}
              error={error ? tMessage(error) : undefined}
              action={{ label: t("Add project…"), onClick: () => setAdding(true), disabled: Boolean(projects.addUnavailable) || !available.length || props.locked, testId: "aws-project-add" }} />
          </>
        )}
      </div>
      <AwsProjectDeleteDialog copy={deleting} disk={props.disk} place={place} onClose={() => setDeleting(undefined)} onDeleted={() => { setDeleting(undefined); void load(); }} />
      <AwsProjectAddDialog open={adding} projects={projects} onClose={() => setAdding(false)}
        onAdded={() => { setAdding(false); void load(); void props.disk.measure(true); }}
        onCancelled={() => { setAdding(false); void load(); }} />
    </section>
  );
}

function AwsProjectDeleteDialog(props: { copy?: AwsInstanceProject; disk: AwsDiskControl; place: MachinePlace; onClose: () => void; onDeleted: () => void }): JSX.Element {
  useLocale();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const copy = props.copy;
  useEffect(() => { setError(undefined); }, [copy?.path]);
  const work = copy ? workText(copy) : undefined;
  const confirm = async (): Promise<void> => {
    if (!copy) return;
    setPending(true);
    setError(undefined);
    try {
      const result = await props.disk.remove([copy.path], copy.work?.length ? { [copy.path]: copy.work } : {});
      const kept = keptText(result.failed);
      if (kept) setError(kept);
      else props.onDeleted();
    } catch (cause) {
      setError(cleanError(cause));
    } finally {
      setPending(false);
    }
  };
  const description = !copy ? ""
    : work && copy.localPath
      ? t("Deletes the copy of {name} from the {place} and frees {size}. It holds members' work that is only there ({work}), which is deleted with it. The project on this computer stays, and a chat in it copies it again when it next runs on the {place}.", {
        name: copy.name, place: t(props.place), size: formatBytes(copy.bytes), work
      })
      : work
        ? t("Deletes the copy of {name} from the {place} and frees {size}. It holds members' work that is only there ({work}), which is deleted with it.", {
          name: copy.name, place: t(props.place), size: formatBytes(copy.bytes), work
        })
        : copy.localPath
          ? t("Deletes the copy of {name} from the {place} and frees {size}. The project on this computer stays, and a chat in it copies it again when it next runs on the {place}.", {
            name: copy.name, place: t(props.place), size: formatBytes(copy.bytes)
          })
          : t("Deletes the copy of {name} from the {place} and frees {size}.", {
            name: copy.name, place: t(props.place), size: formatBytes(copy.bytes)
          });
  return (
    <AwsConfirmDialog
      open={Boolean(copy)}
      title={copy ? t("Delete {name}?", { name: copy.name }) : t("Delete project")}
      testId="aws-project-delete-dialog"
      description={description}
      confirmLabel={t("Delete")}
      pending={pending}
      error={error ? error : undefined}
      onConfirm={() => void confirm()}
      onClose={props.onClose}
    />
  );
}

function AwsProjectAddDialog(props: { open: boolean; projects?: AwsInstanceProjects; onClose: () => void; onAdded: () => void; onCancelled: () => void }): JSX.Element {
  useLocale();
  const api = useMachineFiles();
  const place = api.place;
  const available = props.projects?.available ?? [];
  const [chosen, setChosen] = useState<string>();
  const [copying, setCopying] = useState<{ localPath: string; message?: string }>();
  const [error, setError] = useState<string>();
  // Cancel during a copy ends it and closes, as Cancel does elsewhere.
  const cancelled = useRef(false);
  useEffect(() => {
    if (!props.open) return;
    setError(undefined);
    setChosen((current) => current && available.some((project) => project.path === current) ? current : available[0]?.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open, props.projects]);
  useEffect(() => {
    if (!props.open) return undefined;
    return api.onProgress((progress) => {
      setCopying((current) => current?.localPath === progress.localPath ? { ...current, message: progress.message } : current);
    });
  }, [props.open, api]);
  const label = available.find((project) => project.path === chosen)?.label;
  const add = async (): Promise<void> => {
    if (!chosen) return;
    cancelled.current = false;
    setCopying({ localPath: chosen });
    setError(undefined);
    try {
      await api.add(chosen);
      setCopying(undefined);
      props.onAdded();
    } catch (cause) {
      setCopying(undefined);
      // What a cancelled copy left (nothing, or a copy that was already
      // there) shows in the list.
      if (cancelled.current) props.onCancelled();
      else setError(cleanError(cause));
    }
  };
  const cancel = (): void => {
    if (!copying) { props.onClose(); return; }
    cancelled.current = true;
    void api.cancel(copying.localPath);
  };
  const free = props.projects?.freeBytes;
  return (
    <AwsDialog
      open={props.open}
      wide
      title={t("Add a project")}
      testId="aws-project-add-dialog"
      busy={Boolean(copying)}
      onClose={props.onClose}
      description={t("Projects on this computer that are not on the {place} yet. The project is copied as it is on this computer now. Members there then work in that copy and hand changes back as pull requests.", { place: t(place) })}
      note={copying ? (copying.message ? tMessage(copying.message) : t("Starting the copy…")) : free !== undefined ? t("{size} free on the {place}", { size: formatBytes(free), place: t(place) }) : undefined}
      actions={<>
        <Button type="button" variant="outline" size="sm" data-testid="aws-project-add-cancel" onClick={cancel}>{t("Cancel")}</Button>
        <Button type="button" size="sm" data-testid="aws-project-add-confirm" disabled={Boolean(copying) || !chosen} onClick={() => void add()}>
          {copying ? <Delayed><Spinner size={14} /></Delayed> : null}
          {copying ? t("Copying…") : label ? t("Copy {label}", { label }) : t("Copy")}
        </Button>
      </>}
    >
      <div className="gen-aws-tree" data-testid="aws-project-add-list" role="radiogroup" aria-label={t("Projects not on the {place}", { place: t(place) })}>
        {available.map((project) => (
          <label key={project.path} className="gen-aws-tree-row is-choice" style={{ paddingLeft: 12 }} data-path={project.path}>
            <span className="gen-aws-tree-check">
              <input type="radio" name="aws-project-add" checked={project.path === chosen} disabled={Boolean(copying)}
                onChange={() => setChosen(project.path)} aria-label={`${project.label}, ${homeRelativePath(project.path)}`} />
            </span>
            <FolderSimpleIcon size={15} className="gen-aws-tree-icon" aria-hidden />
            <span className="gen-aws-tree-name" title={project.path}><code>{project.label}</code><span> · {homeRelativePath(project.path)}</span></span>
          </label>
        ))}
      </div>
      {error ? <div className="gen-row-error" role="alert" data-testid="aws-project-add-error">{tMessage(error)}</div> : null}
    </AwsDialog>
  );
}
