# Terminus shell integration (bash).
#
# We hijack HOME so bash (as a login shell, per pty_helper.py's -l flag)
# looks here for .bash_profile. This file immediately restores HOME to the
# user's real value, then chain-loads whichever of .bash_profile/.bash_login
# /.profile the user actually has, matching bash's own normal lookup order.

export HOME="${TERMINUS_ORIG_HOME:-$HOME}"
unset TERMINUS_ORIG_HOME

# bash computes HISTFILE's default (~/.bash_history) from $HOME at its own
# startup, before this script ever runs -- using the fake HOME we're about
# to abandon. Force it back explicitly, or bash's command history for this
# session would otherwise still end up written into the plugin's resources
# folder instead of the user's real home.
export HISTFILE="$HOME/.bash_history"

for __rt_f in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
  if [[ -f "$__rt_f" ]]; then
    source "$__rt_f"
    break
  fi
done
unset __rt_f

# bash has no native preexec hook, so this uses the well-known DEBUG-trap
# pattern (as popularized by rcaloras/bash-preexec): a guard flag ensures
# the trap -- which fires before EVERY simple command, including ones
# nested inside a compound command -- only emits once per submitted
# command line, reset by PROMPT_COMMAND right before the next prompt draws.
__rt_preexec_armed=1

__rt_preexec() {
  [[ -n "${COMP_LINE:-}" ]] && return   # don't fire during tab-completion
  [[ "$BASH_COMMAND" == "$PROMPT_COMMAND" ]] && return
  [[ "$__rt_preexec_armed" != 1 ]] && return
  __rt_preexec_armed=0
  # The command, for naming the terminal after a long-running one (OSC
  # 633;E, VS Code's convention). The DEBUG trap only sees the first simple
  # command of the line, which is the one that names it. Control characters
  # are dropped so it can't end or break the sequence.
  local __rt_cmd="${BASH_COMMAND//[$'\001'-$'\037'$'\177']/}"
  printf '\033]633;E;%s\007' "${__rt_cmd:0:200}"
  printf '\033]133;C\007'
}
trap '__rt_preexec' DEBUG

__rt_precmd() {
  local exit_code=$?
  # A foreground program (a fullscreen TUI, Claude Code's own CLI included)
  # can enable DEC private modes -- focus reporting, bracketed paste, mouse
  # tracking -- that are terminal-level state, not tied to that program's
  # lifetime. If it exits (or crashes) without disabling what it turned on,
  # xterm.js keeps honoring the mode against this now-plain shell: e.g. with
  # focus reporting still armed, every later pane/tab focus change writes a
  # raw ESC[I/ESC[O into this shell, which has no handler for it and echoes
  # the bytes back as literal garbage on the input line. Disabling them
  # unconditionally on every fresh prompt (a harmless no-op if already off)
  # guarantees a returned-to shell prompt never inherits stray state from
  # whatever ran before it.
  printf '\033[?1004l\033[?2004l\033[?1000l\033[?1002l\033[?1003l\033[?1006l\033[?1015l\033[?1016l'
  printf '\033]133;D;%d\007' "$exit_code"
  # Custom cwd-tracking channel (OSC 7, plain path -- no file:// wrapping or
  # hostname, since Terminus is the only consumer and parsing that back out
  # would be pure overhead for no benefit here).
  printf '\033]7;%s\007' "$PWD"
  __rt_preexec_armed=1
}
PROMPT_COMMAND="__rt_precmd${PROMPT_COMMAND:+; $PROMPT_COMMAND}"

# Claude in any folder. Terminus's hooks live in the vault's
# .claude/settings.local.json, which Claude only reads when it's started in
# the vault: a terminal left in a project folder never told Terminus a turn
# had ended or needed an answer. The same hooks are also in a settings file
# (TERMINUS_HOOK_SETTINGS), and `claude` here passes it with --settings, so
# they run wherever Claude starts. Claude Code runs a hook found in both
# places once.
#
# The user's profile (and the .bashrc it sources) has already run above, so
# a `claude` alias of theirs gets --settings added to it; a `claude`
# function of theirs is left alone. bash 3.2 (macOS's) has no
# BASH_ALIASES, so the alias is read back from `alias claude`, whose output
# is already shell-quoted. `function claude` rather than `claude()`, so the
# alias can't be expanded into the definition.
__rt_wrap_claude() {
  [[ -n "${TERMINUS_HOOK_SETTINGS:-}" && -f "$TERMINUS_HOOK_SETTINGS" ]] || return 0
  local current
  if current="$(alias claude 2>/dev/null)"; then
    eval "current=${current#alias claude=}"
    alias claude="$current --settings $(printf '%q' "$TERMINUS_HOOK_SETTINGS")"
  elif ! declare -F claude >/dev/null; then
    function claude {
      if [[ -f "${TERMINUS_HOOK_SETTINGS:-}" ]]; then
        command claude --settings "$TERMINUS_HOOK_SETTINGS" "$@"
      else
        command claude "$@"
      fi
    }
  fi
}
__rt_wrap_claude
unset -f __rt_wrap_claude
