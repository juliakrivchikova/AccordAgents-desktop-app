import { APP_ENVIRONMENT_SAVE_TOOL } from "./toolNames";
import type { AppMcpToolContract } from "./types";

/** Settings → Environment. */
export const ENVIRONMENT_TOOLS: readonly AppMcpToolContract[] = [
  {
    name: APP_ENVIRONMENT_SAVE_TOOL,
    policyOrder: 54,
    effect: "app-managed",
    desktop: {
      "title": "Save Environment Variable",
      "description": "Save a value (an API token, a key) into Settings → Environment, the variables every member and every scheduled task can be given, without the value ever passing through you: write it into a file with your own command and never print it, e.g. `(umask 077; gh auth token > \"${TMPDIR:-/tmp}/gh-token\")`, then call this tool with that file. The app reads the file on the host you run on (this computer or a cloud machine alike) and saves it into the User's Settings → Environment; trailing newlines are dropped. The file must be a new file your command wrote (not a link) in your project folder or the temporary folder. A new variable is saved at once (status saved) only when your access says the User lets you save without a card; otherwise every save waits for her card. Replacing a variable that exists, saving one the User deleted, or a name that changes how programs start or which account or backend they use (PATH, NODE_OPTIONS, DYLD_*, LD_*, PYTHONPATH, proxies, *_BASE_URL, *_HOST, the CLIs' own keys such as ANTHROPIC_* and OPENAI_*, AWS_* and the like) always waits for the User on a card that shows the name, never the value (status pending_user_approval): the app reads the file again when she approves, so keep it until then; deleteFile removes it once the value is saved. Members get a saved variable when their next turn starts; a scheduled task gets it at each run when it names it in environmentNames. The result never contains the value.",
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "name": { "type": "string", "description": "The variable's name, e.g. GH_TOKEN: letters, digits and underscores, not starting with a digit." },
          "fromFile": { "type": "string", "description": "The file holding the value: an absolute path, or one relative to your project folder." },
          "deleteFile": { "type": "boolean", "description": "Delete the file once its value is saved. Default false." },
          "reason": { "type": "string", "description": "Why, for the User; shown on a card when one is needed." }
        },
        "required": ["name", "fromFile"]
      },
      "annotations": {
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": false,
        "openWorldHint": false
      }
    }
  }
];
