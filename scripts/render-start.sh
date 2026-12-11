#!/usr/bin/env bash
set -Eeuo pipefail

cd "$(dirname "$0")/.."

SERVER_PID=""
WORKER_PID=""

shutdown() {
  local exit_code=$?
  trap - EXIT INT TERM

  for pid in "$SERVER_PID" "$WORKER_PID"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done

  for pid in "$SERVER_PID" "$WORKER_PID"; do
    if [[ -n "$pid" ]]; then
      wait "$pid" 2>/dev/null || true
    fi
  done

  exit "$exit_code"
}

trap shutdown EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p ./storage

echo "Running database migrations..."
npm run migrate
echo "Seeding initial user..."
npm run seed

echo "Starting BullMQ worker..."
node src/worker.js &
WORKER_PID=$!

echo "Starting HTTP server..."
node src/server.js &
SERVER_PID=$!

# If either process exits, stop the other one and let Render restart the service.
set +e
wait -n "$SERVER_PID" "$WORKER_PID"
status=$?
set -e
exit "$status"
