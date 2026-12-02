#!/bin/sh
# One-command offsite backup setup. The only interactive moment is picking
# your cloud provider and one browser sign-in — everything else is automatic.
set -e

echo ""
echo "  Offsite backup — one-time setup"
echo "  ───────────────────────────────"
echo ""
echo "  Your backups will be copied ENCRYPTED to free cloud storage every hour."
echo "  Even if the office machine is stolen or destroyed, nothing is lost"
echo "  beyond the current day."
echo ""
echo "  You will now be asked two things:"
echo "    1. which cloud storage to use — free options:"
echo "         Backblaze B2  (10 GB free — recommended)"
echo "         Cloudflare R2 (10 GB free)"
echo "         Google Drive  (15 GB free, uses any Gmail)"
echo "    2. a browser sign-in or keys for that provider"
echo ""
echo "  Then choose an encryption password. Write it down somewhere safe"
echo "  offline — it is the ONLY thing needed to read your backups, and"
echo "  nobody (including us) can recover it for you."
echo ""
read -r -p "  Press Enter when ready…" _

mkdir -p .rclone-tmp
docker compose -f docker-compose.onprem.yml run --rm --no-deps \
  --entrypoint rclone offsite-setup config

# verify the crypt remote exists before enabling the service
if docker compose -f docker-compose.onprem.yml run --rm --no-deps \
     --entrypoint rclone offsite-setup listremotes 2>/dev/null | grep -q "offsite-crypt:"; then
  docker compose -f docker-compose.onprem.yml --profile offsite up -d offsite
  echo ""
  echo "  ✓ Done — backups now replicate offsite every hour, automatically."
  echo "    Nothing further to do, ever."
else
  echo ""
  echo "  The encrypted remote 'offsite-crypt' was not found. During rclone"
  echo "  config, create a remote of type 'crypt' named exactly: offsite-crypt"
  echo "  wrapping your cloud remote, then run this script again."
  exit 1
fi
