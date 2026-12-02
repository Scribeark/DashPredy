#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PID_FILE="$ROOT_DIR/logs/python_engine.pid"

if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE")"
  if kill -0 "$PID" 2>/dev/null; then
    kill "$PID"
    rm -f "$PID_FILE"
    echo "✓ Stopped DashPredy Python Engine (PID $PID)."
    exit 0
  fi
  rm -f "$PID_FILE"
fi

pkill -f "src.execution.daemon" 2>/dev/null && echo "✓ Stopped DashPredy Python Engine." || echo "ℹ DashPredy Python Engine is not running."
