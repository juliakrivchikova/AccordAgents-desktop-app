import {
  APP_ARTIFACT_DRAFT_LIST_TOOL, APP_ARTIFACT_DRAFT_READ_TOOL, APP_ARTIFACT_DRAFT_REPLACE_TOOL, APP_ARTIFACT_DRAFT_SAVE_TOOL,
  APP_ARTIFACT_DRAFT_SET_ROSTER_TOOL, APP_ARTIFACT_DRAFT_SUBMIT_TOOL, APP_ARTIFACT_DRAFT_WITHDRAW_TOOL, APP_ARTIFACT_PUBLISH_TOOL
} from "./toolNames";
import type { AppMcpToolContract } from "./types";
import { artifactRef, NOTE_STAYS } from "./artifactTools";

/** Drafts of documents, and publishing them. */
export const ARTIFACT_DRAFT_TOOLS: readonly AppMcpToolContract[] = [
  {
    name: APP_ARTIFACT_DRAFT_LIST_TOOL,
    policyOrder: 21,
    effect: "app-managed",
    desktop: {
      "title": "List Proposals",
      "description": "List the proposals of a paper: the texts its signers propose for a version, each with the version it is for (forVersion). They stay with that version once it is out. While an Accord's proposals are collected, one that was not shared with you comes without its text, and one still being written does not come at all.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef()
        }
      },
      "annotations": {
        "readOnlyHint": true,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_ARTIFACT_DRAFT_READ_TOOL,
    policyOrder: 22,
    effect: "app-managed",
    desktop: {
      "title": "Read a Proposal",
      "description": "Read one proposal. An Accord's is read by its author, by the readers the author named, and by the User.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "draftId": {
            "type": "string"
          }
        },
        "required": [
          "draftId"
        ]
      },
      "annotations": {
        "readOnlyHint": true,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_ARTIFACT_DRAFT_SAVE_TOOL,
    policyOrder: 23,
    effect: "app-managed",
    desktop: {
      "title": "Write a Proposal",
      "description": "Write your own proposal for the next version of a paper: a whole text of it, which the members who write the paper read before they change it. Only its signers propose, each one proposal a version; while an Accord collects, those its roster names. Ask User nothing in it with decision blocks: what you want her to decide you say in plain words. Pass expectedEditRevision=0 to start one and a stable operationId for retries, then submit it with app_paper_proposal_submit. readers matter only while an Accord collects, where they must satisfy the paper's policy; else the whole chat reads it.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "draftId": {
            "type": "string"
          },
          "expectedEditRevision": {
            "type": "integer",
            "minimum": 0
          },
          "content": {
            "type": "string"
          },
          "readers": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "operationId": {
            "type": "string"
          }
        },
        "required": [
          "expectedEditRevision",
          "content",
          "readers",
          "operationId"
        ]
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_ARTIFACT_DRAFT_SUBMIT_TOOL,
    policyOrder: 24,
    effect: "app-managed",
    desktop: {
      "title": "Submit a Proposal",
      "description": "Submit the proposal you wrote. It does not change any more: replace or withdraw it instead.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "draftId": {
            "type": "string"
          },
          "expectedEditRevision": {
            "type": "integer",
            "minimum": 1
          },
          "operationId": {
            "type": "string"
          }
        },
        "required": [
          "draftId",
          "expectedEditRevision",
          "operationId"
        ]
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_ARTIFACT_DRAFT_REPLACE_TOOL,
    policyOrder: 25,
    effect: "app-managed",
    desktop: {
      "title": "Replace a Proposal",
      "description": "Write another text in the place of the proposal you submitted for the next version. The old one stays until you submit the new one with app_paper_proposal_submit.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "supersedesDraftId": {
            "type": "string"
          },
          "content": {
            "type": "string"
          },
          "readers": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "operationId": {
            "type": "string"
          }
        },
        "required": [
          "supersedesDraftId",
          "content",
          "readers",
          "operationId"
        ]
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_ARTIFACT_DRAFT_WITHDRAW_TOOL,
    policyOrder: 26,
    effect: "app-managed",
    desktop: {
      "title": "Withdraw a Proposal",
      "description": "Withdraw the proposal you submitted for the next version. It stays in the list as withdrawn.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "draftId": {
            "type": "string"
          },
          "operationId": {
            "type": "string"
          }
        },
        "required": [
          "draftId",
          "operationId"
        ]
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_ARTIFACT_DRAFT_SET_ROSTER_TOOL,
    policyOrder: 27,
    effect: "app-managed",
    desktop: {
      "title": "Set Who Proposes",
      "description": "Owner only, while proposals are collected: who proposes and who reads each proposal. Pass the roster revision you read and a stable operationId.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "allowedDraftAuthors": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "requiredDraftAuthors": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "audiencePolicyByAuthor": {
            "type": "object",
            "additionalProperties": {
              "type": "object",
              "additionalProperties": false,
              "properties": {
                "allowedReaders": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                },
                "requiredReaders": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                }
              },
              "required": [
                "allowedReaders",
                "requiredReaders"
              ]
            },
            "description": "Per-author reader policy. The User and draft author are always implicit readers."
          },
          "expectedDraftRosterRevision": {
            "type": "integer",
            "minimum": 0
          },
          "operationId": {
            "type": "string"
          }
        },
        "required": [
          "allowedDraftAuthors",
          "requiredDraftAuthors",
          "audiencePolicyByAuthor",
          "expectedDraftRosterRevision",
          "operationId"
        ]
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_ARTIFACT_PUBLISH_TOOL,
    policyOrder: 28,
    effect: "app-managed",
    desktop: {
      "title": "Publish Paper",
      "description": "Publish the Draft of a paper as its next version, which then holds and can be signed. Publish once you have dealt with everything User sent and nothing else has to change; with a change to make, pass publish: true to app_paper_revise instead. It is refused while the Draft asks the User a question she has not answered, asks her to change locked text, lacks a picture it shows, or holds an answer she picked and has not sent: the refusal names each. Publishing signs nothing. Owner and contributors only. " +
        "For an Accord's paper write its first text with app_paper_revise and publish that; content, requiredSigners, sources and operationId are for publishing a first text in one step, as sessions of before do.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "versionEventId": {
            "type": "string",
            "description": "The Draft you read or wrote last: refused when it was changed since."
          },
          "note": {
            "type": "string",
            "description": "One or two sentences for User, in her language, about the version as it is now: what was decided and what changed since the one before. She reads it on the card that asks her to sign, and the notes of the Draft's changes are out of date by then." + NOTE_STAYS
          },
          "content": {
            "type": "string"
          },
          "requiredSigners": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "sources": {
            "type": "array",
            "items": {
              "type": "object",
              "additionalProperties": false,
              "properties": {
                "draftId": {
                  "type": "string"
                },
                "disposition": {
                  "type": "string",
                  "enum": [
                    "considered",
                    "excluded"
                  ]
                },
                "exclusionRationale": {
                  "type": "string"
                }
              },
              "required": [
                "draftId",
                "disposition"
              ]
            }
          },
          "operationId": {
            "type": "string"
          }
        },
        "required": [
          "note"
        ]
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false
      }
    },
  }
];
