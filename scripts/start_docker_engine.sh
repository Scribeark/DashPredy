#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

echo "▶ Checking Docker Desktop..."
if ! docker info >/dev/null 2>&1; then
  echo "▶ Docker Desktop is not running. Launching Docker Desktop..."
  open -a Docker
  echo -n "▶ Waiting for Docker daemon"
  for i in $(seq 1 45); do
    if docker info >/dev/null 2>&1; then
      echo " ready!"
      break
    fi
    echo -n "."
    sleep 2
  done
fi

if ! docker info >/dev/null 2>&1; then
  echo ""
  echo "✖ Docker Desktop did not finish starting yet. Open Docker Desktop manually, wait for the green engine icon, and re-run ./scripts/start_docker_engine.sh"
  exit 1
fi

if [ ! -f ".env.local" ]; then
  echo "✖ Missing .env.local with BYBIT_DEMO_API_KEY and BYBIT_DEMO_API_SECRET."
  exit 1
fi

echo "▶ Building & starting DashPredy 24/7 AI Engine in Docker (restart: unless-stopped)..."
docker compose up -d --build dashpredy-engine

echo ""
echo "✓ DashPredy 24/7 Engine is running in Docker!"
echo "  View live scan logs : docker logs -f dashpredy-engine"
echo "  Stop engine         : docker compose stop dashpredy-engine"
echo "  Retrain AI models   : docker compose --profile train run --rm dashpredy-trainer"
echo ""
docker logs --tail 25 dashpredy-engine || true
