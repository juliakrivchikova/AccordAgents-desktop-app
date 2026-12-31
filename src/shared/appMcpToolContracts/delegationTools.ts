import { TASK_CHECKLIST_MAX } from "../taskChecklist";
import {
  APP_CHAT_ANSWER_APPROVAL_TOOL, APP_CHAT_COMPACT_PARTICIPANT_TOOL, APP_CHAT_DELEGATE_TASK_TOOL, APP_CHAT_START_ACCORD_TOOL, APP_CHAT_STOP_PARTICIPANT_TOOL
} from "./toolNames";
import { CHECKLIST_ITEMS, CHECKLIST_ITEM_TEXT, PAPERS, PAPERS_TEXT } from "./taskTools";
import type { AppMcpToolContract } from "./types";

/** New members, Accords, other members' compaction, their approval cards and their Stop. */
export const DELEGATION_TOOLS: readonly AppMcpToolContract[] = [
  {
    // The main session's own (docs/main-session.md): only the chat's main
    // session gets participants.delegate.
    name: APP_CHAT_DELEGATE_TASK_TOOL,
    policyOrder: 48,
    effect: "app-managed",
    capability: "participants.delegate",
    desktop: {
      "title": "Delegate a Task",
      "description": "Give a task to a member and, unless you pass onBoard false, put it on this project's task board (the User follows work there): a task on the board is assigned to its member and waits in the board's backlog until its assignee takes it up and moves it to the working column (In progress) itself (the assignee keeps its task's column true, by the project's own rules first). Put on the board only work with a result to follow (a change, a fix, an investigation with a report); a question, a lookup or a one-off check goes with onBoard false (no task, the member is simply asked), and so does a question to a member (app_chat_request_participants). When the User says to put it on the board or not, do as she says. A new task needs description: what and why in 2 to 3 lines, shown on the board; the full brief (task) goes only to the member. assignee: \"new\" (default) creates a new member for it, as described below; a member's handle gives it to a member already in this chat (its brief goes to it as a member request, start is ignored); \"self\" puts your own work on the board and sends nothing. type is required for a new task: pick the board's type that fits the work (app_tasks_board; default Bug, Feature, Analysis); priority takes the board's names (default Blocker, Critical, Major, Minor, Trivial) and is Major when left out. Rework of a task already on the board: pass its taskId (app_tasks_list) and the new brief; it is the same task, given again, and its assignee moves it back to the working column as it takes the rework up. Work on one task split among several members: give each its part with the same taskId (for a new task, give it to yourself first with assignee \"self\", then each part with its taskId); a task given to another member than its assignee is split the same way. You then lead it as its assignee and own its column; each member moves only its own part with app_tasks_update, and the task shows each member's state and plan. The answer carries taskId and what the member runs on: kind; model and reasoningEffort as its CLI is launched with them (null: the CLI's own default; Codex's Plan mode takes Codex's own effort, and Grok is not sent an effort its model does not offer; reasoningEffortUnverified true when Grok's own model list does not say whether the model takes it, or the member runs on a machine); requested, the model and effort saved for it; and agentMode. For a new member: the app creates a new member of this chat and gives it the task in the same call; it adds it without asking User and starts it at once, unless it needs her card (below). When User asks to add a member without a task, leave task out: the member is added the same way and waits (status added), nothing runs and nothing goes on the board. Returns at once with status running; the member's reply comes back to you in a fresh turn, so end your turn or continue other work. start \"clean\" (default): a new session that sees nothing but the task, so the task must be a complete brief (goal, context, constraints, what to report back). start \"fork\": a copy of your own CLI session, so the member knows this conversation; possible only for your own provider (Claude Code, Codex or Antigravity on its own sign-in) on the same machine. When a fork is not possible the call returns ok false with code fork_unavailable; then start a clean member and put what it needs from this conversation into the task. The member runs on one of this chat's agents (chatSubagents in app_participants_describe_options: every CLI ready where your members run, less those User took out of this chat): the one you name, else yours when it is among them, else the first; with that agent's model and effort unless you name others. A provider User took out of this chat returns ok false with code provider_not_in_chat; one that is not ready returns provider_unavailable. It runs where you run (your machine, or User's computer when you run there) with your mode, never broader permissions than yours. Choose another place (place: \"computer\" or one of User's machines by name) only when there is a weighty reason (User asked for it there, or the work can only be done there): a member elsewhere is never added without User. The call then returns status pending_user_approval at once: User approves or declines it on a card. Approved, it is added there and given its task (its reply comes back to you as for any task); declined, nothing is added and you are not woken, so end your turn. Every new member waits for that card while your Manage members setting is ask. A member that waits for the card starts clean (no fork).",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "title": {
            "type": "string",
            "description": "A short title for the task, 2 to 6 words in User's language, the way a chat thread is titled (for example \"Check the server logs\"). User sees the member by this title, not by its handle. For a member added without a task: what User calls it (for example \"Astra\")."
          },
          "task": {
            "type": "string",
            "description": "The member's task: everything it needs to do the work and what to report back. Left out only when User asked to add a new member without a task: it joins the chat and waits for her or you, nothing is sent and nothing goes on the board (no assignee, taskId, type, priority, description, checklist or papers then, and no fork)."
          },
          "start": {
            "type": "string",
            "enum": ["clean", "fork"],
            "description": "clean (default): a new session with only the task. fork: a copy of your own session."
          },
          "handle": {
            "type": "string",
            "description": "Optional member name without @ (letters, numbers, _ and -). When taken, a free name close to it is used."
          },
          "place": { "type": "string", "description": "Optional, only for a weighty reason: where the new member runs, \"computer\" (User's computer) or one of User's machines by its name in Settings → Machines (its id works too). Left out: where you run. Another place than yours waits for User's approval on a card." },
          "kind": {
            "type": "string",
            "enum": ["claude-code", "codex-cli", "gemini-cli", "grok-cli"],
            "description": "Optional CLI provider; one of this chat's agents (chatSubagents). Defaults to yours when it is one of them, else the first."
          },
          "model": {
            "type": "string",
            "description": "Optional model id; defaults to the agent's model for this chat, then to yours for your own provider, then to the provider's default."
          },
          "reasoningEffort": {
            "type": "string",
            "enum": ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]
          },
          "agentMode": {
            "type": "string",
            "enum": ["default", "plan", "auto"],
            "description": "Optional; defaults to yours and is never above yours."
          },
          "permissions": {
            "type": "object",
            "additionalProperties": false,
            "description": "Optional rights for the member; what you leave out is yours. Anything broader than yours is left out.",
            "properties": {
              "repoRead": { "type": "boolean" },
              "workspaceWrite": { "type": "boolean" },
              "webAccess": { "type": "boolean" },
              "requestParticipants": { "type": "string", "enum": ["ask", "allow", "deny"] },
              "requestCompaction": { "type": "string", "enum": ["ask", "allow", "deny"] },
              "manageRolesParticipants": {
                "type": "string",
                "enum": ["ask", "allow", "deny"],
                "description": "Only when the task is to manage members; otherwise the member does not add members."
              },
              "shell": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "enabled": { "type": "boolean" },
                  "rules": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "additionalProperties": false,
                      "properties": {
                        "action": { "type": "string", "enum": ["allow", "ask", "deny"] },
                        "pattern": { "type": "string" },
                        "match": { "type": "string", "enum": ["exact", "prefix"] }
                      },
                      "required": ["action", "pattern", "match"]
                    }
                  }
                }
              },
              "providerNative": {
                "type": "object",
                "additionalProperties": true
              }
            }
          },
          "reason": {
            "type": "string",
            "description": "Optional one line on why this member is needed."
          },
          "assignee": {
            "type": "string",
            "description": "\"new\" (default): a new member; a handle without @: a member already in this chat; \"self\": you work on it yourself."
          },
          "type": { "type": "string", "description": "Required for a new task (a rework keeps its own unless named): a type of the board, e.g. Bug, Feature, Analysis." },
          "priority": { "type": "string", "description": "Optional; a priority of the board, e.g. Critical, Major, Minor; Major when left out." },
          "taskId": { "type": "string", "description": "Optional; this task on the board, given again: rework for its assignee, or a part of it for another member (the task is split, you lead it)." },
          "onBoard": { "type": "boolean", "description": "false: no task on the board, for a question, a lookup or a one-off check (the member is only asked). Default true." },
          "description": {
            "type": "string",
            "description": "Required for a new task on the board: what and why in 2 to 3 lines, in User's language, as the task's description on the board (at most 1,000 characters). The full brief goes in task, only to the member."
          },
          "checklist": CHECKLIST_ITEMS("Optional: what must be done before the task can go to a done column, as User or a skill names it (e.g. \"Close the Jira ticket\", \"Remove the worktree\"); " +
            `at most ${TASK_CHECKLIST_MAX} items, ${CHECKLIST_ITEM_TEXT}. A new task gets them as its checklist; a task given again (taskId) gets those it does not have yet. ` +
            "Its members tick them with app_tasks_update as they do them: a task with an item open is never moved to a done column."),
          "papers": PAPERS(`Optional: papers to attach to the task: ${PAPERS_TEXT}. A task given again (taskId) keeps those it has.`)
        },
        "required": ["title"]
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
    // The main session's own, unless its compaction is denied: it compacts
    // another member as User would with `@x /compact`, without asking while
    // it compacts without asking (Settings → General → New chats → Compact
    // without asking), on her compaction card otherwise (docs/main-session.md).
    name: APP_CHAT_COMPACT_PARTICIPANT_TOOL,
    policyOrder: 50,
    effect: "app-managed",
    capability: "participants.compact",
    desktop: {
      "title": "Compact Another Member's Context",
      "description": "Compact another member's context, as User would with `@handle /compact <instructions>`: its CLI replaces the older part of its conversation with a summary that keeps what instructions name. While you compact without asking, User is not asked: it returns once the compaction is queued (status started), and a request you give that member afterwards runs after the compaction. Otherwise User approves it on a card first (status pending_user_approval): it runs once she does. Either way the chat shows a line when it is done; do not wait or poll for it. Refused for yourself (use app_chat_request_compaction), for a member that is working or waiting, and for one that has not worked in this chat yet.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "target": {
            "type": "string",
            "description": "The member's handle (with or without @)."
          },
          "instructions": {
            "type": "string",
            "description": "What the summary must keep for the work that member does next: its task and User's decisions, files and branch, what is done and checked, open findings, the next step."
          }
        },
        "required": ["target", "instructions"]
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
    // The main session's own, and every member's while the User's "Any agent
    // can start an Accord" is on (docs/main-session.md).
    name: APP_CHAT_START_ACCORD_TOOL,
    policyOrder: 49,
    effect: "app-managed",
    capability: "accord.start",
    desktop: {
      "title": "Start an Accord",
      "description": "Start an Accord: the facilitator runs the /accord skill with the named members on the subject until they agree on one resolution. The launch is posted in the chat as yours. The facilitator defaults to you; it may ask the named members as far as you may ask them yourself (without asking User when you may), never with broader rights than yours. Returns at once; the Accord's progress shows in the chat.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "targets": {
            "type": "array",
            "minItems": 1,
            "items": { "type": "string" },
            "description": "Handles of the members who take part (with or without @), not the facilitator."
          },
          "subject": {
            "type": "string",
            "description": "The Accord's matter. When User asked a question, it is her question in her own words, verbatim and untranslated. When her message is an instruction to you (\"update the plan and make a new accord\"), name plainly what is being agreed (\"the plan\"). Never put the instruction itself in the subject. When her words lean on this chat, add one line saying where the context is (this chat, a paper link). No retelling, requirements or instructions of your own."
          },
          "facilitator": {
            "type": "string",
            "description": "Optional facilitator handle; defaults to you."
          }
        },
        "required": ["targets", "subject"]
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
    // The main session's own (the User, 2026-11-30: she does not work in
    // members' sessions): it answers the approval cards members' CLIs raise,
    // with the choices the card offers her (docs/main-session.md).
    name: APP_CHAT_ANSWER_APPROVAL_TOOL,
    policyOrder: 52,
    effect: "app-managed",
    capability: "participants.control",
    desktop: {
      "title": "Answer a Member's Approval Card",
      "description": "Answer a member's card: one that blocks its task (app_tasks_block, also when you raised it for that member), or an approval card its CLI is waiting on (it asks to run a command, edit files, use a tool, approve its plan, or asks User questions with its own question tool), with one of the choices that card offers User, in its CLI's own words. User sees the card too; whoever answers first wins, and the card shows that you answered it. When and what you approve is between User and you: follow what she has told you; when she has not said and her task does not make the answer plain, leave the card to her or ask her. A member's waiting card shows in app_chat_get_participant_activity (activeWork of kind approval, with its approvalId and choices), and you are woken when a member doing your task waits on one; the cards of a blocked task are in app_tasks_read with their ids, and their one choice is \"answer\"; one that asks a question of a paper is User's alone. Not the app's own (rights, members, scheduled tasks, sign-ins). Returns once your answer is on User's server; refused when the card was answered already or no longer waits.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "approvalId": {
            "type": "string",
            "description": "The card's id (approvalId in app_chat_get_participant_activity or in the note that woke you; a blocked task's card: its id in app_tasks_read)."
          },
          "choice": {
            "type": "string",
            "description": "The id of one of the card's choices, as listed with it."
          },
          "feedback": {
            "type": "string",
            "description": "Optional: what to do instead, only for a choice that takes words (takesFeedback, such as Claude Code's \"No, keep planning\")."
          },
          "answers": {
            "type": "object",
            "description": "Only for a question card's \"answer\" choice (takesAnswers): the answer to each question you answer, by its id (the questions are listed with the card): { \"<question id>\": { \"selected\": [option labels, exactly as listed], \"other\": \"own words, where the question takes them\", \"note\": \"optional\" } }. A question that takes one answer takes one option or own words.",
            "additionalProperties": {
              "type": "object",
              "additionalProperties": false,
              "properties": {
                "selected": { "type": "array", "items": { "type": "string" } },
                "other": { "type": "string" },
                "note": { "type": "string" }
              },
              "required": ["selected"]
            }
          }
        },
        "required": ["approvalId", "choice"]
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
    // The main session's own (the User, 2026-11-30): it stops any member,
    // and kills it when it does not stop (docs/main-session.md).
    name: APP_CHAT_STOP_PARTICIPANT_TOOL,
    policyOrder: 53,
    effect: "app-managed",
    capability: "participants.control",
    desktop: {
      "title": "Stop a Member",
      "description": "Stop a member, as User's Stop on it does, so that nothing of it keeps working: its running turn, the tasks it waits in, and its background work (background commands and the shells it started). For members on this computer and on cloud machines, any CLI. The result says whether it really stopped (stopped true) or what still runs. When it did not stop, call again with force true: the app then kills that member's own processes, the ones it started for it (never anything else); its next turn starts its CLI again in the same session. The chat shows that you stopped or killed it. Not for yourself.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "target": {
            "type": "string",
            "description": "The member's handle (with or without @)."
          },
          "force": {
            "type": "boolean",
            "description": "Kill the member's own processes instead of asking them to stop. Use it only after a call without force said it did not stop."
          },
          "reason": {
            "type": "string",
            "description": "Optional one line on why, shown with the note in the chat."
          }
        },
        "required": ["target"]
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": true,
        "idempotentHint": false,
        "openWorldHint": false
      }
    },
  }
];
