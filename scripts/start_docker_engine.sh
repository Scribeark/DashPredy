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
  echo "✖ Docker Desktop did not finish starting yet. Open Docker Desktop manually, wait for the green engine icon, and re-run:"
  echo "  ~/Documents/DASHPREDY/scripts/start_docker_engine.sh"
  exit 1
fi

if [ ! -f ".env.local" ]; then
  if [ -f "apps/web/.env.local" ]; then
    cp "apps/web/.env.local" ".env.local"
  else
    echo "✖ Missing .env.local in $(pwd). Copy .env.example to .env.local and add your API keys."
    exit 1
  fi
fi

echo "▶ Building & starting DashPredy 24/7 Engine in Docker (restart: unless-stopped)..."
DOCKER_BUILDKIT=0 docker compose up -d --build dashpredy-engine

echo ""
echo "✓ DashPredy 24/7 Engine is running in Docker!"
echo "  View live logs      : docker logs -f dashpredy-engine"
echo "  Stop engine         : docker compose -f ~/Documents/DASHPREDY/docker-compose.yml stop dashpredy-engine"
echo "  Retrain models      : docker compose -f ~/Documents/DASHPREDY/docker-compose.yml --profile train run --rm dashpredy-trainer"
echo ""
docker logs --tail 25 dashpredy-engine || true
