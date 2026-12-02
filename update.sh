#!/bin/sh
# One-command update. Safe to run any time; the system keeps working
# and restarts itself into the new version.
set -e
echo "Updating Nirman…"
git pull --ff-only 2>/dev/null || echo "(no git updates — continuing with local build)"
docker compose -f docker-compose.onprem.yml up -d --build
docker compose -f docker-compose.onprem.yml --profile offsite up -d offsite 2>/dev/null || true
echo "Done — the system restarted itself into the latest version."
