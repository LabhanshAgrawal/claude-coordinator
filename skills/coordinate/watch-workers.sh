#!/bin/zsh
# usage: watch-workers.sh <roster.json> [interval-seconds]
# One line per change in a roster worker's live state (from `claude agents --json`):
#   <worker name> [<id>]: <old> -> <new>
# "gone" means the session is no longer listed (exited or removed). Exits when the
# roster has no worker left to watch (none running or done).
roster=$1 interval=${2:-30}
typeset -A last
while true; do
  ids=(${(f)"$(jq -r '.workers[] | select(.status=="running" or .status=="done") | .id' "$roster" 2>/dev/null)"})
  (( ${#ids} == 0 )) && { echo "no running workers left in $roster"; exit 0; }
  live=$(claude agents --json 2>/dev/null) || { sleep $interval; continue; }
  for id in $ids; do
    name=$(jq -r --arg id "$id" '.workers[] | select(.id==$id) | .name' "$roster")
    # background sessions report `state`; interactive ones report `status`
    # a background session listed with no process is a stale entry: treat it as gone
    state=$(jq -r --arg id "$id" '[.[] | select((.id==$id or (.sessionId|tostring|startswith($id))) and (.kind != "background" or .pid != null))][0] | if . == null then "gone" else (.state // .status // "unknown") end' <<<"$live")
    if [[ "${last[$id]-}" != "$state" ]]; then
      echo "$name [$id]: ${last[$id]:-start} -> $state"
      last[$id]=$state
    fi
  done
  sleep $interval
done
