#!/bin/sh
# Nirman appliance — the entire install is this one command.
# No decisions, no editing files, no database knowledge.
#   sh install.sh
# Everything below is automatic; the script stops and explains in plain
# language only if something is genuinely impossible to continue past.

set -e

echo ""
echo "  Nirman — setting up your office server"
echo "  ──────────────────────────────────────"

# 1. Docker must exist. We cannot install Docker for the user safely across
#    every OS — but we say exactly what to do, in one line, then exit cleanly.
if ! command -v docker >/dev/null 2>&1; then
  echo ""
  echo "  Docker is not installed yet. Install it once:"
  echo "    Ubuntu/Debian :  curl -fsSL https://get.docker.com | sh"
  echo "    Windows/Mac   :  install Docker Desktop from docker.com"
  echo ""
  echo "  Then run this script again — it picks up exactly here."
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo ""
  echo "  Docker is installed but not running. Start Docker Desktop (or"
  echo "  'sudo systemctl start docker' on Linux) and run this script again."
  exit 1
fi
echo "  ✓ Docker found"

# 2. Password — generated, not requested. The user never types or even sees
#    it unless they go looking; it lives in .env, readable by the machine only.
if [ ! -f .env ]; then
  PASS=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' | head -c 32)
  printf 'POSTGRES_PASSWORD=%s\n' "$PASS" > .env
  chmod 600 .env
  echo "  ✓ Database password generated and stored (you never need it)"
else
  echo "  ✓ Existing configuration found — keeping it"
fi

# 3. Pull/build and start everything. First run downloads images + the OCR
#    model; that is minutes of the machine working, not the user.
echo ""
echo "  Installing — first time takes a few minutes (downloads)."
echo "  You can watch or walk away; it finishes by itself."
echo ""
docker compose -f docker-compose.onprem.yml up -d --build

# 4. Wait for the app to answer, then say the one thing the user needs:
#    the address to open. Detect LAN IP best-effort across platforms.
echo ""
echo "  Waiting for the system to come up…"
TRIES=0
until curl -sf http://localhost:3000/api/health >/dev/null 2>&1; do
  TRIES=$((TRIES+1))
  if [ "$TRIES" -gt 60 ]; then
    echo ""
    echo "  The app is taking longer than usual — it is almost certainly still"
    echo "  downloading the OCR model on first install. Check progress with:"
    echo "    docker compose -f docker-compose.onprem.yml logs -f web"
    exit 1
  fi
  sleep 5
done

IP=$(ipconfig getifaddr en0 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || echo "localhost")
echo ""
echo "  ──────────────────────────────────────────────"
echo "  Done. Nirman is running."
echo ""
echo "  Open this on any office phone or computer:"
echo ""
echo "      http://$IP:3000"
echo ""
echo "  Everything else is already automatic:"
echo "    ✓ database backups every night"
echo "    ✓ photo/document scanning (offline, free)"
echo "    ✓ restart-on-failure if the machine reboots"
echo ""
echo "  One optional step, once, whenever convenient:"
echo "    sh setup-offsite-backup.sh   — copies backups to free cloud storage"
echo "    so even fire/theft cannot lose data."
echo ""
