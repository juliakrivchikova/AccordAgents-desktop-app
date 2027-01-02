import {
  APP_CHAT_ASK_USER_TOOL, APP_CHAT_CHANGE_REQUEST_TOOL, APP_CHAT_REQUEST_COMPACTION_TOOL, APP_CHAT_REQUEST_PARTICIPANTS_TOOL, APP_CONNECTOR_SIGN_IN_TOOL,
  APP_PERMISSIONS_REQUEST_CHANGE_TOOL
} from "./toolNames";
import type { AppMcpToolContract } from "./types";

/** The picture of an option, in every tool that puts a question on a card. */
export const OPTION_PICTURE = "When she has to see it to choose: the path of its PNG, JPEG or WebP picture, a file this run may read, as sourcePath of app_chat_send_message, up to 4 MB. She sees it over the label; her answer still comes as the label.";

/** Asking other members, compaction, sign-in and more rights. */
export const MEMBER_REQUEST_TOOLS: readonly AppMcpToolContract[] = [
  {
    name: APP_CHAT_REQUEST_PARTICIPANTS_TOOL,
    policyOrder: 29,
    effect: "app-managed",
    capability: "participants.request",
    desktop: {
      "title": "Request Chat Members",
      "description": "Ask one or more current chat members to respond to a concrete prompt. The app validates policy, may request User approval, runs approved members, and either auto-resumes the requester or returns inline replies when requested.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "requests": {
            "type": "array",
            "minItems": 1,
            "maxItems": 4,
            "items": {
              "type": "object",
              "additionalProperties": false,
              "properties": {
                "target": {
                  "type": "string",
                  "description": "Target member handle, with or without @."
                },
                "prompt": {
                  "type": "string",
                  "description": "Concrete question or task for the target member."
                },
                "reason": {
                  "type": "string",
                  "description": "Optional brief reason this member input is needed."
                },
                "deliver": {
                  "type": "string",
                  "enum": ["queue", "now"],
                  "description": "For this target; the same as the top-level deliver, which it overrides."
                }
              },
              "required": [
                "target",
                "prompt"
              ]
            }
          },
          "timeoutMs": {
            "type": "integer",
            "minimum": 1000,
            "maximum": 300000,
            "description": "Only with resumeRequester false: how long to wait for inline replies. Defaults to 120000ms."
          },
          "resumeRequester": {
            "type": "boolean",
            "description": "Defaults to true: the call returns at once and replies arrive in a fresh requester turn. Set false to wait for completed replies inline."
          },
          "deliver": {
            "type": "string",
            "enum": ["queue", "now"],
            "description": "For every target (each request may set its own). Only the chat's main session delivers now; another requester's request is queued. Defaults to queue: a busy target takes the request after the work it already has. now: it takes it at once, the way its CLI's own send-now takes a message typed mid-turn. Claude Code gets it in its running turn at the next tool result; Codex steers its running turn with it; Antigravity takes it into its running turn after its current step. Grok Build, whose own send-now cancels the turn, and a CLI that cannot take a message mid-turn have the running turn interrupted (what it wrote stays) and go on with this request at once in the same session. Work already waiting runs after it. The reply still comes back to you; the result's delivery says which way it went."
          }
        },
        "required": [
          "requests"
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
    name: APP_CHAT_CHANGE_REQUEST_TOOL,
    policyOrder: 55,
    effect: "app-managed",
    capability: "participants.request",
    desktop: {
      "title": "Change a Member Request",
      "description": "Change your own request that a member has not started on yet, instead of asking it again: withdraw takes it back (the member never gets it, and you are not woken for it); deliver_now (only the chat's main session) withdraws it and asks the same again with deliver: \"now\", so the member takes it at once. Works while the request waits for the User's approval or for its member's turn, on this computer or a cloud machine. A request its member has started on is not taken back: ask it with deliver: \"now\", or stop it with app_chat_stop_participant.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "requestId": {
            "type": "string",
            "description": "The requestId app_chat_request_participants (or app_chat_get_participant_request_status) returned."
          },
          "target": {
            "type": "string",
            "description": "The member whose part of the request changes, with or without @. Required when the request asked several members."
          },
          "change": {
            "type": "string",
            "enum": ["withdraw", "deliver_now"],
            "description": "withdraw: take it back. deliver_now: take it back and ask the same again, delivered now (main session only)."
          }
        },
        "required": [
          "requestId",
          "change"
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
    // A proposal with buttons, for every member (the User, 2026-12-26); and
    // questions for one whose CLI has no question tool of its own in this run
    // (Codex outside Plan mode, Antigravity on a Gemini API key, Claude Code
    // in a classic mode): the same question card the CLIs' own tools raise
    // (src/shared/userQuestions.ts; the User, 2026-12-01).
    name: APP_CHAT_ASK_USER_TOOL,
    policyOrder: 54,
    effect: "app-managed",
    desktop: {
      "title": "Ask User Questions",
      "description": "Put a card in front of User in this chat and on her phone. questions: one to four questions when you must have her answer to go on and your CLI has no question tool of its own here, each with your options (one answer, or several with multiSelect), her own words always allowed; use your CLI's own question tool instead whenever it has one (Claude Code's AskUserQuestion, Codex's request_user_input in Plan mode, Grok's ask_user_question, Antigravity's ask_question), except when she has to see the options to choose (mockups, icons, layouts): then ask here, whatever your CLI, with the picture of each option in its picture, since your CLI's tool takes none. Show such options on the card, never as a pile of pictures in the chat. signedPaperChanges: the one question that does not hold your work, about a paper User has signed. proposal: something you suggest doing next, that User accepts with one press, whatever your CLI; not for what she already asked you to do, and one she passed over is not repeated. Give one of them in a call. When a task of the board cannot go on without the answer, block it with app_tasks_block instead. The call returns at once: end your turn after it, unless you asked with signedPaperChanges, and her answer comes as your next message.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "title": {
            "type": "string",
            "description": "Optional: a short heading above the questions."
          },
          "signedPaperChanges": {
            "type": "boolean",
            "description": "true, with artifactId and nothing else, whatever your CLI: asks User which changes of a paper she signed need her approval first. The app writes the card. Ask it once, when she first signs a paper you will work by and nothing you were told answers it (the papers skill, \"A signed paper has to change\"). It holds no work of yours: the card stays until she answers, also when she writes to you about something else, and the answer comes as a message."
          },
          "artifactId": {
            "type": "string",
            "description": "With signedPaperChanges: the signed paper you will work by. The card names it and links to it."
          },
          "proposal": {
            "type": "object",
            "additionalProperties": false,
            "required": ["text", "options"],
            "properties": {
              "text": { "type": "string", "description": "A few sentences that end with one question. A folded card shows only the question, so it names what it asks about (\"Publish the release notes now?\", not \"Do you approve?\")." },
              "options": {
                "type": "array",
                "minItems": 1,
                "maxItems": 3,
                "description": "Its buttons, usually one or two, the one you recommend first. A button that says no is marked declines: true; add one only when saying no needs an answer. Her own words are always offered besides.",
                "items": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": ["label"],
                  "properties": {
                    "label": { "type": "string", "description": "The words on the button (1-5 words)." },
                    "declines": { "type": "boolean", "description": "This button says no." }
                  }
                }
              }
            }
          },
          "questions": {
            "type": "array",
            "minItems": 1,
            "maxItems": 4,
            "description": "The questions, most important first.",
            "items": {
              "type": "object",
              "additionalProperties": false,
              "required": ["question"],
              "properties": {
                "question": { "type": "string", "description": "The complete question, ending with a question mark." },
                "header": { "type": "string", "description": "Optional: a very short label shown above it (a chip, up to about 12 characters)." },
                "options": {
                  "type": "array",
                  "maxItems": 4,
                  "description": "2-4 distinct choices; leave it out for a question she answers in her own words. Do not add an \"Other\" option: her own words are always offered.",
                  "items": {
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["label"],
                    "properties": {
                      "label": { "type": "string", "description": "What she picks (1-5 words)." },
                      "description": { "type": "string", "description": "Optional: what picking it means." },
                      "picture": { "type": "string", "description": OPTION_PICTURE }
                    }
                  }
                },
                "multiSelect": { "type": "boolean", "description": "true when she may pick several options." }
              }
            }
          }
        }
      },
      "annotations": {
        // Read-only, as Claude Code's own AskUserQuestion is: asking changes
        // nothing, so a member in a mode that allows only reading (Claude
        // Code's classic Plan) may still ask.
        "readOnlyHint": true,
        "destructiveHint": false,
        "idempotentHint": false,
        "openWorldHint": false
      }
    },
  },
  {
    name: APP_CHAT_REQUEST_COMPACTION_TOOL,
    policyOrder: 30,
    effect: "app-managed",
    capability: "compaction.request",
    desktop: {
      "title": "Request Context Compaction",
      "description": "Compact your own context: your current reply ends with this call, the compaction runs right after it, before anything waiting for you (or once User approves its card, when she is asked), and then the app calls you again to go on with your work, so nobody has to call you. After a queued or pending_user_approval result, end your reply at once: no more tool calls. The app validates permission, active-session status, duplicate requests, and cooldown. instructions name what the summary must keep.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "instructions": {
            "type": "string",
            "description": "What the summary must keep for the work that comes next: the goal and the User's decisions, where things stand, the next step."
          },
          "workDone": {
            "type": "boolean",
            "description": "true only when nothing is left of your task: you are not called again after the compaction, and requests waiting for you run next. Leave it out otherwise: the app calls you again to go on."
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
    name: APP_CONNECTOR_SIGN_IN_TOOL,
    policyOrder: 46,
    effect: "app-managed",
    capability: "connectors.sign-in",
    desktop: {
      "title": "Ask the User to Sign In to a Connector",
      "description": "Ask the User to sign in to an MCP server or claude.ai connector your task needs that is not connected (it needs authentication, or it failed to connect). The User gets a sign-in card; the call waits until they finish, then the server is connected in your session, so once it returns connected the server's tools are available in this same reply (find them with your tool search). Pass the server's name as your CLI lists it, for example \"claude.ai Sentry\" in Claude Code or the name of its `[mcp_servers.<name>]` table in Codex. To connect a server your CLI does not have yet, also pass its url: the User sees the name and the address on a card and decides, the app adds it to your CLI, and they sign in if the server asks. Only a server reached by address and without an API key. Returns connected, declined, not_found with similar names, or the CLI's own error.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["connector"],
        "properties": {
          "connector": {
            "type": "string",
            "description": "The MCP server's name as your CLI lists it, for example \"claude.ai Sentry\" in Claude Code; with url, the name to give the new server (letters, digits, - and _)."
          },
          "url": {
            "type": "string",
            "description": "Only to connect a server your CLI does not have yet: its https address (streamable HTTP, not SSE), never one that holds a key."
          },
          "reason": {
            "type": "string",
            "description": "One short sentence on what you need it for; the card shows it."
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
    name: APP_PERMISSIONS_REQUEST_CHANGE_TOOL,
    policyOrder: 31,
    effect: "app-managed",
    capability: "permissions.request",
    desktop: {
      "title": "Request Chat Permission Change",
      "description": "Request a permission change for this chat member, or pass a prior requestId to recover its status idempotently. Use portable for repoRead/workspaceWrite/webAccess, shellRules for command-specific shell rules, providerNative for Claude Code allowedTools tokens, or githubApp for GitHub App repository permissions. Provider-native grants are rejected unless the requester is a Claude Code member. The app validates the request and may return already_granted (the capability is already available for this run) or pending_user_approval for User approval.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "requestId": {
            "type": "string",
            "description": "Stable permission request id returned by an earlier call. When present, the tool returns that request's current status instead of creating a new request."
          },
          "kind": {
            "type": "string",
            "enum": [
              "portable",
              "shellRules",
              "providerNative",
              "githubApp"
            ],
            "description": "Permission request kind."
          },
          "reason": {
            "type": "string",
            "description": "Brief reason the member needs the requested permission."
          },
          "permissions": {
            "type": "array",
            "minItems": 1,
            "items": {
              "type": "string"
            },
            "description": "Portable grants repoRead/workspaceWrite/webAccess when kind is portable, or GitHub App permission tokens such as contents:write when kind is githubApp."
          },
          "rules": {
            "type": "array",
            "minItems": 1,
            "items": {
              "type": "object",
              "additionalProperties": false,
              "properties": {
                "action": {
                  "type": "string",
                  "enum": [
                    "allow",
                    "ask",
                    "deny"
                  ]
                },
                "match": {
                  "type": "string",
                  "enum": [
                    "exact",
                    "prefix"
                  ]
                },
                "pattern": {
                  "type": "string",
                  "description": "Literal shell command pattern, such as git status or git diff."
                }
              },
              "required": [
                "action",
                "match",
                "pattern"
              ]
            },
            "description": "Command-specific shell rules to request when kind is shellRules."
          },
          "provider": {
            "type": "string",
            "enum": [
              "claude-code"
            ],
            "description": "Provider for provider-native grants."
          },
          "allowedTools": {
            "type": "array",
            "minItems": 1,
            "items": {
              "type": "string"
            },
            "description": "Literal Claude Code allowedTools tokens to request when kind is providerNative."
          },
          "repository_full_name": {
            "type": "string",
            "description": "GitHub repository full name, owner/repo, when kind is githubApp."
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
    worker: {
      order: 0,
      handler: "permissions-request",
      definition: {
        "title": "Request Permission Change",
        "description": "Queue a permission request for desktop approval when the desktop reconnects. Supports portable, shellRules, providerNative, and githubApp request kinds.",
        "inputSchema": {
          "type": "object",
          "additionalProperties": true
        }
      }
    }
  }
];
