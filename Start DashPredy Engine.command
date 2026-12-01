#!/usr/bin/env bash
# Double-click in macOS Finder or run from anywhere in Terminal to start the DashPredy 24/7 Docker Engine
exec "$(dirname "$0")/scripts/start_docker_engine.sh"
