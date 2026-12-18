#!/usr/bin/env bash
# Fail if any dev or test server was left listening (AC41). Uses netstat -ano.
#   bash scripts/check-no-listeners.sh            check the machine for listeners owned by node processes
#   bash scripts/check-no-listeners.sh --self-test  open a server on purpose and require the check to fail
# Listeners that existed before our runs and belong to other programs are ignored: only PIDs running the node binary on PATH
# are inspected, and PIDs listed in KEEP_PIDS (space separated) are skipped.
set -uo pipefail

command -v netstat >/dev/null || { echo "check-no-listeners: netstat not found" >&2; exit 2; }

# PIDs of node processes that run the same node binary our scripts use (the one on PATH).
# Other programs ship their own node.exe (for example Adobe) and are not ours to judge.
node_pids() {
  local exe
  exe="$(node -p 'process.execPath')"
  if command -v powershell.exe >/dev/null 2>&1; then
    NODE_EXE="$exe" powershell.exe -NoProfile -Command 'Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:NODE_EXE } | ForEach-Object { $_.Id }' | tr -d '\r'
  else
    for p in $(pgrep -x node 2>/dev/null); do
      [ "$(readlink -f /proc/$p/exe 2>/dev/null)" = "$exe" ] && echo "$p"
    done
  fi
}

check() {
  local pids found=""
  pids=" $(node_pids | tr '\n' ' ') "
  while read -r proto local foreign state pid rest; do
    [ "$state" = "LISTENING" ] || continue
    case " ${KEEP_PIDS:-} " in *" $pid "*) continue ;; esac
    case "$pids" in *" $pid "*) found="$found
$proto $local pid=$pid" ;; esac
  done < <(netstat -ano | tr -d '\r')
  if [ -n "$found" ]; then
    echo "FAIL: node listeners still open:$found" >&2
    return 1
  fi
  echo "OK: no listeners"
}

if [ "${1:-}" = "--self-test" ]; then
  node -e "const s=require('node:net').createServer().listen(0,'127.0.0.1');setTimeout(()=>process.exit(0),20000)" &
  SPID=$!
  sleep 2
  if check >/dev/null 2>&1; then
    echo "self-test FAIL: an open server was not detected" >&2
    kill "$SPID" 2>/dev/null
    exit 1
  fi
  kill "$SPID" 2>/dev/null
  wait "$SPID" 2>/dev/null
  echo "self-test OK: an open server was detected"
  exit 0
fi

check
