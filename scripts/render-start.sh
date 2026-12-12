#!/usr/bin/env bash
set -Eeuo pipefail

cd "$(dirname "$0")/.."

mkdir -p ./storage

echo "Running database migrations..."
npm run migrate
echo "Seeding initial user..."
npm run seed

echo "Starting API server with embedded BullMQ worker..."
exec env EMBEDDED_WORKER=true NODE_OPTIONS="--max-old-space-size=192" node src/server.js
