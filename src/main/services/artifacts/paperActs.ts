import type {
  AnswerDecisionRequest, ArtifactReadResult, ArtifactResult, ArtifactSummary, AskPaperSignatureRequest, DecidePaperChangeRequest, DeclinePaperSignatureRequest,
  PublishPaperRequest, SetPaperSignableRequest
} from "../../../shared/types";
import { invalid } from "./results";

const NOT_YET = "This is not built yet.";

/** What is done to where a paper stands (shared/types/papers.ts). */
export class PaperActs {
  async answerDecision(_actor: string, _request: AnswerDecisionRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return invalid(NOT_YET);
  }

  async publishDraft(_actor: string, _request: PublishPaperRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return invalid(NOT_YET);
  }

  async setSignable(_actor: string, _request: SetPaperSignableRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return invalid(NOT_YET);
  }

  async askSignature(_actor: string, _request: AskPaperSignatureRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return invalid(NOT_YET);
  }

  async declineSignature(_actor: string, _request: DeclinePaperSignatureRequest): Promise<ArtifactResult<ArtifactSummary>> {
    return invalid(NOT_YET);
  }

  async decideChange(_actor: string, _request: DecidePaperChangeRequest): Promise<ArtifactResult<ArtifactReadResult>> {
    return invalid(NOT_YET);
  }
}
