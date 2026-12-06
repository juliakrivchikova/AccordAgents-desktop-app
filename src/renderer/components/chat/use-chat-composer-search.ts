import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type {
  PluginCatalogItem,
  RepoFileSearchResult,
  UserSkillSummary,
  UserSkillTargetSummary
} from "../../../shared/types";
import type { ChatComposerSearchSource } from "./chat-composer-mentions-types";

// A failed search still answers, so the menu opens with prompts and no target.
const NO_SLASH_TARGET: UserSkillTargetSummary = { participantIds: [], providerKinds: [], hasClearTargets: false };
// The whole list for the target, filtered here: initials ("/ocgr") and the
// group counts need every skill (main's cap, userSkills.ts MAX_LIMIT).
const SLASH_SEARCH_LIMIT = 500;

/** The "#" popover's repo file search while typing (debounced; a later request drops an earlier answer). */
export function useChatComposerFileSearch(args: {
  fileQuery: string | undefined;
  fileSearchAvailable: boolean;
  searchSource: ChatComposerSearchSource;
  fileSearchRequestRef: MutableRefObject<number>;
  setFileOptions: Dispatch<SetStateAction<RepoFileSearchResult[]>>;
  setFileIndex: Dispatch<SetStateAction<number>>;
}): void {
  const { fileQuery, fileSearchAvailable, searchSource, fileSearchRequestRef, setFileOptions, setFileIndex } = args;
  useEffect(() => {
    if (fileQuery === undefined || !fileSearchAvailable) {
      setFileOptions([]);
      return;
    }
    const requestId = fileSearchRequestRef.current + 1;
    fileSearchRequestRef.current = requestId;
    const timeout = window.setTimeout(() => {
      const request = searchSource.type === "conversation"
        ? {
            conversationId: searchSource.conversationId ?? "",
            query: fileQuery,
            limit: 50
          }
        : {
            repoPath: searchSource.repoPath ?? "",
            query: fileQuery,
            limit: 50
          };
      void window.consensus.searchRepoFiles(request).then((results) => {
        if (fileSearchRequestRef.current === requestId) {
          setFileOptions(results);
          setFileIndex(0);
        }
      }).catch(() => {
        if (fileSearchRequestRef.current === requestId) {
          setFileOptions([]);
        }
      });
    }, 200);
    return () => window.clearTimeout(timeout);
  }, [fileQuery, fileSearchAvailable, searchSource]);
}

/** The "/" menu's skill and plugin search for the draft's target (debounced; a reply after Esc or a new target is stale). */
export function useChatComposerSlashSearch(args: {
  slashSearchContent: string | undefined;
  slashSearchKey: string | undefined;
  skillSearchAvailable: boolean;
  searchSource: ChatComposerSearchSource;
  skillSearchRequestRef: MutableRefObject<number>;
  setSkillOptions: Dispatch<SetStateAction<UserSkillSummary[]>>;
  setPluginOptions: Dispatch<SetStateAction<PluginCatalogItem[]>>;
  setSkillTarget: Dispatch<SetStateAction<UserSkillTargetSummary | undefined>>;
  setSlashResultKey: Dispatch<SetStateAction<string | undefined>>;
}): void {
  const {
    slashSearchContent, slashSearchKey, skillSearchAvailable, searchSource, skillSearchRequestRef,
    setSkillOptions, setPluginOptions, setSkillTarget, setSlashResultKey
  } = args;
  useEffect(() => {
    if (slashSearchContent === undefined || !skillSearchAvailable) {
      setSkillOptions([]);
      setPluginOptions([]);
      setSkillTarget(undefined);
      return;
    }
    const requestId = skillSearchRequestRef.current + 1;
    skillSearchRequestRef.current = requestId;
    const timeout = window.setTimeout(() => {
      const search = { query: "", content: slashSearchContent, limit: SLASH_SEARCH_LIMIT };
      const source = searchSource;
      const request = source.type === "conversation"
        ? { ...search, conversationId: source.conversationId ?? "" }
        : { ...search, repoPath: source.repoPath, participants: source.participants, assistantProviderKind: source.assistantProviderKind };
      // Both lists land together: the target opens the menu, which must not
      // say "No matches" while the plugins are still on their way.
      void Promise.allSettled([window.consensus.searchUserSkills(request), window.consensus.listPlugins(request)]).then(([skills, plugins]) => {
        if (skillSearchRequestRef.current !== requestId) {
          return;
        }
        setSkillOptions(skills.status === "fulfilled" ? skills.value.skills : []);
        setSkillTarget(skills.status === "fulfilled" ? skills.value.target : NO_SLASH_TARGET);
        setPluginOptions(plugins.status === "fulfilled" ? plugins.value.plugins : []);
        setSlashResultKey(slashSearchKey);
      });
    }, 200);
    return () => {
      window.clearTimeout(timeout);
      // A reply still on its way after Esc or a new target is stale.
      skillSearchRequestRef.current += 1;
    };
  }, [slashSearchKey, skillSearchAvailable]);
}
