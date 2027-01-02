import { useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import type { ArtifactError, ArtifactReadResult, ArtifactReferenceRequest, ArtifactResult, ArtifactVersionContent, PublishedArtifactReadResult } from "../../../shared/types";
import type { ArtifactCompareState } from "./artifact-detail";
import type { ArtifactAccessValues } from "./artifact-forms";
import type { ArtifactListStatus } from "./artifact-list-tabs";
import type { ArtifactLocking } from "./artifact-locks";
import { markPaperWritten } from "./paper-memory";
import { addPaperStep, doing, forgetPaperSteps } from "./paper-steps";
import type { PaperEditing } from "./use-words-edit";

export type PanelMode = "view" | "create" | "revise";

interface ArtifactMutationsArgs {
  conversationId: string;
  detail: ArtifactReadResult | undefined;
  viewVersion: number | undefined;
  reviseBase: number;
  reviseIdentity: { versionEventId: string; contentHash: string } | undefined;
  renameValue: string;
  compareGeneration: MutableRefObject<number>;
  loadDetail: (artifactId: string, version?: number) => Promise<ArtifactReadResult | undefined>;
  clearTransient: () => void;
  setBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<ArtifactError | undefined>>;
  setStaleCurrent: Dispatch<SetStateAction<ArtifactVersionContent | undefined>>;
  setViewVersion: Dispatch<SetStateAction<number | undefined>>;
  setReviseBase: Dispatch<SetStateAction<number>>;
  setReviseIdentity: Dispatch<SetStateAction<{ versionEventId: string; contentHash: string } | undefined>>;
  setAccessOpen: Dispatch<SetStateAction<boolean>>;
  setMode: Dispatch<SetStateAction<PanelMode>>;
  setSelectedDraftId: Dispatch<SetStateAction<string | undefined>>;
  setShowDiff: Dispatch<SetStateAction<boolean>>;
  setCompare: Dispatch<SetStateAction<ArtifactCompareState | undefined>>;
  setDetail: Dispatch<SetStateAction<ArtifactReadResult | undefined>>;
  setRenaming: Dispatch<SetStateAction<boolean>>;
  setListStatus: Dispatch<SetStateAction<ArtifactListStatus>>;
}

/** The actions that change an artifact through the bridge: revise, lock, rename, sign, access and archive. */
export function useArtifactMutations(args: ArtifactMutationsArgs) {
  const {
    detail, viewVersion, reviseBase, reviseIdentity, renameValue, compareGeneration, loadDetail, clearTransient,
    setBusy, setError, setStaleCurrent, setViewVersion, setReviseBase, setReviseIdentity, setAccessOpen, setMode,
    setSelectedDraftId, setShowDiff, setCompare, setDetail, setRenaming, setListStatus
  } = args;
  // The version on screen by now: an answer may come long after she opened another one.
  const viewed = useRef(viewVersion);
  viewed.current = viewVersion;
  const [reviseAt, setReviseAt] = useState<{ from: number; to: number }>();
  const [isRewording, setRewording] = useState(false);
  function run<T>(action: () => Promise<ArtifactResult<T>>): Promise<T | undefined> {
    setBusy(true);
    return doing(attempt(action).then((answer) => {
      // A signature, a version, a name: ⌘Z takes none of them back, nor anything from before them.
      if (answer.ok && detail) forgetPaperSteps(detail.summary.id);
      return answer.ok ? answer.value : undefined;
    }).finally(() => setBusy(false)));
  }
  /** `quiet`: an error that is told elsewhere. */
  async function attempt<T>(action: () => Promise<ArtifactResult<T>>, quiet?: ArtifactError["code"]): Promise<ArtifactResult<T>> {
    clearTransient();
    try {
      const result = await action();
      if (!result.ok) {
        // She said no to the system's window herself.
        if (result.error.code !== quiet && (result.error.code !== "not_confirmed" || result.error.message)) setError(result.error);
        if (result.error.code === "stale_version") {
          setStaleCurrent(result.error.current);
        }
      }
      return result;
    } catch (caught) {
      const error: ArtifactError = { code: "invalid_request", message: caught instanceof Error ? caught.message : String(caught) };
      setError(error);
      return { ok: false, error };
    }
  }
  /** `at`: what of the text on screen is selected in the editor. */
  async function startRevise(at?: { from: number; to: number }): Promise<void> {
    if (!detail || detail.lifecycle !== "published" || detail.summary.archivedAt) {
      return;
    }
    setReviseAt(at);
    // Revisions build on the head; if an older version is on screen, load head first.
    if (detail.version.version !== detail.summary.headVersion) {
      const head = await loadDetail(detail.summary.id);
      if (!head || head.lifecycle !== "published" || head.summary.id !== detail.summary.id) {
        return;
      }
      setViewVersion(undefined);
      setReviseBase(head.summary.headVersion);
      setReviseIdentity(head.version);
      clearTransient();
      setAccessOpen(false);
      setMode("revise");
      return;
    }
    setReviseBase(detail.summary.headVersion);
    setReviseIdentity(detail.version);
    clearTransient();
    setAccessOpen(false);
    setMode("revise");
  }
  /** True once the new version is there. */
  async function submitRevise(content: string, note: string | undefined): Promise<boolean> {
    if (!detail || detail.lifecycle !== "published" || detail.summary.archivedAt) {
      return false;
    }
    // The same text under another number is the Draft that a file of this very edit began.
    const base = detail.version.contentHash === reviseIdentity?.contentHash ? detail.version : { ...reviseIdentity, version: reviseBase };
    const value = await run(() => window.consensus.reviseArtifact({
      conversationId: args.conversationId,
      artifactId: detail.summary.id,
      baseVersion: base.version,
      baseVersionEventId: base.versionEventId,
      baseContentHash: base.contentHash,
      content,
      note,
      // Into the Draft, which wakes nobody: she publishes it herself once she is done (the User, 2027-01-01).
      ...(detail.summary.paper ? { draft: true } : {})
    }));
    if (value) {
      setMode("view");
      setViewVersion(undefined);
      setSelectedDraftId(undefined);
      setShowDiff(false);
      setCompare(undefined);
      compareGeneration.current += 1;
      if (value.lifecycle === "published") markPaperWritten(value);
      setDetail((current) => (current?.summary.id === value.summary.id ? value : current));
      void loadDetail(value.summary.id);
    }
    return value !== undefined;
  }
  const editing: PaperEditing | undefined = detail?.lifecycle === "published" && !detail.summary.archivedAt ? {
    // Nothing else in the panel waits for it, so nothing in it goes grey.
    reword: (words, onSaved) => doing((async () => {
      const { id } = detail.summary;
      const answer = await attempt(() => window.consensus.rewordArtifact({ conversationId: args.conversationId, artifactId: id, words }), "stale_version");
      if (answer.ok) {
        const { value } = answer;
        forgetPaperSteps(id);
        if (value.lifecycle === "published") markPaperWritten(value);
        // At once: between the field gone and the new text the old one would flash.
        flushSync(() => {
          onSaved();
          // An older version she opened meanwhile stays.
          if (viewed.current !== undefined && viewed.current !== detail.version.version) return;
          setViewVersion(undefined);
          setDetail((current) => (current?.summary.id === id ? value : current));
        });
      }
      await loadDetail(id, viewed.current);
    })()),
    openWhole: (at) => void startRevise(at),
    onField: setRewording
  } : undefined;
  async function changeLocks(change: (at: ArtifactReferenceRequest) => Promise<ArtifactResult<ArtifactReadResult>>): Promise<ArtifactResult<Pick<PublishedArtifactReadResult, "locks" | "replaced">>> {
    const { id } = detail!.summary;
    // Nothing else in the panel waits for it, so nothing in it goes grey.
    const answer = await attempt(() => change({ conversationId: args.conversationId, artifactId: id }));
    const value = answer.ok && answer.value.lifecycle === "published" ? answer.value : undefined;
    if (value) {
      setDetail((current) => current?.lifecycle === "published" && current.version.versionEventId === value.version.versionEventId
        ? { ...current, summary: value.summary, locks: value.locks } : current);
    }
    void loadDetail(id, viewed.current);
    return answer.ok ? { ok: true, value: value ?? {} } : answer;
  }
  const isArchived = Boolean(detail?.summary.archivedAt);
  const locking: ArtifactLocking | undefined = detail?.lifecycle === "published" ? {
    ...(isArchived ? {} : {
      lock: ({ from, to }) => doing((async () => {
        const answer = await changeLocks((at) => window.consensus.lockArtifactText({ ...at, versionEventId: detail.version.versionEventId, from, to }));
        // The new one stands last; none, when the text was locked already.
        const lock = answer.ok ? answer.value.locks?.at(-1) : undefined;
        if (lock && !detail.locks?.some(({ id }) => id === lock.id)) addPaperStep(detail.summary.id, { kind: "lock", lockId: lock.id });
        return answer.ok;
      })()),
      unlock: (what) => doing((async () => {
        const answer = await changeLocks((at) => window.consensus.unlockArtifactText({ ...at, ...what }));
        // All that one press took off or split is named by any of them (userLocks.ts).
        const gone = answer.ok ? answer.value.replaced?.locks[0] : undefined;
        if (gone) addPaperStep(detail.summary.id, { kind: "lock", lockId: gone.id });
        return answer.ok;
      })())
    }),
    seen: () => void window.consensus.artifactRestoredSeen({ conversationId: args.conversationId, artifactId: detail.summary.id })
  } : undefined;
  /** False when it can be asked for again: she said no, a member's question stands in the way, the server did not answer, or the call itself failed. */
  async function undoLock(lockId: string): Promise<boolean> {
    let isRefused = false;
    const answer = await changeLocks(async (at) => {
      const result = await window.consensus.undoArtifactLock({ ...at, lockId });
      isRefused = !result.ok && result.error.code === "invalid_request";
      return result;
    });
    return answer.ok || isRefused;
  }
  async function submitRename(): Promise<void> {
    if (!detail || detail.summary.archivedAt) {
      return;
    }
    const value = await run(() => window.consensus.renameArtifact({
      conversationId: args.conversationId,
      artifactId: detail.summary.id,
      newName: renameValue
    }));
    if (value) {
      setRenaming(false);
      void loadDetail(detail.summary.id, viewVersion);
    }
  }
  async function submitSign(): Promise<void> {
    if (!detail || detail.lifecycle !== "published" || detail.summary.archivedAt) {
      return;
    }
    const value = await run(() => window.consensus.signArtifact({
      conversationId: args.conversationId,
      artifactId: detail.summary.id,
      version: detail.version.version,
      versionEventId: detail.version.versionEventId,
      contentHash: detail.version.contentHash
    }));
    if (value) {
      void loadDetail(detail.summary.id, viewVersion);
    }
  }
  async function submitAccess(values: ArtifactAccessValues): Promise<boolean> {
    if (!detail || detail.summary.archivedAt) {
      return false;
    }
    const value = await run(() => window.consensus.updateArtifactAccess({
      conversationId: args.conversationId,
      artifactId: detail.summary.id,
      ...values
    }));
    if (value) {
      setDetail((current) => current && current.summary.id === value.id ? { ...current, summary: value } : current);
      void loadDetail(detail.summary.id, viewVersion);
      return true;
    }
    void loadDetail(detail.summary.id, viewVersion);
    return false;
  }
  async function submitArchived(archived: boolean): Promise<void> {
    if (!detail) {
      return;
    }
    const value = await run(() => window.consensus.setArtifactArchived({
      conversationId: args.conversationId,
      artifactId: detail.summary.id,
      archived
    }));
    if (value) {
      setListStatus(archived ? "archived" : "active");
      setMode("view");
      setRenaming(false);
      setAccessOpen(false);
      clearTransient();
      setDetail((current) => current && current.summary.id === value.id ? { ...current, summary: value } : current);
      void loadDetail(detail.summary.id, viewVersion);
    }
  }
  return { run, attempt, startRevise, submitRevise, reviseAt, isRewording, locking, editing, undoLock, submitRename, submitSign, submitAccess, submitArchived };
}
