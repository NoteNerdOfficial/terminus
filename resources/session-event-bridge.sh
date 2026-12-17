#!/usr/bin/env bash
# Session-event hook bridge for the Terminus Obsidian plugin.
#
# One bridge for the hooks the Multi-agent experience adds on top of the
# three Classic ones: SessionStart, SessionEnd, UserPromptSubmit and
# StopFailure (a turn that ended in an error, the lead's or a subagent's), and,
# while subagents are tracked, the lead's Agent tool call (PreToolUse),
# SubagentStart and SubagentStop; and the Read tool's PostToolUse, which
# says which files Claude read for the group's "Claude also opened", and its
# PreToolUse, which refuses a file the group ignores. Each payload carries its own
# hook_event_name, so they share a script and a route (/session-event)
# rather than one of each. Only installed while the Multi-agent experience
# is selected (see provisionSettings.ts).
#
# The Agent call goes here rather than to hook-bridge.sh because it edits no
# file: there's no snapshot to take, only the subagent's task description.
#
# Same environment contract as the other bridges: runs as a subprocess of
# the shell inside a Terminus PTY panel, so it inherits TERMINUS_HOOK_PORT
# and TERMINUS_HOOK_TOKEN from it, and does nothing at all outside one.
#
# Always exits 0. Prints only what the plugin answers, which is empty for
# every event but SessionStart and UserPromptSubmit, whose stdout Claude
# Code adds to Claude's context, and the Read tool's PreToolUse; a status
# update has no business putting anything there. At SessionStart the plugin
# may answer a short note for that context (while agents may delegate on
# their own) and the Terminus group's files and ignored files; at
# UserPromptSubmit, what changed in those since. To a Read of an ignored
# file it answers Claude Code's JSON decision refusing it, and to any other
# read nothing, which lets it go ahead. An unreachable review server just
# means this one event goes unrecorded, and a read goes ahead.
set -u

INPUT="$(cat)"

if [ -z "${TERMINUS_HOOK_TOKEN:-}" ] || [ -z "${TERMINUS_HOOK_PORT:-}" ]; then
  exit 0
fi

# -f: an error page (403 for an expired token, say) prints nothing.
CONTEXT="$(curl -s -f -m 5 \
  -X POST "http://127.0.0.1:${TERMINUS_HOOK_PORT}/session-event" \
  -H "Authorization: Bearer ${TERMINUS_HOOK_TOKEN}" \
  -H "Content-Type: application/json" \
  --data-binary "$INPUT" \
  2>/dev/null)"

if [ -n "$CONTEXT" ]; then
  printf '%s\n' "$CONTEXT"
fi

exit 0
