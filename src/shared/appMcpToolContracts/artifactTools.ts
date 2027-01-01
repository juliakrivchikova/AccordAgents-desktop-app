import {
  APP_ARTIFACT_ADD_FILE_TOOL, APP_ARTIFACT_CREATE_TOOL, APP_ARTIFACT_DIFF_TOOL, APP_ARTIFACT_LIST_TOOL, APP_ARTIFACT_READ_FILE_TOOL, APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_RENAME_TOOL, APP_ARTIFACT_REQUEST_CHANGE_TOOL,
  APP_ARTIFACT_REVISE_TOOL, APP_ARTIFACT_SET_ACCESS_TOOL, APP_ARTIFACT_SET_ARCHIVED_TOOL, APP_ARTIFACT_SET_RATIONALE_TOOL, APP_ARTIFACT_SIGN_TOOL
} from "./toolNames";
import type { AppMcpToolContract } from "./types";

/** How an artifact tool names its artifact: by id, or by its current name. */
export function artifactRef(): Record<string, { type: "string"; description: string }> {
  return {
    artifactId: { type: "string", description: "Stable paper id. Preferred: it survives renames." },
    name: { type: "string", description: "Current paper name (case-insensitive) as an alternative to artifactId." }
  };
}

/** How a member asks the User inside a paper (decisionCards.ts). The example is what small models follow: from the words alone they wrote the question as plain text. */
const DECISION_HELP = "A question the User has to decide goes into the text as a decision block, right under the words it is about, never as plain text:\n" +
  "```decision\nid: file-format\nquestion: Which format should the file have?\noption: Markdown | Opens in any editor\noption: PDF | Easy to send, hard to edit\nrecommended: 1\n```\n" +
  "She sees a card there, picks an option (2 to 12, each with what choosing it means) or answers in her own words, and the answer comes to you as her message. " +
  "The id is the block's own and stays the same in every version; recommended is the number of the option you advise, if any. " +
  "Use it when several things have to be decided or one needs the text around it; a single short question stays an ordinary question in the chat.";
/** How a picture gets into the text (paperFiles.ts). */
const PICTURE_HELP = " A picture stands in the text where the text names it, as ![what it shows](file name.png); the file itself is put into the paper with app_paper_add_file, before or after.";
/** Said again where the text is written: the description above is read long before. */
const CONTENT_QUESTIONS = " What the User has to decide is asked in it with decision blocks (see app_paper_create).";

/** Documents of the chat. */
export const ARTIFACT_TOOLS: readonly AppMcpToolContract[] = [
  {
    name: APP_ARTIFACT_LIST_TOOL,
    policyOrder: 12,
    effect: "app-managed",
    desktop: {
      "title": "List Papers",
      "description": "List this chat's papers as lightweight summaries (id, name, current version, approval state, owner/contributors, last-updated) WITHOUT contents. Papers are durable shared work products (plans, QA checklists, specs, todo lists — any name works). They were called artifacts before: the tools' names and links still say artifact, and User may too; when you write to User, call one a paper, in User's language (its word for a paper one signs), not a document or an artifact. Reference one in chat as [name](#artifact:<id>); the link always shows the paper's current name and never embeds its body. Pass conversationId to list the papers of another chat of this chat's project (a search hit's conversationId): reading only.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "conversationId": {
            "type": "string",
            "description": "Optional id of another chat of this chat's project (a search hit's conversationId; this chat when omitted). Reading only: what was published there is read; a draft its members keep among themselves is not."
          }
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
    name: APP_ARTIFACT_READ_TOOL,
    policyOrder: 13,
    effect: "app-managed",
    desktop: {
      "title": "Read Paper",
      "description": "Read one paper. Published papers return the current version by default; collecting papers return only drafts visible to the caller plus durable draft progress. Set includeHistory for published version metadata. lockedText lists the text the User locked, each with its id: only the User lets it change, a revision must keep it exactly as it is, and app_paper_request_change asks her to let a piece of it change; lockedTextRequests lists what is asked about it, each open or decided. decisions lists the questions the current version asks her, each open or decided with her answer. files lists the pictures of its text and the files attached to it: app_paper_read_file reads one. Pass conversationId to read a paper of another chat of this chat's project (a published one, as its members agreed it; a text beyond about 300 KB is cut, and says so): reading only.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "conversationId": {
            "type": "string",
            "description": "Optional id of another chat of this chat's project (a search hit's conversationId; this chat when omitted). Reading only: what was published there is read; a draft its members keep among themselves is not."
          },
          ...artifactRef(),
          "version": {
            "type": "integer",
            "minimum": 1,
            "description": "Specific version to read. Defaults to the current version."
          },
          "includeHistory": {
            "type": "boolean",
            "description": "Also return version history metadata (no contents)."
          }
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
    name: APP_ARTIFACT_DIFF_TOOL,
    policyOrder: 14,
    effect: "app-managed",
    desktop: {
      "title": "Compare Paper Versions",
      "description": "Return a unified line diff between two versions of a paper instead of both full bodies. Pass conversationId for a paper of another chat of this chat's project: reading only.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "conversationId": {
            "type": "string",
            "description": "Optional id of another chat of this chat's project (a search hit's conversationId; this chat when omitted). Reading only: what was published there is read; a draft its members keep among themselves is not."
          },
          ...artifactRef(),
          "fromVersion": {
            "type": "integer",
            "minimum": 1
          },
          "toVersion": {
            "type": "integer",
            "minimum": 1
          }
        },
        "required": [
          "fromVersion",
          "toVersion"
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
    name: APP_ARTIFACT_CREATE_TOOL,
    policyOrder: 15,
    effect: "app-managed",
    desktop: {
      "title": "Create Paper",
      "description": "Create a durable paper: a text of this chat with versions and sign-off. When you write to User, call it a paper, in User's language (its word for a paper one signs), not a document or an artifact. Omit initialState (or use published) for an ordinary v1 paper. Use collecting_drafts with a roster, per-author audience policy, and stable operationId to collect private drafts before publishing v1. " +
        DECISION_HELP + PICTURE_HELP,
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "name": {
            "type": "string",
            "description": "Unique human-readable name within this chat (renameable later)."
          },
          "subject": {
            "type": "string",
            "description": "What this paper answers or is about, shown above its text to everyone who reads or signs it. Set only here, never changed later, not part of what is signed. For example a review: the PR link and commit hash; a plan: what it plans. Omit when it would repeat the name."
          },
          "initialState": {
            "type": "string",
            "enum": [
              "published",
              "collecting_drafts"
            ]
          },
          "content": {
            "type": "string",
            "description": "Free-form text content of version 1. Required for published; omit while collecting drafts." + CONTENT_QUESTIONS
          },
          "note": {
            "type": "string",
            "description": "Optional short note describing version 1."
          },
          "contributors": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "Members allowed to revise/rename (owner always can)."
          },
          "requiredSigners": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "Members whose signatures approve a version. Only they and User can sign."
          },
          "labels": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "Optional free-form labels; never required, never a fixed set."
          },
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
          "operationId": {
            "type": "string",
            "description": "Stable retry key. Required for collecting_drafts."
          }
        },
        "required": [
          "name"
        ],
        "allOf": [
          {
            "if": {
              "properties": {
                "initialState": {
                  "const": "collecting_drafts"
                }
              },
              "required": [
                "initialState"
              ]
            },
            "then": {
              "required": [
                "allowedDraftAuthors",
                "requiredDraftAuthors",
                "audiencePolicyByAuthor",
                "operationId"
              ],
              "not": {
                "anyOf": [
                  {
                    "required": [
                      "content"
                    ]
                  },
                  {
                    "required": [
                      "note"
                    ]
                  },
                  {
                    "required": [
                      "requiredSigners"
                    ]
                  }
                ]
              }
            },
            "else": {
              "required": [
                "content"
              ],
              "not": {
                "anyOf": [
                  {
                    "required": [
                      "allowedDraftAuthors"
                    ]
                  },
                  {
                    "required": [
                      "requiredDraftAuthors"
                    ]
                  },
                  {
                    "required": [
                      "audiencePolicyByAuthor"
                    ]
                  },
                  {
                    "required": [
                      "operationId"
                    ]
                  }
                ]
              }
            }
          }
        ]
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": false,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_ARTIFACT_REVISE_TOOL,
    policyOrder: 16,
    effect: "app-managed",
    desktop: {
      "title": "Revise Paper",
      "description": "Create the next version of a paper. Change only what has to change, with edits: each replaces one piece of the text, several in one call, and everything else stays as it is. Pass content, the complete new text, only when most of it changes. You MUST pass baseVersion = the version your edit is based on; if someone else already revised it you get a stale_version error carrying the current version and its content — redo your edit on top of that and retry. Nothing is ever silently overwritten. Only the owner and contributors can revise. Text the User locked (lockedText in a read) stays exactly as it is and in its place: a revision that changes, moves out or removes it is refused with text_locked, which names the exact words. If its words really have to change, publish the rest and ask her for those words with app_paper_request_change. A question to the User (a decision block, see app_paper_create) may be added, changed or removed while it is open; one she has answered stays as it is, or the revision is refused with decision_made. New versions start unsigned. The answer names the new version without repeating its text.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "baseVersion": {
            "type": "integer",
            "minimum": 1,
            "description": "The version this edit was based on (optimistic concurrency guard)."
          },
          "baseVersionEventId": {
            "type": "string",
            "description": "Immutable version identity returned when reading the base revision."
          },
          "baseContentHash": {
            "type": "string",
            "description": "SHA-256 hash of the base revision you read; guards against renumbered offline revisions."
          },
          "edits": {
            "type": "array",
            "minItems": 1,
            "items": {
              "type": "object",
              "additionalProperties": false,
              "properties": {
                "oldText": {
                  "type": "string",
                  "description": "The piece to replace, exactly as it is written in the content of baseVersion (Markdown marks and line breaks too), with enough of the text around it to stand there only once. Otherwise nothing is saved and the answer says which piece and why."
                },
                "newText": {
                  "type": "string",
                  "description": "What comes in its place; empty takes the piece out. To add text, repeat oldText with the new text beside it."
                }
              },
              "required": ["oldText", "newText"]
            },
            "description": "The pieces of the text to change. Each oldText is looked for in baseVersion itself, not in what another edit of this call makes of it; two edits never share text. Use this or content, not both." + CONTENT_QUESTIONS
          },
          "content": {
            "type": "string",
            "description": "The complete new text of the next version, instead of edits." + CONTENT_QUESTIONS
          },
          "note": {
            "type": "string",
            "description": "Optional short note describing the change."
          }
        },
        "required": [
          "baseVersion"
        ]
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": false,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_ARTIFACT_ADD_FILE_TOOL,
    policyOrder: 16.6,
    effect: "app-managed",
    desktop: {
      "title": "Add a File to a Paper",
      "description": "Put a file into a paper: a picture its text shows (a screenshot where it helps the User understand), or a file attached to it, listed under the text and opened from there. Any type, up to 25 MB; PNG, JPEG, WebP, GIF and SVG can stand in the text. The answer gives the name the file has in the paper (a number is added when another file has that name) and, for a picture, the markdown that shows it: put it into the text with app_paper_revise. A text may name the picture before the file is added. Adding a file makes no new version. Owner and contributors only; the User alone removes files.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "sourcePath": {
            "type": "string",
            "description": "Path of the file inside the selected repository, absolute or relative to it. A file from elsewhere: copy it into the repository first, and delete the copy afterwards."
          },
          "filename": {
            "type": "string",
            "description": "Name to show, with its extension. Defaults to the file's own name. Give a readable one: the User sees it."
          }
        },
        "required": [
          "sourcePath"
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
    name: APP_ARTIFACT_READ_FILE_TOOL,
    policyOrder: 13.5,
    effect: "app-managed",
    desktop: {
      "title": "Read a File of a Paper",
      "description": "Read a picture or an attached file of a paper (files in app_paper_read): a picture comes as an image, a text file as its text, any other file as a path on this device. Pass conversationId for a paper of another chat of this chat's project.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "conversationId": {
            "type": "string",
            "description": "Optional id of another chat of this chat's project (this chat when omitted)."
          },
          ...artifactRef(),
          "file": {
            "type": "string",
            "description": "The file's name in the paper, or its id."
          }
        },
        "required": [
          "file"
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
    name: APP_ARTIFACT_REQUEST_CHANGE_TOOL,
    policyOrder: 16.5,
    effect: "app-managed",
    desktop: {
      "title": "Ask to Change Locked Text",
      "description": "Ask the User to let a piece of text she locked in a paper change. Ask only for the words that have to change: oldText, the piece as it is written now, and newText, what comes in its place. She sees the change in the place of that text in the paper, compared with the text as it is now, and allows it or keeps the text as it is, and may write what is wrong with the change; the answer comes to you as her message, so do not ask her in the chat too. When she kept the text and it still has to change, ask for another wording, not for the same one again. For another place call this again: each place has its own request, and one can be allowed while another is not. Once she allows it, the app itself puts newText in the place of oldText, word for word, as the next version of the paper, and her message tells you which: never make that change yourself. The lock stays on the new text. Ask only when locked text really has to change; everything outside it you change with app_paper_revise without asking. Asking again about the same words replaces what you asked before. To take a request back, pass withdraw: true and its requestId. Owner and contributors only.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "oldText": {
            "type": "string",
            "description": "The piece of the locked text that would change, exactly as it is written in the current version (Markdown marks too), with enough of the text around it to stand in the paper only once: a phrase or a line, not the whole locked text."
          },
          "newText": {
            "type": "string",
            "description": "What comes in the place of oldText, in Markdown; empty takes the piece out. To add text, repeat oldText with the new text beside it."
          },
          "reason": {
            "type": "string",
            "description": "Why it has to change, in a sentence or two, in the User's language: she reads it on the card."
          },
          "withdraw": {
            "type": "boolean",
            "description": "Take back a request she has not answered: pass its requestId."
          },
          "requestId": {
            "type": "string",
            "description": "With withdraw: the request (lockedTextRequests in app_paper_read)."
          },
          "lockedTextId": {
            "type": "string",
            "description": "Only when this tool tells you that the User's server is older: the id of the locked text (lockedText in app_paper_read), with newText as the whole of it after the change and without oldText."
          }
        }
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": false,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_ARTIFACT_RENAME_TOOL,
    policyOrder: 17,
    effect: "app-managed",
    desktop: {
      "title": "Rename Paper",
      "description": "Change a paper's display name. Label-only: no new version, signatures intact, and existing [..](#artifact:<id>) references keep working and show the new name. The freed name may be reused by a different paper without redirecting old references. Owner and contributors only.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "newName": {
            "type": "string",
            "description": "New unique name within this chat."
          }
        },
        "required": [
          "newName"
        ]
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": false,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_ARTIFACT_SIGN_TOOL,
    policyOrder: 18,
    effect: "app-managed",
    desktop: {
      "title": "Sign Paper Version",
      "description": "Sign a specific version (defaults to current) to record your approval. Only members of the paper's required-signer set can sign; User can sign any paper unasked, and then counts among that version's signers. A signature sticks to the version it was made on; later revisions start unsigned while earlier signatures stay in history. The paper is fully approved when every required signer has signed the current version.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "version": {
            "type": "integer",
            "minimum": 1,
            "description": "Version to sign. Defaults to the current version."
          },
          "versionEventId": {
            "type": "string",
            "description": "Immutable version identity returned by app_paper_read. Send it with contentHash to bind approval to the text you reviewed."
          },
          "contentHash": {
            "type": "string",
            "description": "SHA-256 content hash returned by app_paper_read; a mismatch rejects the signature."
          }
        }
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
    name: APP_ARTIFACT_SET_ACCESS_TOOL,
    policyOrder: 19,
    effect: "app-managed",
    desktop: {
      "title": "Manage Paper Access",
      "description": "Owner-only: transfer ownership, or replace the contributor set, required-signer set, or labels. Omitted fields stay unchanged; provided arrays replace the existing set.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "owner": {
            "type": "string",
            "description": "New owner (must be a chat member)."
          },
          "contributors": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "Replacement contributor set."
          },
          "requiredSigners": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "Replacement required-signer set."
          },
          "labels": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "Replacement label list."
          }
        }
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": false,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_ARTIFACT_SET_ARCHIVED_TOOL,
    policyOrder: 20,
    effect: "app-managed",
    desktop: {
      "title": "Archive Paper",
      "description": "Archive or restore one paper without deleting versions, drafts, signatures, or stable links. Archived papers stay readable and appear under the Archived tab. User or owner only.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "archived": {
            "type": "boolean",
            "description": "true archives the paper; false restores it to Active."
          }
        },
        "required": [
          "archived"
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
    name: APP_ARTIFACT_SET_RATIONALE_TOOL,
    policyOrder: 20.5,
    effect: "app-managed",
    desktop: {
      "title": "Set Paper Rationale",
      "description": "Set the rationale of a published paper: what its content rests on (evidence, links, how each concern was handled). It is the paper's own field, shown under the content as its Details: nobody signs it, it is not part of any version, and changing it keeps every signature. Replaces the whole rationale; an empty one clears it. Owner and contributors only.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "rationale": {
            "type": "string",
            "description": "The whole rationale, in Markdown; empty clears it."
          }
        },
        "required": [
          "rationale"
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
