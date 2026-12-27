#!/usr/bin/env bash
# Run the real DSH 0.3 worker profile (with the device permission plugin) against the fixture
# model and bridge. The allow run must execute the escalated bash call; the deny run must not.
set -euo pipefail
# This fixture runs inside the test container; keep everything it writes in /tmp/it removable by
# the host user that owns the temporary directory.
umask 000
export HOME=/tmp/it/home
export DSH_HOME=/tmp/it/home/.dsh
export FAKE_API_KEY=test-key
export ASTRO_PERMISSION_BRIDGE_URL=http://127.0.0.1:18080
export ASTRO_PERMISSION_BRIDGE_SECRET=test-secret
export FAKE_BRIDGE_SECRET=test-secret
export DSH_PERMISSION_MODE=workspace-write

mkdir -p "$DSH_HOME/profiles" /tmp/work
cp -R /repo/plugin-client/profile-worker "$DSH_HOME/profiles/worker"
dsh plugin --profile worker add /repo/plugin-client/worker-bundle >/dev/null 2>&1 || true
dsh plugin --profile worker add /repo/plugin-client/device-permission >/dev/null 2>&1 || true
dsh --profile worker --dump-config >/tmp/it/composed-worker.yml 2>/tmp/it/dump.err

node /tmp/it/fake-bridge.mjs >/tmp/it/bridge.out 2>/tmp/it/bridge.err &
BRIDGE_PID=$!
node /tmp/it/fake-model.mjs >/tmp/it/model.out 2>/tmp/it/model.err &
MODEL_PID=$!
cleanup() {
  kill "$BRIDGE_PID" "$MODEL_PID" 2>/dev/null || true
  # DSH creates some 0700 directories under HOME; let the host user remove the temp tree.
  chmod -R a+rwX /tmp/it/home 2>/dev/null || true
}
trap cleanup EXIT
sleep 0.7

run_one() {
  local mode="$1"
  local name="$2"
  local task="$3"
  : > /tmp/it/bridge-calls.jsonl
  : > /tmp/it/model-requests.jsonl
  echo "$mode" > /tmp/it/bridge-mode
  rm -f /tmp/work/APPROVED.txt
  cd /tmp/work
  set +e
  dsh --profile worker --patch /tmp/it/model-patch.yml --json "$task" \
    >"/tmp/it/$name.jsonl" 2>"/tmp/it/$name.err"
  echo "$?" > "/tmp/it/$name.exit"
  set -e
  if [ -f /tmp/work/APPROVED.txt ]; then echo yes > "/tmp/it/$name-approved.txt"; else echo no > "/tmp/it/$name-approved.txt"; fi
  cp /tmp/it/bridge-calls.jsonl "/tmp/it/bridge-calls-$name.jsonl"
  cp /tmp/it/model-requests.jsonl "/tmp/it/model-requests-$name.jsonl"
}

run_one allow allow "Run the approved escalation probe"
run_one deny deny "Run the denied escalation probe"
