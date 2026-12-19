#!/bin/bash
# Runs a child `claude` for a step-0 probe: in <cwd>, through the capture proxy
# on 127.0.0.1:<port> (0 = straight to the API), without the variables of an
# enclosing Claude Code session, without the user's hooks (side effects in her
# other apps) and without her MCP servers. Everything else (sign-in, model,
# settings, plugins) is her normal Claude Code. Usage:
#   run-claude.sh <port> <cwd> <claude args...>
set -euo pipefail
port="$1"; shift
cwd="$1"; shift
unset CLAUDECODE CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SESSION_ID CLAUDE_CODE_CHILD_SESSION \
  CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN CLAUDE_PID CLAUDE_CODE_CHILD_NOTES_DIR \
  CLAUDE_CODE_EXECPATH CLAUDE_CODE_SESSION_ATTENDED CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS \
  CLAUDE_EFFORT CLAUDE_CODE_SILENT_TURN_REMINDER_SECONDS
if [ "$port" != "0" ]; then
  export ANTHROPIC_BASE_URL="http://127.0.0.1:${port}"
fi
cd "$cwd"
exec claude "$@" \
  --settings '{"disableAllHooks":true}' \
  --strict-mcp-config --mcp-config '{"mcpServers":{}}'
