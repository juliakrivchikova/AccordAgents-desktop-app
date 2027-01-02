import {
  APP_ARTIFACT_ADD_FILE_TOOL, APP_ARTIFACT_CREATE_TOOL, APP_ARTIFACT_DIFF_TOOL, APP_ARTIFACT_LIST_TOOL, APP_ARTIFACT_READ_FILE_TOOL, APP_ARTIFACT_READ_TOOL, APP_ARTIFACT_RENAME_TOOL, APP_ARTIFACT_REQUEST_CHANGE_TOOL,
  APP_ARTIFACT_REQUEST_SIGNATURE_TOOL, APP_ARTIFACT_REVISE_TOOL, APP_ARTIFACT_SET_ACCESS_TOOL, APP_ARTIFACT_SET_ARCHIVED_TOOL, APP_ARTIFACT_SET_RATIONALE_TOOL, APP_ARTIFACT_SET_SIGNABLE_TOOL, APP_ARTIFACT_SIGN_TOOL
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
  "The id is the block's own. A question is never reworded, not even while it is open: take it out and ask a new one with a new id. An answered question stays where it is: its card shows her answer, which is part of what is signed. Only one that lost its point, as when User decided otherwise since, is taken out, an answered one too: say why in the note. recommended is the number of the option you advise, if any. " +
  "When she has to see the options to choose (mockups, icons, layouts), end each option with its picture, in the option's own line: `option: Bar at the bottom | Always in sight | ![Bar at the bottom](bar.png)`. She then chooses by the pictures, right on the card; the words stay, for her answer is recorded by them. The file is put into the paper as any picture of it (app_paper_add_file); her phone shows one up to 4 MB. " +
  "Use it when several things have to be decided or one needs the text around it; a single short question that belongs to no paper is asked in the chat instead.";
/** How a picture gets into the text (paperFiles.ts). */
const PICTURE_HELP = " A picture stands in the text where the text names it, as ![what it shows](file name.png); the file itself is put into the paper with app_paper_add_file, before or after.";
/** Said again where the text is written: the description above is read long before. */
const CONTENT_QUESTIONS = " What the User has to decide is asked in it with decision blocks (see app_paper_create).";

/** What a note said of a Draft is still read once that Draft is a version. */
export const NOTE_STAYS = " Never write in it that the paper is a Draft, or that it waits for an answer or a signature: the note stays with the version.";

/** Documents of the chat. */
export const ARTIFACT_TOOLS: readonly AppMcpToolContract[] = [
  {
    name: APP_ARTIFACT_LIST_TOOL,
    policyOrder: 12,
    effect: "app-managed",
    desktop: {
      "title": "List Papers",
      "description": "List this chat's papers as lightweight summaries (id, name, current version, approval state, owner/contributors, last-updated) WITHOUT contents. Papers are durable shared work products (plans, QA checklists, specs, todo lists — any name works). They were called artifacts before: links still say artifact, and User may too; when you write to User, call one a paper, in User's language (its word for a paper one signs), not a document or an artifact. Reference one in chat as [name](#artifact:<id>); the link always shows the paper's current name and never embeds its body. Pass conversationId to list the papers of another chat of this chat's project (a search hit's conversationId): reading only.",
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
      "description": "Read one paper: its text as it stands now, and where it stands. status is Draft (nobody signs it, and it has no number), Published or Signed; inForce is the version that holds now, also beside a Draft. For a Draft, canPublish says whether it can be published, and blockedBy what keeps it from that. " +
        "To find your way in a long paper, or to change one place of it, read a part: outline gives the headings alone, section the text under one heading, words the places where some words stand. A part comes as it is written, with the locked text, the questions, the requests and the pictures of that part only, and you can change it at once with the edits of app_paper_revise. A part is never enough to sign: a signature says that you have read the whole text. " +
        "A paper whose proposals are still collected returns those you may see and who still has to propose. Set includeHistory for the versions' metadata. lockedText lists the text the User locked, each with its id: only the User lets it change, a revision must keep it exactly as it is, and app_paper_request_change asks her to let a piece of it change; lockedTextRequests lists what is asked about it, each open or decided. decisions lists the questions the text asks her, each open or decided with her answer; an answer with sent: false she has picked and not sent, so she may still change it: take it into account in what you tell her, and change the text by it only once she sends it or tells you to; until then sentBefore is what holds. files lists the pictures the text shows and the files attached to it: app_paper_read_file reads one. Pass conversationId to read a paper of another chat of this chat's project (a published one, as its members agreed it; a text beyond about 300 KB is cut, and says so): reading only.",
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
            "description": "A published version to read. Omit it for the text as it stands now."
          },
          "outline": {
            "type": "boolean",
            "description": "Only the headings of the text, each with its line and length."
          },
          "section": {
            "type": "string",
            "description": "Only the text under this heading, its subsections too. When several headings read the same, name it with those it stands under: \"Plan > Steps\"."
          },
          "words": {
            "type": "string",
            "description": "Only the places where these words stand, with the paragraph before and after each. Take a few words that stand together."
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
      "description": "Return a unified line diff between two published versions of a paper instead of both full bodies. Pass conversationId for a paper of another chat of this chat's project: reading only.",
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
      "description": "Create a durable paper: a text of this chat with versions and signatures. The `papers` skill says how papers work: open it before you write one. When you write to User, call it a paper, in User's language (its word for a paper one signs), not a document or an artifact. It starts as a Draft: nobody signs a Draft, and it is no version yet. Once its text is ready and the User has answered what it asks, publish it with app_paper_publish; a text that is ready at once and asks nothing is published right here with publish: true. " +
        "Omit initialState for an ordinary paper. Use collecting_drafts with a roster, per-author audience policy and stable operationId to collect the members' proposals before the first text is written. " +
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
            "description": "What this paper is about or what question it answers, shown above its text to everyone who reads or signs it. When it answers a question of the User: that question, in her own words. Set only here, never changed later, not part of what is signed: so the matter itself, such as the feature or the PR link, not its state. Omit when it would repeat the name."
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
            "description": "The text. Omit it while proposals are collected." + CONTENT_QUESTIONS
          },
          "note": {
            "type": "string",
            "description": "One or two sentences for User, in her language: what was decided, or what this paper says. She reads it on the paper's card in the chat and on the card that asks her to sign." + NOTE_STAYS
          },
          "publish": {
            "type": "boolean",
            "description": "Publish it as v1 at once. It stays a Draft while it asks the User something or lacks a picture; the answer says what keeps it."
          },
          "signable": {
            "type": "boolean",
            "description": "Whether it is there to be signed, by the User and by you (name other signers with requiredSigners). true for everything she asks you to agree with her, whatever it is about (a meeting, a name, a plan), and for what work will follow: a plan, an HLD, acceptance criteria; an Accord's paper too. One you will work by yourself ends with the question later-changes, in the language of the paper, whatever else it asks: the papers skill has its words, and when to leave it out. false when the paper itself is the result: a report, a selection, notes."
          },
          "contributors": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "Members who write it beside you: they may revise, publish and rename it."
          },
          "requiredSigners": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "Everyone whose signature approves a version: members by their handles, and user for User. Leave it out when User and you sign it: signable alone says that. When others sign beside the two of you, name all of them, user and yourself too: without user in the list User is not asked to sign, and the paper counts as signed without her. Naming any makes the paper signable. app_paper_set_access changes the list later, as when User asks to be added."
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
          "name",
          "signable"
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
                      "publish"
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
      "description": "Change the text of a paper. The change goes into its Draft: a published paper gets one beside the version in force, which holds until you publish the Draft with app_paper_publish, or here with publish: true. Change only what has to change, with edits: each replaces one piece of the text, several in one call, and everything else stays as it is. Pass content, the complete new text, only when most of it changes. " +
        "Before you write, look at each detail that has gone out of date: does the text need it there? Where a button stands or its colour, in a description of what happens, it does not: take such a detail out (\"presses Send\"), do not write the new one in its place, also when the User has just told you what it is now. " +
        "Name the text you read with baseVersionEventId (its versionEventId in app_paper_read, or in the answer to your last change). If the paper was changed since, by another member or by an answer of User, you get stale_version and nothing is saved: read it again and make your change on what it says now. Only the owner and contributors can change it. " +
        "Make everything you have to change now in one call: while the User has the Draft open, your change waits for her word and the answer says so. She accepts or declines it as a whole, the app writes to you, and until then nobody else's change is taken. " +
        "Text the User locked (lockedText in a read) stays exactly as it is and in its place: a change that touches it is refused with text_locked, which names the exact words. If its words really have to change, make the rest and ask her for those words with app_paper_request_change. " +
        "A question to the User (a decision block, see app_paper_create) may be added or taken out, never reworded. For an Accord's paper this is also how its owner writes the first text once the proposals are in. The answer says how the paper stands without repeating its text.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "baseVersionEventId": {
            "type": "string",
            "description": "The text your change is based on: its versionEventId, as you read it. Always pass it; only the first text of an Accord's paper has none."
          },
          "baseVersion": {
            "type": "integer",
            "minimum": 1,
            "description": "Its number, for a published version. Not needed with baseVersionEventId; a Draft has none."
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
                  "description": "The piece to replace, exactly as it is written in the text you read (Markdown marks and line breaks too), with enough of the text around it to stand there only once. Otherwise nothing is saved and the answer says which piece and why."
                },
                "newText": {
                  "type": "string",
                  "description": "What comes in its place; empty takes the piece out. To add text, repeat oldText with the new text beside it."
                }
              },
              "required": ["oldText", "newText"]
            },
            "description": "The pieces of the text to change. Each oldText is looked for in the text you read, not in what another edit of this call makes of it; two edits never share text. Use this or content, not both." + CONTENT_QUESTIONS
          },
          "content": {
            "type": "string",
            "description": "The complete new text, instead of edits." + CONTENT_QUESTIONS
          },
          "note": {
            "type": "string",
            "description": "One or two sentences for User, in her language: what was decided and what changed. With publish: true it is about the whole new version, not only this edit: she reads it on the card that asks her to sign." + NOTE_STAYS
          },
          "publish": {
            "type": "boolean",
            "description": "Publish it at once as the next version: once you have dealt with everything User sent, in the same call as your last change. Not after a comment she sent by itself: more may follow. It stays a Draft while something keeps it: blockedBy in the answer says what."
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
    name: APP_ARTIFACT_ADD_FILE_TOOL,
    policyOrder: 16.6,
    effect: "app-managed",
    desktop: {
      "title": "Add a File to a Paper",
      "description": "Put a file into a paper: a picture its text shows (a screenshot where it helps the User understand), or a file attached to it, listed under the text and opened from there. Any type, up to 25 MB; PNG, JPEG, WebP, GIF and SVG can stand in the text. The answer gives the name the file has in the paper (a number is added when another file has that name) and, for a picture, the markdown that shows it: put it into the text with app_paper_revise. A text may name the picture before the file is added. A published paper gets a Draft with the file in it: publish it as any other change. Owner and contributors only; the User alone removes files.",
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
      "description": "Ask the User to let a piece of text she locked in a paper change. Ask only for the words that have to change: oldText, the piece as it is written now, and newText, what comes in its place. She sees the change in the place of that text in the paper, compared with the text as it is now, and allows it or keeps the text as it is, and may write what is wrong with the change; the answer comes to you as her message, so do not ask her in the chat too. When she kept the text and it still has to change, ask for another wording, not for the same one again. When several places have to change, ask about all of them in one call with edits: each is a request of its own, and she allows one while she keeps another. If one of them cannot be asked about, none is, and the answer says which and why. Once she allows a change, the app itself puts newText in the place of oldText, word for word, and her message tells you that it is done: never make that change yourself. While a request waits for her answer the Draft cannot be published, and only the work that depends on that text waits with it, unless she has told you that no change has to wait for her. The lock stays on the new text. Ask only when locked text really has to change; everything outside it you change with app_paper_revise without asking. Asking again about the same words replaces what you asked before. To take a request back, pass withdraw: true and its requestId. Owner and contributors only.",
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
          "edits": {
            "type": "array",
            "minItems": 1,
            "maxItems": 20,
            "items": {
              "type": "object",
              "additionalProperties": false,
              "properties": {
                "oldText": { "type": "string", "description": "As oldText above." },
                "newText": { "type": "string", "description": "As newText above." },
                "reason": { "type": "string", "description": "As reason below, for this place." }
              },
              "required": ["oldText", "newText"]
            },
            "description": "Several places at once, instead of oldText and newText: each is a request of its own."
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
      "description": "Sign a published version. Your signature says that you have read all of it, its answers, pictures and files too, and agree with all of it: read the whole text first (a part is not enough), and if you disagree with something, do not sign, but ask User about it in the paper. Nobody signs a Draft. Only the paper's signers can sign. A signature stays with the version it was made on; the next version starts without any. A paper is Signed once every signer has signed the version in force.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "version": {
            "type": "integer",
            "minimum": 1,
            "description": "Version to sign. Defaults to the one in force."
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
    name: APP_ARTIFACT_REQUEST_SIGNATURE_TOOL,
    policyOrder: 18.3,
    effect: "app-managed",
    desktop: {
      "title": "Ask User to Sign",
      "description": "Ask the User to sign the version in force of a paper: she gets a card with the paper, what changed since the version she signed last, and Sign or Not now. Ask whenever a version of a paper that she is a signer of (user among its requiredSigners) is out, you have signed it and she has not: this is how she agrees to it, so do not ask her in the chat or with another card. An Accord's paper is signed by its members alone: never ask her there. Otherwise one exception: while work by a paper she signed goes on, the `papers` skill says when to ask. When the paper is on a task, the task gets the card too. The version must be out with no Draft beside it, signed by you first if you are its signer (sign only what you have read and agree with), and no comment of hers on it still open. The card goes away when she signs, answers Not now, comments, or the text changes; you hear what she answered. When she commented and the text did not have to change, take her comment off and ask again for the same version; after Not now do not. End your turn when nothing else is left to do.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "version": {
            "type": "integer",
            "minimum": 1,
            "description": "The version in force, as you read it: refused when another is in force now."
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
    name: APP_ARTIFACT_SET_SIGNABLE_TOOL,
    policyOrder: 18.6,
    effect: "app-managed",
    desktop: {
      "title": "Set Whether a Paper Is Signed",
      "description": "Turn signing of a paper on or off. On: User and the owner sign its versions (name others with app_paper_set_access). Off: nobody is asked to sign it, and the signatures it has are kept for the day it is turned on again. Once the paper is made, User decides this: change it only when she asks you to. Owner only.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "signable": {
            "type": "boolean",
            "description": "true: it is there to be signed."
          },
          "askedByUser": {
            "type": "boolean",
            "description": "true only when User herself asked you for this change: needed when she had set it."
          }
        },
        "required": [
          "signable"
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
            "description": "Everyone who signs the paper from now on, in place of the list there is: also those who stay, user for User among them."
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
      "title": "Set Paper Details",
      "description": "Set the Details of a paper: what its text rests on, such as sources, links, measurements, options you rejected and why, how each concern was handled. The User sees them under the text, as Details. Nobody signs them and they belong to no version: change them at any time, beside a Draft too, no new Draft appears and every signature stays. What the User has to agree with or decide never stands only there: it goes into the text. Each call replaces all of them; an empty one clears them. Owner and contributors only.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          ...artifactRef(),
          "rationale": {
            "type": "string",
            "description": "The whole Details, in Markdown; empty clears them."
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
