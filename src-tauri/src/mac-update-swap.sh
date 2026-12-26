#!/bin/bash
set -u
umask 077
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

ROOT=$1
PID=$2
APP=$3
NEW=$4
TARGET=$5
STATE=$6
OPEN=$7
WAIT_TICKS=$8
CONFIRM_TICKS=${9:-150}
# The optional tenth argument is used only by integration tests.
HELPER_OVERRIDE=${10:-}
MODE=${11:-exchange}
BAK="$ROOT/previous.app"
LOG="$STATE.log"
TOKEN=${ROOT##*/}

private_node() {
  local mode
  [ ! -L "$1" ] && [ -O "$1" ] || return 1
  mode=$(/usr/bin/stat -f '%Lp' "$1") || return 1
  [[ "$mode" =~ ^[0-7]+$ ]] && [ "$((8#$mode & 022))" -eq 0 ]
}

private_log_or_missing() {
  [ ! -L "$1" ] && { [ ! -e "$1" ] || { [ -f "$1" ] && private_node "$1" && [ "$(/usr/bin/stat -f '%l' "$1")" = 1 ]; }; }
}

log() { printf '[%s] %s\n' "$(date -u +%FT%TZ)" "$*"; }

# Bound external commands so a blocked LaunchServices or copy cannot stall recovery.
run_bounded() {
  local limit=$1 child elapsed=0 rc
  shift
  "$@" &
  child=$!
  while kill -0 "$child" 2>/dev/null; do
    if [ "$elapsed" -ge "$limit" ]; then
      kill -KILL "$child" 2>/dev/null
      wait "$child" 2>/dev/null
      log "$(basename "$1") timed out"
      return 124
    fi
    elapsed=$((elapsed + 1))
    sleep 0.2
  done
  wait "$child"
  rc=$?
  log "$(basename "$1") exit=$rc"
  return "$rc"
}

run_bounded_quiet() {
  local limit=$1 child elapsed=0 rc
  shift
  "$@" >/dev/null 2>&1 &
  child=$!
  while kill -0 "$child" 2>/dev/null; do
    if [ "$elapsed" -ge "$limit" ]; then
      kill -KILL "$child" 2>/dev/null
      wait "$child" 2>/dev/null
      log "$(basename "$1") timed out"
      return 124
    fi
    elapsed=$((elapsed + 1))
    sleep 0.2
  done
  wait "$child"
  return $?
}

run_marker_helper() {
  local runner=$1 bundle=$2
  shift 2
  "$runner" 25 "${HELPER_OVERRIDE:-"$bundle/Contents/MacOS/u-king-mini"}" mac-update-marker "$@"
}

probe_marker_helper() {
  local bundle=$1 output
  output=$(run_marker_helper run_bounded "$bundle" probe) &&
    printf '%s\n' "$output" | /usr/bin/grep -qx 'uking-mac-update-marker-v1' && return 0
  log "marker helper capability probe failed at $bundle: $output"
  return 1
}

mark_state() {
  run_marker_helper run_bounded "$APP" write-state "$APP" "$1" "$TARGET" "$2"
}

clear_ready() {
  run_marker_helper run_bounded "$NEW" remove-state "$APP" .ready || log "could not remove ready marker"
}

failed() {
  log "$1"
  if ! run_marker_helper run_bounded "$NEW" write-state "$APP" .failed "$TARGET" "$1"; then
    log "could not save failure marker"
  fi
}

# An early permission failure must not execute a helper from an unsafe stage.
trusted_stage=0
superseded=0
finish() {
  local status=$?
  if [ "$status" -ne 0 ] && [ "$superseded" -eq 0 ]; then
    if [ ! -e "$APP" ] && [ "$trusted_stage" -eq 1 ] && [ "$MODE" = journaled-rename ]; then
      run_marker_helper run_bounded "$NEW" recover-missing "$ROOT" || log "could not restore previous bundle"
    fi
    if [ -d "$APP" ]; then
      run_bounded 75 "$OPEN" -n "$APP" || log "installed bundle launch failed"
    fi
  fi
  log "swap exit=$status"
}
trap finish EXIT

if ! { [[ "$TOKEN" =~ ^\.U-King\.update\.[0-9]+\.[0-9]+$ ]] &&
       [ "${ROOT%/*}" = "${APP%/*}" ] &&
       [ "$STATE" = "${APP%/*}/.${APP##*/}.uking-update" ] &&
       [ -d "$ROOT" ] && private_node "$ROOT" &&
       private_log_or_missing "$LOG"; }; then
  reason="unsafe Mac update directory or log"
  log "$reason"
  run_marker_helper run_bounded "$APP" write-state "$APP" .failed "$TARGET" "$reason" ||
    log "could not save failure marker"
  exit 1
fi
trusted_stage=1
if ! exec >> "$LOG" 2>&1; then
  failed "could not open update log"
  exit 1
fi

replace_bundle() {
  if [ "$MODE" = journaled-rename ]; then
    run_marker_helper run_bounded "$NEW" rename-bundles "$APP" "$TOKEN" "$2"
  else
    run_marker_helper run_bounded "$NEW" swap-bundles "$APP" "$TOKEN" "$1"
  fi
}

try_move() {
  local attempt
  for attempt in 1 2 3 4 5; do
    # BSD mv interprets an existing directory as a destination to move inside.
    if [ -e "$2" ] || [ -L "$2" ]; then return 1; fi
    if run_bounded 25 /bin/mv "$1" "$2"; then return 0; fi
    sleep 0.2
  done
  return 1
}

launch_attempted=0
installed_id=

# An older script may have survived another installation. Never clean up or
# relaunch a bundle now owned by somebody else, even when its version matches.
require_ownership() {
  local ready="$STATE.ready" current
  if [ -n "$installed_id" ] && [ ! -L "$APP" ] &&
     [ "$(/usr/bin/stat -f '%d:%i' "$APP")" = "$installed_id" ] &&
     [ -f "$ready" ] && private_log_or_missing "$ready" &&
     [ "$(/usr/bin/stat -f '%z' "$ready")" -le 4096 ] &&
     current=$(/bin/cat "$ready") && [ "$current" = "$(printf '%s\n%s' "$TARGET" "$TOKEN")" ]; then
    return 0
  fi
  superseded=1
  log "installation or update token changed; leaving application and backup intact"
  exit 1
}

complete_if_confirmed() {
  if run_marker_helper run_bounded_quiet "$NEW" check-confirmed "$APP" "$TARGET" "$TOKEN"; then
    require_ownership
    log "first start confirmed"
    clear_ready
    if ! run_bounded 150 /bin/rm -rf "$ROOT"; then
      log "could not finish cleaning update staging directory"
    fi
    exit 0
  fi
}

updated_pids() {
  local ps_out uid process executable
  ps_out=$(/bin/ps -ww -axo uid=,pid=,comm=) || return 1
  printf '%s\n' "$ps_out" |
    while read -r uid process executable; do
      [ "$uid" = "$EUID" ] && [ "$process" != "$PID" ] && [ "$process" != "$$" ] || continue
      if [ "$executable" = "$APP/Contents/MacOS/u-king-mini" ] ||
         [ "$executable" = "$ROOT/rejected.app/Contents/MacOS/u-king-mini" ] ||
         [ "$executable" = "$ROOT/restore.app/Contents/MacOS/u-king-mini" ]; then
        printf '%s\n' "$process"
      fi
    done
}

stop_updated_processes() {
  local tick process pids
  pids=$(updated_pids) || { log "could not inspect running updated processes"; return 1; }
  for process in $pids; do kill -TERM "$process" 2>/dev/null || :; done
  for tick in 1 2 3 4 5 6 7 8 9 10; do
    pids=$(updated_pids) || { log "could not inspect running updated processes"; return 1; }
    [ -n "$pids" ] || return 0
    sleep 0.2
  done
  for process in $pids; do kill -KILL "$process" 2>/dev/null || :; done
  for tick in 1 2 3 4 5; do
    pids=$(updated_pids) || { log "could not inspect running updated processes"; return 1; }
    [ -n "$pids" ] || return 0
    sleep 0.2
  done
  log "updated process did not exit before rollback relaunch"
  return 1
}

rollback() {
  local stopped_ok=1
  if [ "$launch_attempted" -eq 1 ]; then
    require_ownership
    complete_if_confirmed
    require_ownership
  fi
  failed "$1"
  if ! probe_marker_helper "$APP"; then
    if probe_marker_helper "$BAK"; then
      if run_marker_helper run_bounded_quiet "$BAK" check-confirmed "$APP" "$TARGET" "$TOKEN"; then
        log "rollback state: first start confirmed according to backup helper"
      fi
    else
      log "neither installed nor backup bundle supports marker reads; see capability probe failures above"
    fi
  fi
  clear_ready
  if [ "$launch_attempted" -eq 1 ]; then
    if ! stop_updated_processes; then stopped_ok=0; fi
  fi
  # Prepare the restoration while APP is still present, then exchange atomically.
  if ! run_bounded 150 /usr/bin/ditto "$BAK" "$ROOT/restore.app" ||
     ! replace_bundle restore.app restore.app; then
    failed "$1. Rollback failed. Check backup at $BAK"
    return 1
  fi
  if [ "$MODE" = exchange ] && ! try_move "$ROOT/restore.app" "$ROOT/rejected.app"; then
    log "rejected bundle remains at $ROOT/restore.app"
  fi
  /bin/rm -f "$ROOT/.swapping" || log "could not clear swap recovery marker"
  log "rollback restored previous bundle"
  # Check again after restoring so single-instance contention is reported before the relaunch attempt.
  if [ "$launch_attempted" -eq 1 ]; then
    if [ "$stopped_ok" -eq 0 ] || ! stop_updated_processes; then
      failed "$1. Previous bundle restored, but could not confirm that the updated process exited"
      return 1
    fi
  fi
}

log "waiting for old process pid=$PID, target=$TARGET"
ticks=0
while kill -0 "$PID" 2>/dev/null; do
  if [ "$ticks" -ge "$WAIT_TICKS" ]; then
    failed "old process did not exit before deadline"
    exit 1
  fi
  ticks=$((ticks + 1))
  sleep 0.5
done

if [ ! -d "$NEW" ] || [ ! -d "$APP" ]; then
  failed "staged or installed bundle missing"
  exit 1
fi
if ! probe_marker_helper "$NEW"; then
  failed "verified staged bundle lacks the required marker helper; installed bundle unchanged"
  exit 1
fi
# Keep staged.app runnable for manual recovery until the new version confirms startup.
# Exchange prepares previous.app in place. Journaled rename reserves it for the old bundle.
case "$MODE" in
  exchange) COPY="$BAK" ;;
  journaled-rename) COPY="$ROOT/incoming.app" ;;
  *) failed "unknown Mac update mode"; exit 1 ;;
esac
log "preparing $MODE"
if [ -e "$BAK" ] || [ -L "$BAK" ] || [ -e "$COPY" ] || [ -L "$COPY" ] ||
   ! run_bounded 150 /usr/bin/ditto "$NEW" "$COPY" ||
   ! replace_bundle previous.app incoming.app; then
  if [ "$MODE" = journaled-rename ] && [ -d "$BAK" ] && [ -d "$APP" ] && [ ! -e "$COPY" ]; then
    rollback "could not complete journaled install"
  else
    failed "could not install updated bundle"
  fi
  exit 1
fi
if ! probe_marker_helper "$APP"; then
  rollback "installed bundle lacks the required marker helper"
  exit 1
fi
if ! mark_state .ready "$TOKEN"; then
  rollback "could not write update confirmation marker"
  exit 1
fi
installed_id=$(/usr/bin/stat -f '%d:%i' "$APP")
require_ownership
log "launching new bundle"
launch_attempted=1
if ! run_bounded 75 "$OPEN" -n "$APP"; then
  rollback "could not launch updated bundle"
  exit 1
fi
log "new bundle launch accepted; awaiting first-start confirmation"
ticks=0
while [ "$ticks" -lt "$CONFIRM_TICKS" ]; do
  complete_if_confirmed
  ticks=$((ticks + 1))
  sleep 0.2
done
rollback "updated bundle did not confirm first start before deadline"
exit 1
