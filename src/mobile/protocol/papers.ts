import type { OpenSignRequest, PaperOnPage, PaperSignRequest, RemovedQuestion } from "../../shared/types";
import { count, list, moment, name, oneOf, shape, words } from "./read";

/** The papers of a chat she is asked to sign. */
export const readSignRequests = list(shape<OpenSignRequest>({
  artifactId: name, name: words, request: shape<PaperSignRequest>({ id: name, version: count, versionEventId: name, by: name, at: moment }, {})
}, {}));

/** Where the papers of a chat stand. */
export const readPapersOnPage = list(shape<PaperOnPage>({ artifactId: name, headVersion: count, status: oneOf("draft", "published", "signed") }, {
  removed: list(shape<Omit<RemovedQuestion, "was">>({ id: name, question: words, answer: words, by: name, at: moment }, {}))
}));
