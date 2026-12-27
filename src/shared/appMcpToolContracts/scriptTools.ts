import { APP_SCRIPTS_LIST_TOOL, APP_SCRIPTS_READ_RUNS_TOOL, APP_SCRIPTS_REQUEST_CHANGE_TOOL } from "./toolNames";
import type { AppMcpToolContract } from "./types";

/** Scheduled tasks. */
export const SCRIPT_TOOLS: readonly AppMcpToolContract[] = [
  {
    name: APP_SCRIPTS_REQUEST_CHANGE_TOOL,
    policyOrder: 38,
    effect: "app-managed",
    desktop: {
      "title": "Request Scheduled Task Change",
      "description": "Propose a scheduled task (the User's name for it; say scheduled task to the User): a small node or bash script the app runs on a schedule (an interval, or a cron expression in the User's time zone) and that can wake chat members by posting into existing chats through the local script API. Follow the automations skill. Every create/update/delete/enable/disable shows the User an approval card (code, schedule, chats, members, keys) and nothing changes until the User approves, except that when your access says the User lets you manage scheduled tasks without a card, each of them is applied at once unless it needs keys she has not entered. Key values (API tokens) are entered by the User on the card and you never see them; name them in secretNames and read them from environment variables. A key that is in Settings → Environment (app_environment_save puts one there) goes in environmentNames instead: the task gets its current value at each run, there is nothing to enter on a card for it, and while the variable is missing the task waits for it. run_now starts an approved, switched-on script once without a card. A task runs on the computer of the member that created it and moves with that member; delete, enable, disable and run_now also work for a task of this chat on another of the User's computers (runsElsewhere in app_scripts_list), update only from a member there. Returns status pending_user_approval with approvalId and scriptId, created for a task created without a card, applied for any other change made without a card, or started for run_now.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "op": { "type": "string", "enum": ["create", "update", "delete", "enable", "disable", "run_now"] },
          "scriptId": { "type": "string", "description": "Required for every op except create." },
          "name": { "type": "string", "description": "Short name shown to the User, e.g. \"Grafana alert watcher\". Required for create." },
          "description": { "type": "string", "description": "What the script does, in plain words for the User. Required for create." },
          "runtime": { "type": "string", "enum": ["node", "bash"] },
          "entry": { "type": "string", "description": "The file to run; defaults to the first file." },
          "files": {
            "type": "array",
            "description": "The script's files, at most 64 KB in total. Give each file's code as content, or name a file you already have in fromFile and the app reads it (change one line of a long script by editing that file, not by sending it all again). Omit on update to keep the approved files.",
            "items": {
              "type": "object",
              "additionalProperties": false,
              "properties": {
                "path": { "type": "string", "description": "Relative path, e.g. watch.mjs" },
                "content": { "type": "string", "description": "The code itself; leave it out with fromFile." },
                "fromFile": { "type": "string", "description": "A file on your computer that holds the code, in the project folder (absolute, or relative to it) or the temporary folder. It is read once, now: editing it later changes nothing until you send an update." }
              },
              "required": ["path"]
            }
          },
          "schedule": {
            "type": "object",
            "description": "{\"kind\":\"interval\",\"everySeconds\":60} (at least 60) or {\"kind\":\"cron\",\"expression\":\"0 17 * * 1-5\",\"timeZone\":\"Europe/Berlin\"}.",
            "additionalProperties": false,
            "properties": {
              "kind": { "type": "string", "enum": ["interval", "cron"] },
              "everySeconds": { "type": "integer", "minimum": 60 },
              "expression": { "type": "string" },
              "timeZone": { "type": "string", "description": "IANA time zone of the User." }
            },
            "required": ["kind"]
          },
          "timeoutSeconds": { "type": "integer", "minimum": 10, "maximum": 3600, "description": "Default 300." },
          "secretNames": { "type": "array", "items": { "type": "string" }, "description": "Names of keys the User enters on the card, UPPER_SNAKE_CASE, e.g. SLACK_BOT_TOKEN. The script reads them from its environment." },
          "environmentNames": { "type": "array", "items": { "type": "string" }, "description": "Names of Settings → Environment variables the script gets at each run with their current value, under the same name, e.g. [\"GH_TOKEN\"]. The User changes the variable in Settings and the next run gets the new value. Omit on update to keep the current list." },
          "chatIds": { "type": "array", "items": { "type": "string" }, "description": "Existing chats the script may post into. Defaults to this chat." },
          "members": { "type": "array", "items": { "type": "string" }, "description": "Handles of members the script may mention (and so start), e.g. [\"@taylor\"]." },
          "maxWakeupsPerHour": { "type": "integer", "minimum": 1, "maximum": 60, "description": "How many times per rolling hour the task may wake members. Required for create; there is no default: set it for this task, by how often it can find work and how soon its members must act. Messages over it wait and go out together, as one, as soon as it allows. Omit on update to keep the current one." },
          "reason": { "type": "string", "description": "Why, for the User." }
        },
        "required": ["op"]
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
    name: APP_SCRIPTS_LIST_TOOL,
    policyOrder: 39,
    effect: "app-managed",
    desktop: {
      "title": "List Scheduled Tasks",
      "description": "List this chat's scheduled tasks on all of the User's computers (host says which one; runsElsewhere: not on yours; hostConnected false: what it last reported; note: what could not be read now) with their schedule, status (ok, failing, blocked, off, needs-approval, waiting-for-keys, holding-messages), last and next run, chats, members and which keys are saved. Never returns key values or code.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {}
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
    name: APP_SCRIPTS_READ_RUNS_TOOL,
    policyOrder: 40,
    effect: "app-managed",
    desktop: {
      "title": "Read Scheduled Task Runs",
      "description": "Read the run history of a scheduled task of this chat, on whichever of the User's computers it runs, newest first: status, how many consecutive runs a row covers, exit code, messages sent, and the last output (key values are replaced by •••). Use it to explain why a task is failing.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "scriptId": { "type": "string" },
          "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
        },
        "required": ["scriptId"]
      },
      "annotations": {
        "readOnlyHint": true,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false
      }
    },
  }
];
