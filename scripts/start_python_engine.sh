#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

PYTHON_BIN="$ROOT_DIR/venv/bin/python"
if [ ! -x "$PYTHON_BIN" ]; then
  echo "✖ Local Python venv not found at $PYTHON_BIN"
  exit 1
fi

if [ ! -f "$ROOT_DIR/.env.local" ] && [ -f "$ROOT_DIR/apps/web/.env.local" ]; then
  cp "$ROOT_DIR/apps/web/.env.local" "$ROOT_DIR/.env.local"
fi

mkdir -p "$ROOT_DIR/logs"
PID_FILE="$ROOT_DIR/logs/python_engine.pid"
LOG_FILE="$ROOT_DIR/logs/python_engine.log"

if [ "${1:-}" = "--bg" ]; then
  if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
    echo "✓ DashPredy Python Engine is already running in background (PID $(cat "$PID_FILE"))."
    echo "  View logs : tail -f $LOG_FILE"
    echo "  Stop      : ~/Documents/DASHPREDY/scripts/stop_python_engine.sh"
    exit 0
  fi
  echo "▶ Starting DashPredy 24/7 Python Engine in background (no Docker needed)..."
  nohup env PYTHONPATH="$ROOT_DIR" "$PYTHON_BIN" -m src.execution.daemon >> "$LOG_FILE" 2>&1 &
  echo $! > "$PID_FILE"
  sleep 2
  echo "✓ Running in background (PID $(cat "$PID_FILE"))."
  echo "  View live logs : tail -f $LOG_FILE"
  echo "  Stop engine    : ~/Documents/DASHPREDY/scripts/stop_python_engine.sh"
  tail -n 15 "$LOG_FILE" || true
  exit 0
fi

echo "▶ Starting DashPredy 24/7 Python Engine (No Docker required · Press Ctrl+C to stop)..."
echo "  Synced automatically with your DashPredy Global Settings & .env.local"
echo ""
exec env PYTHONPATH="$ROOT_DIR" "$PYTHON_BIN" -m src.execution.daemon "$@"
