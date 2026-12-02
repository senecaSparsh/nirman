# Hand-it-over self-hosting — the appliance model

The business runs Nirman on its own office machine. No cloud bills, no
per-message SMS/WhatsApp gateway fees, no server-maintenance contract.

## What the machine needs

Any always-on office machine — a ₹25,000 mini-PC is enough for a 50-user
company: 4 cores, 8 GB RAM (16 GB comfortable — the OCR model wants ~5 GB),
120 GB SSD, one Ethernet port. No GPU required; OCR runs on CPU, just slower.

## Install (once, ~20 minutes, mostly downloads)

1. Install Docker on the machine (docker.com — one installer on Windows/Mac,
   one command on Ubuntu).
2. Copy this folder onto the machine.
3. Create `.env` with one line: `POSTGRES_PASSWORD=<pick-a-strong-one>`
4. `docker compose -f docker-compose.onprem.yml up -d`
5. Open `http://<machine-ip>:3000` from any office phone or PC.
   First start takes a few minutes — migrations, seed, and the one-time
   OCR model download (~4.5 GB, never repeated).

## The free operating model — nothing metered

| Need                        | How it's free                                                                                                                       |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| SMS alerts + OTPs           | The office Android phone with the company SIM runs the open-source SMS-gateway app (MIT) — messages go out on the SIM's own bundle  |
| Document/DPR scanning (OCR) | The bundled ollama service reads photos locally — no API keys, no per-image cost, works offline                                     |
| Email                       | Settings → Integrations → Email with the company's existing Gmail/Zoho SMTP                                                         |
| Backups                     | Automatic nightly dumps into `./pgbackups` — copy to a USB drive weekly, keep one offsite                                           |
| Updates                     | `git pull && docker compose -f docker-compose.onprem.yml up -d --build` — or hand a non-technical person the one-line update script |

## What deliberately does NOT live here

- WhatsApp Business — Meta's Cloud API is metered by them no matter where
  you host; the system prefers the free SMS channel for internal alerts and
  reserves WhatsApp for customer-facing messages where the cost is justified.
- Internet dependency — everything above works on the office LAN even when
  the internet is down, except external SMS/WhatsApp delivery itself.

## The honest maintenance burden

Weekly: copy the backup folder to USB (2 minutes). Monthly: run the update
command (5 minutes, mostly automated). That is the whole contract — there is
no server to "maintain" beyond a machine that stays powered on, which the
office already does for its inverter/IPC/CCTV box.
