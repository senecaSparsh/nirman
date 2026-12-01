# Nirman Inventory OS — Agent Guide

> **Read `DECISIONS.md` (repo root) before scoping any work.** It is the single
> routing index that merges owner transcripts + competitor research + UX research
> into one ranked backlog, and tells you where to drill for evidence. The #1
> finding: the schema is ~95% complete — most "gaps" are UI-wiring gaps, not
> missing modules. Check the schema before assuming anything needs building.

> **Before picking work, read `docs/LAUNCH-BOARD.md`**: the live to-do list, updated 2026-10-30.

## Production Access (VPS + Coolify)

Credentials are saved in `.env.prod-secrets` (gitignored). Run
`./scripts/setup-prod-access.sh` to recreate it if missing.

- **VPS**: `ssh nirman-vps` (SSH key `~/.ssh/devin_nirman`, alias in `~/.ssh/config`)
- **Domain**: `https://nirman.life`
- **Coolify dashboard**: `http://82.41.67.34:8000`
- **Coolify API token**: Deploy permission (30-day expiry — renew before Oct 15, 2026)
- **VirtFusion panel**: `https://compute.heavencloud.online/server/2bd51fbb-4772-403b-af19-c6b1bbf0154e`
- **VNC**: `82.41.67.106:5917` (password in `.env.prod-secrets`, enable from panel)

**Scripts:**

- `./scripts/deploy-prod.sh` — trigger deploy via Coolify API + wait for health
- `./scripts/prod-health-check.sh` — check all containers, proxy, health; auto-fix common issues
- `./scripts/setup-prod-access.sh` — one-time setup to save credentials

**Known issue — sidecar containers after deploy**: If `scheduler` or `backup`
containers crash-loop after a deploy, their script files may be missing from
the VPS. Fix: `./scripts/prod-health-check.sh` (auto-uploads + restarts).

**Known issue — proxy network after deploy**: If HTTPS times out but HTTP works,
the `coolify-proxy` container isn't on the app network. Fix:
`ssh nirman-vps 'docker network connect oa346mulnes3pgn6gmij6dih coolify-proxy'`

## Local databases and auth mode (read before verifying anything)

Two local Postgres databases matter, and confusing them has repeatedly
produced phantom evidence:

- `nirman_rotation_test` — the **scratch/demo database**. The demo personas
  (Vardaan Kumar/OWNER, Manish Kumar/FINANCE_HEAD, Raviraj Singh/PROCUREMENT,
  Mani Singh/SALES, Yash Saxena/SITE_ENGINEER) live here with their projects,
  and every training video + deep-write audit (2026-11-30/12-01) ran against
  it. **Run the dev server against this DB when testing:**
  `DATABASE_URL="postgresql://sparshagarwal@127.0.0.1:5432/nirman_rotation_test?schema=public" pnpm --filter web dev` — the `--filter web` matters: root `pnpm dev` goes through turbo, whose strict env mode strips the inline DATABASE_URL before it reaches Next
- `nirman_inventory` — what `apps/web/.env` points at by default. Treat as
  near-live: it mirrors the real ledger's shape, and AGENTS.md write guards
  apply. Do not write test data here; verify with psql before assuming which
  DB the running dev server uses (`ps eww <next-server pid> | tr ' ' '\n' | grep DATABASE_URL`).

`AUTH_BYPASS` interacts critically: when `true`, `getSession()` ignores the
real Better-Auth session entirely and every API call resolves identity via
the bypass user (first OWNER in the DB — in rotation_test that is Amit
Patil, not Vardaan). Effect: UI renders the demo-login persona (client-side
session) while every write/permission check executes as the bypass user —
split-brain identity. All positive workflow verification stays valid, but
permission-denial and attribution testing is impossible. For real-auth
testing keep `AUTH_BYPASS=false` in `apps/web/.env` (current state) — the
one-click demo buttons create genuine sessions.

Auth endpoints are rate-limited in middleware: **10 attempts/IP/minute across
sign-in, demo-login, bootstrap, password and otp paths** (skipping the limiter
entirely when AUTH_BYPASS=true). One one-click login consumes ~4-5 of the
budget by itself (the sign-in page fires /api/auth/bootstrap up to 3x per load,
plus demo-login plus sign-in) — so even a single retry inside the same minute
429s with "Too many attempts". Probes that log in every run land back on
/sign-in intermittently — the limiter, not a product bug. Cache Playwright storageState
per role instead (pattern in use: `/tmp/nirman-sessions/<role>.json`, valid
~50min) and reuse it across probes.

## Commands

- `pnpm dev` — run web dev server (Turbopack) with **auto-recovery wrapper**. The
  wrapper (`apps/web/scripts/dev-with-recovery.mjs`) monitors the dev server for
  Turbopack cache-desync errors and automatically kills → clears `.next` → restarts
  with exponential backoff. It also watches `node_modules/.pnpm` (dependency changes)
  and `prisma/schema.prisma` (auto-runs `db:generate` + restart). Max 10 restarts per
  5-minute window; counter resets after 5 min of stable uptime. Uses port 3000,
  falls back to 3001. **This is the default — you should rarely need `dev:clean` or
  `dev:raw` anymore.** It binds to `127.0.0.1` only (`next dev` defaults to all
  interfaces, which exposed the sign-in page to the LAN). To test from a phone on the
  LAN, run `DEV_HOST=0.0.0.0 pnpm dev`; `dev:raw` binds to localhost too.
- `pnpm dev:clean` — wipe `apps/web/.next` then start with the auto-recovery wrapper.
  Use only if the wrapper itself is stuck in a loop (it will exit after 10 restarts
  and tell you to run this).
- `pnpm --filter web dev:raw` — bypass the wrapper and run `next dev --turbopack`
  directly. Use for debugging the wrapper itself.
- `pnpm build` — workspace-wide production build via Turbo. **Uses webpack, not
  Turbopack** (`next build --webpack` in the web package). Turbopack production
  builds have a known "module factory is not available" bug triggered by the
  `export *` pattern in Prisma's generated client (vercel/next.js#86132, #88534,
  #86714). Webpack is stable for production builds. Dev still uses Turbopack
  (fast HMR) with the auto-recovery wrapper. Use `pnpm --filter web build:turbo`
  only if you're testing a Turbopack-specific build issue.
- `pnpm --filter web start:wrapped` — start production server with the
  auto-recovery wrapper (`scripts/start-with-recovery.mjs`). Used in production.
  Handles graceful shutdown (30s drain on SIGTERM), crash auto-restart (max 5
  in 10min), and health checks (polls `/api/health` every 30s, restarts on 3
  consecutive failures). `pnpm --filter web start` runs `next start` directly
  (no wrapper) for local testing.
- `pnpm lint` / `pnpm typecheck` — workspace-wide via Turbo.
- `pnpm db:generate` — regenerate Prisma client after schema changes. The auto-recovery
  wrapper watches `schema.prisma` and will auto-run this + restart, but you can run it
  manually too. **The `globalForPrisma` singleton in `packages/db/src/index.ts` caches
  the `PrismaClient` instance in `globalThis`**, which survives Turbopack hot reloads.
  A stale cached client will cause runtime `Cannot read properties of undefined (reading
'findMany')` errors for any model added after the client was first loaded. The wrapper
  detects this error signature and auto-restarts.
- `pnpm db:push` — push schema to DB (dev). `pnpm db:migrate` for migrations.
  **Also mirror schema changes into `nirman_inventory_test`** — the service suite
  runs against that DB and does NOT get `db:push`. A `DATABASE_URL=... npx prisma
db push` does NOT override (packages/db/.env wins); apply the DDL directly:
  `psql "$DATABASE_URL" -d nirman_inventory_test -c 'ALTER TABLE "Company" ADD
COLUMN IF NOT EXISTS "upiId" TEXT;'` — or, when the change shipped as a real
  migration, apply the file: `psql -d nirman_inventory_test -f
packages/db/prisma/migrations/<ts>_<name>/migration.sql`. Symptom if forgotten:
  mass `PrismaClientKnownRequestError: column/table X does not exist` across the
  whole suite.
- `pnpm db:studio` — Prisma Studio.
- `pnpm --filter @nirman/services test` — run service unit tests (vitest).

> **This database is SRG REALCON's live ledger.** The scripts below write fake or bulk data into it and refuse to run unless the named variable is set. Set the variable only against a scratch database. The owner must approve any run against `nirman_inventory`.
>
> | Variable                  | Scripts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
> | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
> | `VERIFY_WRITES_SRG_GL=1`  | `verify-*.sh`, `metamorphic.ts`, `race-probe.ts`, `state-matrix.ts`, `op-stream.ts`, `fuzz-probe.ts`. Many of them write stock and GL rows with raw SQL, so review a script before using it on any database.                                                                                                                                                                                                                                                                                                                       |
> | `ALLOW_DEV_DB_WRITES=1`   | `whatif-*.mjs`, `chain-runner.mjs`, `action-driver.ts`, `action-census.ts`, `property-sequences.mjs`, `deep-flows.mjs`, `role-matrix.ts`, `fuzz-sweep.ts`, `qa-crew-*.mjs`, `auto-sync-hsn-master.mjs`, `persona-verify.mjs`, `onboard-srg-team.mjs`, `reset-srg-passwords.mjs`, `set-seed-passwords.mjs`, `create-developer.mjs`, `migrate-departments.mjs`, `backfill-phone-normalized.ts`, `repair-*.ts`, `restore-drill.ts`, `stress-test.mjs`, the Playwright config (every `e2e` command), and `push:force` in `packages/db` |
> | `ALLOW_TRUNCATE_DEV_DB=1` | `local-reset-srg.mjs` (`pnpm db:reset:srg`) truncates every table                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
> | `REPAIR_APPLY=1`          | `repair-books-dev.sh`. It also refuses `DATABASE_NAME=nirman_inventory`, so it runs only on scratch copies. `REPAIR_PLUG_EQUITY=1` enables its retained-earnings plug (section 3c), which needs accountant sign-off.                                                                                                                                                                                                                                                                                                               |
>
> Left ungated on purpose: production startup and ops (`create-srg-users.mjs`, `seed-prod.ts`, `seed-hsn-gst.ts`, `docker-entrypoint.sh`, `scheduler.sh`, `backup.sh`, `start-with-recovery.mjs`, `deploy-prod.sh`, `prod-health-check.sh`, `bootstrap-server.sh`, `rotate-srg-passwords.mjs` (dry run unless `MODE=apply`; requires `EXPECT_DB` and `EXPECT_ACCOUNTS`)), and read-only or session-only tools (`dbg-*.mjs`, `qa-*.mjs` other than `qa-crew-*`, `warm-mobile.mjs`, `ui-sweep.mjs`). `scheduler.sh` calls the cron routes, which send reminders, so never run it against SRG's database. `persona-verify.mjs` and `chain-runner.mjs` read `PERSONA_<NAME>_PHONE` and `PERSONA_<NAME>_PASSWORD` from the environment; the repo holds no credentials for them.
>
> The dev server has Twilio credentials in `apps/web/.env`, so it can send real SMS and WhatsApp to numbers in this database. Remove them or use a sandbox account before running workflows here.

- `BASE=http://localhost:3000 ./scripts/verify-workflows-full.sh` — **live workflow
  verification**. Seeds entities into start states via SQL, then drives every core
  state machine through HTTP transitions, asserting status flips + side-effect rows
  - audit entries + negative guards (**70 checks / 29 groups**: DPR chain, MB verify/
    reject, tenancy activate→schedule→escalate→terminate + changeTenant handover,
    advances, issue→gate-pass execution, transfer cancel/dispatch + in-transit guard,
    change-orders, hazards, incidents, NCR→CAPA full lifecycle, safety inspections,
    PO mutations (addLine/eta/short-close/reject/resubmit), work-orders, sale cancel/
    update, equipment sell/maintenance, payroll process guard, material-sale-return,
    cheque clear/bounce, task timer, leave approve/reject + overlap guard, dev-only
    error-log guard, cross-entity probes). Self-restocking and collision-free —
    randomized dates/ids for unique-constrained seeds. Requires a session cookie jar
    (sign in via `/api/auth/demo-login` first) and local Postgres. Mutates the DB —
    dev/staging only. `scripts/verify-workflows-live.sh` is the lighter seed-reuse
    variant for the seed-data workflows. Also exposed as `pnpm verify:workflows`
    / `verify:workflows:live`.
- `pnpm --filter web e2e` — Playwright suite (`apps/web/e2e/`): smoke walks every
  desktop+mobile page (~300 routes), `@flow` specs drive real workflows with
  multi-role contexts (self-approval guards, finance/stock chains). It spawns
  its **own** dev server on :3100 with `AUTH_BYPASS=true` — **stop any running
  `pnpm dev` first**; the `.next` single-instance lock makes two dev servers
  conflict. On cold Turbopack cache, first-hit mobile pages compile slowly —
  per-page timeouts on the first run are environmental; rerun or warm the route.
  `pnpm --filter web e2e:smoke` / `e2e:flows` run the subsets.
- `pnpm --filter mobile sync|open:ios|open:android` — Capacitor native shell in
  `apps/mobile` (loads `https://nirman.life` in the WebView; middleware routes
  the mobile UA to `/m/*`). `CAP_SERVER_URL=http://<lan-ip>:3000` for local dev.
  Native device push tokens are stored in `PushSubscription` with
  `capacitor://<platform>/<token>` endpoints — `sendPushToUser` routes them to
  APNs (needs `APNS_*` env vars; see `apps/mobile/README.md`).

## Operational docs (read before the relevant task)

The governance layer — the answers to "how does a big company run this":

| Doc                               | Read when                                                                                          |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| `docs/README.md`                  | First — the index of every doc grouped by the question it answers                                  |
| `docs/PRODUCTION-READINESS.md`    | Answering "is this enterprise-grade" — every launch-checklist question + the named-risk gap ledger |
| `docs/SYSTEM-DESIGN-DEEP-DIVE.md` | Answering the hard questions — concurrency, idempotency, consistency, races, "design X"            |
| `docs/RUNBOOK.md`                 | Something is broken in production (symptom → fix + postmortem template)                            |
| `docs/SLO.md`                     | Promising a reliability/latency number (targets + error budget)                                    |
| `docs/DISASTER-RECOVERY.md`       | Touching backups, migrations, or the quarterly restore drill                                       |
| `docs/CAPACITY.md`                | Load/latency/scale questions (current sizing + ordered 10x path)                                   |
| `docs/DEPENDENCIES.md`            | An integration fails or a new third party is added                                                 |
| `docs/adr/`                       | Before revisiting an irreversible design decision                                                  |
| `SECURITY.md`                     | Vulnerability reporting + the security-controls inventory                                          |
| `CONTRIBUTING.md`                 | The workflow + PR checklist                                                                        |
| `docs/ONBOARDING.md`              | Day-1 path for a new engineer                                                                      |

## Conventions

- **Never `json()` a raw `Employee` row** — the model carries bank details, gov
  IDs (PAN/Aadhaar/PF/ESI/UAN), wages, addresses, and public-signing bearer
  tokens (`contractToken`/`offerToken`) in one row. Serialize through
  `apps/web/src/lib/employee-visibility.ts` — `pickEmployeeRoster(row)` for
  hr.view-tier callers (deny-by-default allowlist: new schema columns are
  invisible by default) or `redactEmployeeRow(row, scope)` when both tiers share
  a shape. The permission flags come from `getEmployeeAccessScope()` in
  `lib/server.ts`; the field tiers are the other half of the same policy — keep
  them in sync. Pages that hand-pick props for their own clients must follow
  the same tier groups.
- **Button groups are horizontal**: wherever 2–3 buttons appear together they sit in a
  row — `flex gap-2` (or `flex flex-wrap gap-2` for content-width chips / >2 buttons),
  never `flex flex-col` / `space-y-*` on a pure button container. Give each button
  `flex-1` so they split the width evenly (replace `w-full` / the `fullWidth` prop with
  `className="flex-1"`). If the buttons share a container with other content (form
  fields, paragraphs), wrap just the button run in `<div className="flex gap-2">`.
  Exceptions: mutually-exclusive conditional buttons (only one renders), full-width
  list/card action rows, and a primary CTA above a text-link toggle.
- **Self-healing dev server**: `pnpm dev` runs through a wrapper
  (`apps/web/scripts/dev-with-recovery.mjs`) that eliminates manual cache-clearing
  cycles. Three recovery layers: (1) **stdout monitoring** — watches for Turbopack
  internal-error signatures (`module factory is not available`, `_buildManifest.js.tmp`
  ENOENT, Prisma `Cannot read properties of undefined`, etc.) and auto-restarts with
  `.next` cache clear + exponential backoff (500ms→4s). (2) **File watching** — monitors
  `node_modules/.pnpm` for dependency changes and `prisma/schema.prisma` for schema
  changes (auto-runs `db:generate` before restart). The schema watcher is **content-hash
  gated** (sha256 of file bytes) with three self-sustaining guards to prevent the
  infinite restart loop that `fs.watch` spurious events + `prisma generate` file writes
  used to cause: (a) 5s startup grace period — ignore schema events right after the
  dev server starts (watcher-attachment burst); (b) 15s post-generate cooldown — after
  `db:generate` runs, ignore schema events and re-snapshot the hash so the post-generate
  state becomes the new baseline; (c) content-hash comparison — only restart if the
  file's bytes actually changed, ignoring stat/mtime-only events. (3) **Client-side
  recovery** — `<ChunkErrorRecovery>` in the root layout detects browser-side
  chunk-loading errors and auto-reloads the page with a **three-step clean reload**:
  (a) unregister any stale service workers, (b) clear the Cache Storage API (SW caches),
  (c) navigate with a cache-busting `?__dc=timestamp` query param to force fresh HTML
  - chunk fetch. sessionStorage guard prevents loops (one reload per 30s).
    **Deterministic-error fallback (round 2):** if the SAME error signature recurs 3+
    times consecutively after cache clears, the error is deterministic (caused by
    code/config, not a transient cache desync). Instead of looping until max-restarts
    and exiting, the wrapper falls back to `next dev --webpack` (stable webpack bundler)
    which is slower but doesn't have Turbopack's chunk-desync issues. This ensures the
    developer always has a working dev server. On 2nd+ occurrence of the same error,
    the wrapper also does a **deep cache clear** (`.next` + `node_modules/.cache` +
    Turbopack persistent cache) instead of just `.next`.
    **Prevention guards (round 2):** (a) ESLint custom rule
    `nirman/no-process-env-node-env-in-client` flags `process.env.NODE_ENV` in `"use client"`
    files — this is the pattern that triggers the Turbopack `process.js` polyfill chunk
    desync in dynamically-imported (`next/dynamic` ssr:false) chunks. Server Components
    can safely read `process.env` — pass the result as a prop (e.g.
    `isDev={process.env.NODE_ENV !== "production"}`). (b) `next.config.ts` runtime guard
    warns if someone re-adds `Cache-Control` on `/_next/static/` in dev (this breaks
    Turbopack's chunk-loading protocol). (c) `next.config.ts` no longer sets any custom
    headers on `/_next/static/` in dev — Turbopack manages chunk caching natively.
    Safety rails: max 10 restarts per 5-min window, counter resets after 5 min of
    stability, clean Ctrl+C handling. The wrapper uses zero external
    dependencies (Node built-ins only). If you need to bypass it: `pnpm --filter web dev:raw`.
    **Stall detection (round 3):** the wrapper also polls `/api/health` every 30s
    on the port parsed from Next's `Local:` banner. A CPU-bound wedge (mass
    rebuild + rapid page hits stalling Turbopack compiles) produces no error
    output and no exit — health polls are the only signal. Three consecutive
    failures (~90s unresponsive) trigger a plain respawn with no cache clear.
    Failures only count after the server has answered once, so cold starts and
    slow first compiles never false-positive.
- **Auto-scaling memory**: the app auto-detects available RAM (via cgroup limits
  on Docker/K8s/VPS containers, or `os.totalmem()` locally) and tunes all memory-dependent
  settings automatically. **Upgrade the container/VPS memory and everything adapts — no
  config changes needed.** The detection runs once at startup in
  `scripts/auto-memory.mjs` (start wrapper) and in `packages/db/src/index.ts` +
  `src/lib/rate-limit.ts` (app code). Tuning profile:
  - 512MB (free): heap=400MB, prisma=4 conns, rate=1x, concur=12, restart@80%
  - 1GB: heap=800MB, prisma=8 conns, rate=2x, concur=25, restart@82%
  - 2GB: heap=1600MB, prisma=16 conns, rate=4x, concur=50, restart@85%
  - 4GB: heap=3200MB, prisma=20 conns, rate=4x, concur=100, restart@88%
  - 8GB+: heap=6400MB, prisma=20 conns, rate=4x, concur=200, restart@90%
    What auto-scales: `--max-old-space-size` (set by start wrapper if NODE_OPTIONS
    is empty), Prisma `connection_limit` (appended to DATABASE_URL if not present),
    rate limiter bucket capacities (read/write only — auth/webhook/heavy are fixed
    security limits), memory monitor threshold fraction, max concurrency.
    The `/api/health` endpoint reports the detected memory + current config for
    debugging. Explicit env vars always take precedence over auto-detection.
- **Production reliability**: 21 self-healing layers ensure zero-maintenance deploys:
  **Build/Deploy:** (1) **Build** uses `next build --webpack` (not Turbopack) —
  Turbopack production builds have a known "module factory" bug triggered by
  `export *` in Prisma's generated client (vercel/next.js#86132, #88534). Webpack
  is stable. (2) **Start** uses `scripts/start-with-recovery.mjs` — graceful
  shutdown (30s drain on SIGTERM for zero-downtime deploys), crash auto-
  restart (max 5 in 10min with exponential backoff), health checks (polls
  `/api/health` every 30s, restarts on 3 consecutive failures — catches zombie
  states). (3) **Memory monitoring** — the start wrapper reads the child process's
  RSS from `/proc/[pid]/status` (sums all PIDs in the process group, including
  `next start` workers) every 60s and proactively restarts if RSS exceeds 85% of
  the heap limit (avoids OOM kills on small containers). The child is
  spawned with `detached: true` so the wrapper can kill the whole process tree
  via `process.kill(-pid)`. **Client:** (4) **Client** `<ChunkErrorRecovery>`
  (in root layout, works in both dev + prod) auto-reloads the page when stale chunks
  fail to load. (5) **Service worker** (`public/sw.js`) detects 404s on `/_next/static/`
  chunks, clears stale caches, notifies clients to reload. (6) **`global-error.tsx`**
  catches errors in the root layout itself (without it, layout errors show a blank
  white page). **Server:** (7) **`instrumentation.ts`** runs once at server startup —
  validates env vars, initializes Sentry, installs global `unhandledRejection` +
  `uncaughtException` handlers (prod: exits on uncaughtException so the wrapper can
  restart cleanly). (8) **Env validation** (`src/lib/env-validation.ts`) — fails fast
  with a clear message if required vars are missing (instead of cryptic runtime errors).
  Also warns if `AUTH_BYPASS=true` is set in production. **CI/CD:** (9) **CI gate**
  (`.github/workflows/ci.yml`) — runs typecheck + lint + unit tests + production build
  on every PR. Blocks merge on typecheck/test failures. (10) **Git hooks** (husky) —
  `pre-commit` runs lint-staged (eslint --fix on staged files), `pre-push` runs
  `pnpm typecheck` (blocks push on type errors). Bypass: `git push --no-verify`.
  **Monitoring/Backup:** (11) **Sentry** — if `SENTRY_DSN` is set, runtime errors
  (server + client + edge) are sent to Sentry with 10% prod trace sampling (100% dev).
  `apiHandler` also captures 500 errors directly via dynamic `Sentry.captureException`,
  `instrumentation.ts` exports `onRequestError` for unhandled request errors, and
  `global-error.tsx` reports layout errors. Client init lives in
  `src/instrumentation-client.ts` (DSN: `NEXT_PUBLIC_SENTRY_DSN`) with session replay
  (10% sessions, 100% error sessions) and router-transition spans. Server/edge configs
  at repo-root `sentry.server.config.ts` / `sentry.edge.config.ts`. `next.config.ts` is
  wrapped in `withSentryConfig` — it auto-instruments route handlers, emits the
  `/monitoring` tunnel route (ad-blocker bypass, excluded from middleware), and uploads
  source maps when `SENTRY_AUTH_TOKEN` + `SENTRY_ORG` + `SENTRY_PROJECT` are set
  (`productionBrowserSourceMaps` turns on only for those builds; uploaded maps are
  deleted from the shipped bundle). No-op without the DSN (zero overhead).
  (12) **Automated backups** — `POST /api/cron/backup` (cron-triggered, requires
  `CRON_SECRET`, 120s timeout) exports all companies' data to the `BackupRecord` table
  with 30-day retention (auto-pruned). The scheduler sidecar runs it daily. Health
  endpoint at `/api/health` (public, no auth — reports liveness + DB reachability,
  200/503) — Coolify's container healthcheck and external monitors use it.
  **Production is Coolify/VPS only** — every `/api/cron/*` endpoint +
  `/api/workflow-scheduler` is wired into `apps/web/scripts/scheduler.sh`
  (the Coolify sidecar loops). Adding a new cron route without a scheduler.sh
  loop means it silently never runs in production.
  **Resilience (added round 2):** (13) **DB migration safety** — `migrate:deploy`
  now uses `prisma migrate deploy` (not `db push --accept-data-loss`). The schema
  has `directUrl = env("DIRECT_URL")` for non-pooled migration connections. Use
  `pnpm --filter @nirman/db migrate:status` to check migration state. (14) **Prisma
  connection pool** — `packages/db/src/index.ts` warns in production if
  `DATABASE_URL` lacks `connection_limit=` (small Postgres plans have ~20
  connections). `apiHandler` catches `P2024` (pool exhausted) → 503, `P1001` (DB
  unreachable) → 503, `P1002` (timeout) → 504 — so the start wrapper / load balancer
  can retry instead of returning a 500. (15) **API rate limiting** — in-memory
  token-bucket limiter (`src/lib/rate-limit.ts`) with 5 presets: `read` (60/min,
  30/sec), `write` (20/min, 5/sec), `auth` (5/min), `webhook` (30/min, 10/sec),
  `heavy` (3/min). `apiHandler` auto-applies `read` for GET, `write` for mutations.
  Authenticated users get per-user buckets (shared-NAT users don't starve each
  other). Override: `{ rateLimit: "heavy" }` or `{ rateLimit: false }`. The
  middleware also rate-limits `/api/auth/*sign-in*` and `*password*` endpoints
  (10 attempts/IP/min) since Better-Auth's built-in rate limiter is disabled. (16)
  **Request timeouts** — `src/lib/timeout.ts` provides `withTimeout(promise, ms,
msg)` that returns 504 on timeout. Applied to `/api/cron/backup` (120s) and
  `/api/telephony/twilio/sync-calls` (30s for Twilio API fetch). (17) **Twilio
  webhook error handling** — both `/api/telephony/webhook/twilio/voice` and
  `/status` routes are wrapped in try/catch. Voice returns a fallback TwiML (so
  Twilio doesn't retry); status returns 200 (so Twilio doesn't retry — call
  metadata is non-critical and can be recovered via `sync-calls`). (18) **SWR
  offline-aware** — `src/lib/swr.ts` sets `isPaused: () => !navigator.onLine` so
  SWR stops polling when offline (saves battery on field devices). `errorRetryCount`
  bumped to 3. `onError` logs fetch errors in dev for debugging. (19) **Hydration
  safety** — `src/lib/use-today-date.ts` provides `useTodayDateState()` hook that
  initializes to `""` during SSR and sets the real date in `useEffect`, preventing
  `new Date()` timezone hydration mismatches. Used in all 12+ client components
  that default a date input to today. (20) **Sentry in apiHandler** — 500 errors
  are captured via `Sentry.captureException` (dynamic import, no-op without
  `SENTRY_DSN`).
- **DB**: all Prisma models live in `packages/db/prisma/schema.prisma`. Import the client and
  types from `@nirman/db` (`import { prisma, ... } from "@nirman/db"`). After any schema change,
  run `pnpm db:generate` (and `pnpm db:push` against a running Postgres). **Every schema.prisma
  change must ship a migration** — run `pnpm --filter @nirman/db migrate:dev --name <desc>` and
  commit the new `prisma/migrations/<dir>` together with the schema change. `db push` cannot
  express data migrations (backfills, required-column additions on populated tables), so a
  schema change without a migration file produces unreconcilable production drift — this exact
  failure once made a deploy unbootable. Two guards enforce this: the CI "Migration coverage"
  job fails if committed migrations don't produce the current schema, and `migrate-deploy`
  aborts the deploy with a loud banner if residual drift remains after migrations + db push.
  **Risky SQL needs an explicit opt-in**: `pnpm --filter @nirman/db migrate:check` (also a CI
  step) scans every migration for statements that lose data or fail mid-deploy on a populated
  DB — `DROP COLUMN/TABLE`, `TRUNCATE`, `DELETE`, `ADD COLUMN ... NOT NULL` without `DEFAULT`,
  `SET NOT NULL`, `ALTER COLUMN TYPE`, `UNIQUE INDEX`/`UNIQUE CONSTRAINT` on existing tables,
  `RENAME`. A flagged statement must carry `-- nirman:accept-risk <reason>` on the line above
  it or CI fails. Safe pattern for required columns: add nullable column → `UPDATE` backfill →
  `SET NOT NULL` (marked). Keep ALL DDL inside migrations — objects created outside them
  (including via `data-fixes.sql`, which is DML-only) trip the deploy-time drift check forever.
  **Production migrations**
  use `pnpm --filter @nirman/db migrate:deploy` which runs `prisma migrate deploy` (safe, ordered,
  atomic). The schema has `directUrl = env("DIRECT_URL")` for non-pooled migration connections.
  Never use `db push --accept-data-loss` in production — it can drop columns/tables. Use
  `pnpm --filter @nirman/db migrate:status` to check migration state. The `DATABASE_URL` should
  include `connection_limit=5&pool_timeout=10` (small Postgres plans have ~20 connections).
  **Pre-migration snapshot**: the Docker entrypoint runs `pg_dump` to
  `/backups/pre-deploy-<UTC>.sql.gz` (kept: newest 30) BEFORE migrations, so a bad migration
  is recoverable without waiting for the nightly backup. Restore: drop+recreate the `public`
  schema, then `gunzip -c <snapshot> | psql` inside the db container.
  **`POSTGRES_PASSWORD` trap**: Postgres reads it only at first init (empty volume). Changing
  it in Coolify later does NOT update the DB but DOES change web's `DATABASE_URL` → instant
  auth-failure outage. Rotate via `ALTER USER` in psql, then sync the env value.
- **Money/quantities**: use `Decimal` (`@db.Decimal(14,2)` for money, `(14,3)` for quantities).
  Never use JS `number` for money in the DB layer.
- **Stock ledger**: NEVER mutate stock by updating a "current stock" column directly. Always use
  `recordMovement()` or `recordTransfer()` from `@nirman/services` — these append an immutable
  `StockMovement` AND atomically update the `StockLocationItem` (qty + MAC) inside one
  Serializable transaction. Current stock = `StockLocationItem.qty`; full audit = `StockMovement`.
- **Moving Average Cost (MAC)**: material cost is tracked per-location in `StockLocationItem.movingAvgCost`.
  On receipt: `newMAC = (oldQty×oldMAC + recvQty×recvCost) / (oldQty+recvQty)`. On issue: MAC is
  unchanged; the issue's `unitCost` = current MAC. Transfers carry the source MAC to the destination.
  The pure MAC function is in `@nirman/services` (`computeMovingAverageCost`) — 8 unit tests.
- **Cost-per-sqft allocation**: bulk materials are issued to a _project_, not individual units. To
  estimate a unit's production cost, call `reallocateProjectCosts()` from `@nirman/services`:
  `costPerSqft = totalProjectCost / totalSellableArea`, then `unit.productionCost = costPerSqft × unit.area`.
  Cached on `Project.costPerSqft` + `BuiltUnit.productionCost`. Re-run after material issues / project
  costs / land purchases change. **Per-unit issuance**: if `MaterialIssue.builtUnitId` is set, the
  cost goes directly to that unit's `productionCost` (on top of the area allocation) — not
  area-allocated across all units. The reallocation function separates project-level costs
  (area-allocated pool) from unit-direct costs (added to the specific unit).
- **Soft deletes**: master entities (Company, Project, StockLocation, MaterialCategory, Material,
  Supplier, Customer, LandPurchase, LandParcel, BuiltUnit) have `deletedAt: DateTime?`. NEVER hard-
  delete these — set `deletedAt = now()`. All queries MUST filter `deletedAt: null` unless explicitly
  querying archived records. Transactional records (StockMovement, GoodsReceipt, etc.) are already
  immutable — no soft delete needed.
- **Aggregation belongs in the DB**: reports/summaries MUST use `groupBy`/`_sum`/`aggregate` or
  `$queryRaw` with `SUM(...)` — never `findMany` history into JS and `.reduce()` over it (grows
  linearly with company history; OOMs the 512MB tier). Reference: `api/reports/stock-movement-summary`
  - `department-consumption` (raw SQL), `profit-loss`/`balance-sheet` (`groupBy`). Every list endpoint
    MUST be bounded — `take:` + cursor pagination (`parseCursorParams`/`buildCursorResponse`), or a
    hard cap (200–500 transactional, ≤5000 registers). Badges use `?countOnly=1` → `.count()` —
    see `src/lib/nav-badges.ts`. Hot polled GETs opt into the in-memory response cache via
    `apiHandler(fn, { cache: { tag, ttlMs } })` + `invalidateCache(tag)` on mutations. Client-side
    mount-loads use `useFetch` (SWR cache, retry, abort, tenant-safe) — not raw `fetch`+`useEffect`.
- **Mobile navigation / adding a `/m` route**: `apps/web/src/lib/route-manifest.ts` is the SINGLE
  SOURCE OF TRUTH for mobile navigation. Creating `app/m/<path>/page.tsx` REQUIRES adding a matching
  `RouteEntry` — `route-manifest.test.ts` (40 tests, runs in CI) fails the build if you do one
  without the other. It also enforces that `parent` is a real path ancestor or hub, that Home is the
  only root, that exactly one tab resolves active for every route a user can open, and that two
  routes rendering the same list component declare each other in `sharesListWith`. This exists
  because six hand-maintained nav maps had drifted: 46 of 121 real static routes were missing from
  them and 17 were reachable only by typing the URL. Header title, Up target, breadcrumbs, menu tree,
  active tab, search index and badge endpoints are all DERIVED from the manifest — never re-declare
  them. Full rationale + the remaining phases: `docs/NAVIGATION.md`.
- **Nav access = permissions, NOT role and NOT persona**: each `RouteEntry` declares `perm` — the
  permission needed to open it (inherited from `parent` when omitted; no perm anywhere up the chain
  = universal). `canAccess()` gates the menu, tab bar AND search against the user's EFFECTIVE
  permissions (role matrix + `RolePermission` + per-user `UserPermission`), which `/api/me` now
  returns as `permissions: string[]`. Persona is a RANKING hint only — it picks tab slots and
  section order and must NEVER hide something the user is allowed to open. This is what makes
  arbitrary per-user grants work with zero nav config: grant one store keeper `finance.view` and
  Books appears in their menu. Before this, the client only knew `role`, so an individually granted
  permission was enforced by the API but invisible in the UI — granting it was a silent no-op.
  Route capability behaviour is tested over 69 permission sets. A separate allowlist guards seven intentionally ungated routes; an ungated route is open to every signed-in user. When you add a page, set `perm` to
  the SAME key the page/API enforces, and prefer the `*.view` key — a write/approve key as the gate
  hides the page from legitimate read-only users.
- **Procurement scope**: every `PurchaseOrder` must set `procurementScope` (COMPANY or PROJECT).
  COMPANY → receive into a company warehouse location; PROJECT → receive into a project site.
- **Land partition**: atomic transaction — validate Σ child area = parent area, create children,
  set parent `status = PARTITIONED`, record `LandPartition`.
- **Land cost components (recurring/future costs)**: `@nirman/services`/`land-cost-component.ts` —
  lets the owner add ANY cost to a land purchase at ANY time, one-off (EDC/IDC, conversion, a
  future-dated charge) or recurring (yearly lease rent, monthly maintenance). Schema:
  `LandCostComponent` (label, amount, frequency ONE_TIME/RECURRING, interval, startDate, endDate,
  occurrences, postedAmount) hanging off `LandPurchase`. Accrual model: `effectivePostedAmount()`
  computes the incurred amount as of now (ONE_TIME = full amount once startDate elapses; RECURRING =
  elapsed occurrences × amount, capped by `occurrences`/`endDate`). `recomputeLandTotalCost()`
  advances `postedAmount` as time passes, posts the GL delta (`postLandCostComponent` → Dr Land
  Asset / Cr Cash), updates `LandPurchase.totalCost`, reprices parcel `acquisitionCost` pro-rata
  (WHOLE vs SUBDIVIDED), and re-runs `reallocateProjectCosts()` if linked. `totalCost` = fixed
  cost-breakup columns + Σ `postedAmount`. Lazy recompute on land detail GET keeps recurring
  accruals current whenever the page is viewed. `scheduledTotal()` returns the full future
  commitment for display. Service: `addLandCostComponent`, `updateLandCostComponent`,
  `deleteLandCostComponent`, `recomputeLandTotalCost`, `refreshLandTotalCost`. API at
  `GET/POST /api/land-purchases/[id]/cost-components`, `GET/PATCH/DELETE /api/land-purchases/[id]/cost-components/[cid]`.
  UI: `LandCostComponentDialog` (desktop) + `MobileLandCostComponentDialog` (mobile) — rows in the
  Cost Breakup panel show `{label}: {postedAmount} / {scheduledTotal}` for recurring; "Add Cost"
  button below the panel. Pure helpers unit-tested (14 tests).
- **UI**: shadcn-style primitives in `apps/web/src/components/ui/`. Use `cn()` from `@/lib/utils`.
  Tailwind v4 with theme tokens in `globals.css` (`@theme`). Sidebar nav config in `src/lib/nav.ts`.
- **API**: Route Handlers under `apps/web/src/app/api/`. Auth via Better-Auth
  (`src/lib/auth.ts`, handler at `api/auth/[...all]`). Every route handler MUST
  call `requirePermission(PERM.X)` or `requireUser()` at the top of its body —
  `apiHandler` only checks authentication, not authorization. Permission keys
  are in `@/lib/roles` (`PERM.*`). `requirePermission` returns a typed
  `CurrentUser` ({ id, role, companyId, ... }) and throws `ForbiddenError` (→403).
- **Auth / sign-in**: Better-Auth email+password with Prisma adapter. The
  middleware gates all non-public routes (redirecting to `/sign-in?redirect=…`)
  in ALL environments unless `AUTH_BYPASS=true` is set explicitly. API routes
  (`/api/*`) are NOT redirected by middleware — they pass through and return
  401 JSON from `apiHandler` when there's no session; the client-side 401
  fetch interceptor (in `AppShell`/`MobileShell`) then redirects to `/sign-in`.
  `getSession()` in `src/lib/server.ts` returns a real Better-Auth session by
  default; only with `AUTH_BYPASS=true` does it return a synthetic dev user
  (first OWNER/ADMIN in the DB). Set `AUTH_BYPASS=true` in `apps/web/.env` for
  headless dev where you don't want to sign in. Sign-out is the `LogOut` icon
  in the world rail (`AppShell`) — calls `authClient.signOut()` then redirects
  to `/sign-in`. One-click role login (dev only): the `/sign-in` page shows a
  row of 6 role buttons below the form. Each calls `POST /api/auth/demo-login`
  which idempotently provisions a credential `Account` with the shared demo
  password (`nirman123`) for that role's user, then runs the real
  `signIn.email` flow — so the session is real, not a bypass. Demo users:
  `amit@nirman.in` (OWNER), `anita@nirman.in` (ADMIN), `sneha@nirman.in`
  (PROJECT_MANAGER), `ravi@nirman.in` (SUPERVISOR), `karan@nirman.in`
  (SALES_MANAGER), `priya@nirman.in` (ACCOUNTANT) — all password `nirman123`.
- **RBAC**: 13 construction-specific roles with a 5-tier delegation hierarchy
  in `@/lib/roles.ts`:
  - **Tier 1 — Executive**: OWNER, ADMIN (full access, can assign any role)
  - **Tier 2 — Senior Mgmt**: PROJECT_DIRECTOR, FINANCE_HEAD (can assign T3-T5)
  - **Tier 3 — Middle Mgmt**: PROJECT_MANAGER, PROCUREMENT_MANAGER, HR_MANAGER (can assign T4-T5)
  - **Tier 4 — Execution**: SITE_ENGINEER, STORE_KEEPER, ACCOUNTANT, SALES_MANAGER (can assign T5)
  - **Tier 5 — Field**: SUPERVISOR, QAQC_ENGINEER (cannot create accounts)
  - `canAssignRole(actor, target)` enforces strict hierarchy (no self-cloning,
    no peer creation except T1 OWNER↔ADMIN). `assignableRoles(actor)` returns
    the filtered list for UI dropdowns. Roles grouped by category for display.
  - 60+ permission keys covering all modules + approval actions
    (`po.approve`, `requisition.approve`, `stock.transfer`, `stock.issue`,
    `sale.create`, `expense.create`, `expense.approve`, `asset.sell`,
    `land.partition`, `ra.approve`, `ra.pay`, `dpr.approve_sub_admin`,
    `dpr.approve_admin`, etc.). OWNER/ADMIN = "*" (all permissions).
  - Fine-grained overrides via `RolePermission` table (additive to the matrix).
  - Enterprise user fields: `employeeCode`, `designation`, `department`,
    `joiningDate` on the `User` model. Shown in team list + add/edit forms.
  - Multi-company via `UserCompany` join (role per membership). Server Components
    gate UI by calling `getUserRole()` + `hasPermission()` and passing a
    `permissions` prop to client views. Client components can use the
    `usePermissions()` hook from `@/lib/permissions`. Nav items are role-gated
    via the `roles` array in `src/lib/nav.ts`.
  - **Role change audit logging**: `PATCH /api/users/[id]` writes
    `USER_ROLE_CHANGE`, `USER_ACTIVATE`, `USER_DEACTIVATE` entries to
    `AuditLog` with before/after state for compliance.
- **Approvals**: POs go DRAFT→APPROVED (requires `po.approve`), requisitions go
  SUBMITTED→APPROVED (requires `requisition.approve`). The `/approvals` page
  shows the queue for approvers. Approval columns: `approvedById`/`approvedAt`
  on PurchaseOrder and MaterialRequisition.
- **Audit logging — two layers**: (1) `logAction()` from `@nirman/services`
  writes semantic before/after entries inside service transactions (PO
  approve, land partition, payroll, etc.). (2) `apiHandler` **auto-audits
  every successful mutation** (POST/PATCH/PUT/DELETE with res.ok) that
  doesn't carry `opts.audit` — entity derived from the path, pruned
  response body stored as `after`. Internal endpoints are skip-listed
  (`AUTO_AUDIT_SKIP_PREFIXES` in server.ts). So the company activity trail
  (`/finance/audit`, `/m/settings` feed, `?all=true`) is always populated —
  don't hand-write `auditLog.create` in routes; pass `opts.audit` for
  richer entries or let the auto path cover it.
- **Management planes — the three-layer loop**:
  - _Developer_: `ErrorLog` is a triage system — one row per error
    signature (`fingerprint`), repeat hits bump `occurrenceCount`/
    `lastSeenAt`, resolving then recurring auto-reopens (`reopenedCount`).
    Sources: client `ErrorCatcher` + apiHandler 500s (`source: "server"`).
    New signatures in-app notify all DEVELOPER users. UI: `/dev/errors`
    (+ `/m/dev/errors`). API: `/api/error-logs` GET/PATCH (DEVELOPER only).
  - _Company authority handoff_: `UserCompany.approvalsDelegatedTo*` —
    a member delegates their authority to another member until
    `delegationEndsAt` (UI: DelegationCard on `/settings`, `/me`, `/m/me`;
    API: `/api/delegation` GET/PUT/DELETE). While active, the delegate's
    `getUserPermissions()` returns the union of own + delegator role perms,
    and `getActingRole()` returns the highest-authority role — approval
    routes pass it to service `actorRole` checks. Audit rows record
    `onBehalfOfId` = the delegator. One level, same-company, no cycles,
    max 90 days.
    **Acting-role rule:** company-scoped authority checks must use
    `await getActingRole()` (or the permission union via
    `getUserPermissions()`/`hasPermission(role, perm, overrides)`), never a
    bare `user.role === "OWNER"`-style test — otherwise delegated admins are
    wrongly denied. Cross-company scope bypasses are the exception and keep
    the real role deliberately: `/api/company/switch`, the superuser branch of
    `GET /api/companies`, and the cross-company upload access check in
    `GET /api/uploads/[id]` — delegation in company A must not leak authority
    into company B. Same for delegation config itself (`/api/delegation`
    PUT/DELETE targeting another membership) — delegation does not re-delegate.
  - _Approval aging_: `/api/cron/approval-aging` (daily via
    `apps/web/scripts/scheduler.sh` sidecar, CRON_SECRET) digests approvals waiting >48h to
    each approver, counting only what they can act on: their scope and projects
    (`approval-digest-load.ts`), their permissions incl. hats and delegation, the
    self-approval rule and the PO value tiers (`requiredPoApprover` / `poRankClears`
    in services). Pure rules live in `apps/web/src/lib/approval-digest.ts` (deduped 24h).
    `/m/pulse` shows `oldest Nd` on the approvals CTA. Leave approval
    ≥2 days for an approval-holding member also nudges them to delegate
    (`delegation.suggest` notification in `approveLeaveRequest`).
  - _Approval counts_: the nav badge (`/api/approvals?countOnly=1`), the approvals list, and the assistant's attention, dashboard and approve-all answers all read `apps/web/src/lib/approval-actionable.ts`, so they agree with each other and with the approve endpoints. Add new approval surfaces there rather than building their own filter.
- **General Ledger (GL) + GST**: `postJournalEntry()` and the domain helpers
  (`postPurchaseReceipt`, `postMaterialIssue`, `postAssetSale`,
  `postPaymentReceived`, `postProjectCost`, `postExpense`, `postSupplierReturn`,
  `postLandPurchase`) from `@nirman/services` post balanced double-entry
  `JournalEntry` + `JournalLine` rows INSIDE the same transaction as the source
  mutation (so the books never diverge from reality). The chart of accounts is
  `GlAccount` (26 system accounts). Account codes are in the `ACCT` const. Input GST (ITC) is debited
  on purchases; Output GST is credited on sales. Seed via `seedChartOfAccounts()`.
  Reporting: `trialBalance()` + `accountLedger()`. UI at `/gl` (PPR page +
  client drill-down). API at `/api/gl/trial-balance`, `/api/gl/ledger`,
  `/api/gl/accounts`.
- **Auto-requisition**: `generateAutoRequisition()` from `@nirman/services`
  operationalizes the `reorderPoint` / `economicOrderQty` fields — when a
  material's total stock drops to/below its reorderPoint, it raises a DRAFT
  `MaterialRequisition` (one per call, batching all due materials for a
  project). De-duplicates against open requisitions. Qty = EOQ if set, else
  replenish-to-2×-reorder. Humans still review/submit — automation raises the
  request, humans approve the spend. API at `POST /api/requisitions/auto`.
  UI: "Auto-generate" button on the Requisitions page.
- **Comparative Quote Engine**: `@nirman/services`/`quote-comparison.ts` —
  purchasers must collect ≥3 vendor quotes (PDF/image uploads) per
  requisition. The system flags the cheapest by landed (delivered-to-site)
  total. An approver (`po.approve`) selects the winning quote — they may
  override the cheapest with a reason. The min-quotes gate (default 3,
  configurable per-requisition via `minQuotesRequired`) blocks PO
  conversion until enough quotes are uploaded, unless waived by an
  approver (`waiveQuoteRequirement()` with a reason). On conversion,
  `getWinningQuoteLineCosts()` auto-fills the PO line costs from the
  winner. Schema: `VendorQuote` + `VendorQuoteLine` +
  `MaterialRequisition.{minQuotesRequired, quotesWaived, quotesWaivedById,
quotesWaivedReason, quotesLockedAt}` + `PurchaseOrder.selectedQuoteId`.
  Pure helpers (`cheapestQuoteId`, `quoteVariances`,
  `isQuoteGateSatisfied`, `winningLineCosts`) are unit-tested (15 tests).
  API: `POST/GET /api/quotes`, `GET/PATCH/DELETE /api/quotes/[id]`,
  `POST /api/quotes/[id]/select`, `PATCH /api/requisitions/[id]` with
  `action: "waiveQuotes"`. UI: `ComparativeQuotePanel` embedded in the
  Convert-to-PO dialog; `QuoteUploadDialog` for file+price entry.
- **Purchaser Performance Report**: `getPurchaserPerformance()` from
  `@nirman/services`/`quote-comparison.ts` — per-purchaser metrics
  derived from the quote engine: quotes uploaded, requisitions handled,
  cheapest-selection rate, total spend, and potential savings (max quote
  − selected quote per requisition). API at
  `GET /api/reports/purchaser-performance`. UI at
  `/reports/purchaser-performance` (date-range filter, CSV export, print).
- **Scrap / "Create" Material Generation**: `@nirman/services`/`scrap.ts` —
  internally generated material (scrap, by-products) added to stock at a
  scrap valuation via `SCRAP_GENERATED` movement type (IN movement with
  user-specified unit cost; MAC recalculated). Schema: `ScrapGeneration` +
  `ScrapGenerationLine` + `Material.isScrap` flag. Each generation gets a
  slip number (SG-YYMMDD-NNNN). API at `GET/POST /api/scrap-generations`,
  `GET /api/scrap-generations/[id]`. UI at `/scrap-generations`.
  **Scrap sale as project cost recovery**: when scrap material is sold via
  `createMaterialSale()` and the sale is linked to a `projectId`, the
  `scrapSubtotal` (persisted on `MaterialSale`) is subtracted from the
  project's total cost in `projectTotalCost()` and
  `reallocateProjectCosts()` — reducing each unit's `productionCost`
  proportionally. The GL also credits `ACCT.COST_RECOVERY` (contra-expense)
  for the scrap portion of the sale.
- **DPR Multi-Tier Approval**: `DailyProgressReport.approvalStatus`
  (`SUBMITTED → SUB_ADMIN_APPROVED → APPROVED | REJECTED`). Sub-Admins
  (PROJECT_MANAGER/HR_MANAGER, `dpr.approve_sub_admin`) approve first; Admins (OWNER/ADMIN,
  `dpr.approve_admin`) give final approval. Rejected DPRs can be
  resubmitted. Service: `subAdminApproveDpr()`, `adminApproveDpr()`,
  `rejectDpr()`, `resubmitDpr()` in `@nirman/services`/`hr.ts`. API:
  `PATCH /api/dprs/[id]` with `action: "subAdminApprove" |
"adminApprove" | "reject" | "resubmit"`. UI: approval status badges +
  action buttons on the DPR list page.
- **Standard Consumption Benchmarks**: `@nirman/services`/
  `standard-consumption.ts` — defines how much of a material SHOULD be
  consumed per unit of work (e.g. 1.5 t steel per 100 sqft of foundation).
  Schema: `StandardConsumption` (workType, materialId, standardQty,
  unitOfMeasure). CRUD service + `calculateConsumptionVariance()` compares
  actual vs standard. API at `GET/POST /api/standard-consumptions`,
  `GET/PATCH/DELETE /api/standard-consumptions/[id]`. UI at
  `/standard-consumptions` (grouped by work type).
- **Auto-Scrap Detection from DPR**: `runDprVarianceAnalysis()` from
  `@nirman/services`/`standard-consumption.ts` — when a DPR has a
  `workType`, compares actual material lines against standard consumption
  benchmarks. Over-consumption deltas are auto-flagged as scrap and
  optionally auto-generate a `ScrapGeneration` (with `SCRAP_GENERATED`
  stock movements at 50% of standard cost). Schema additions:
  `DailyProgressReport.{workType, varianceAnalysis (JSON),
autoScrapGenerationId}` + back-relation `ScrapGeneration.dprAutoScrap`.
  API at `POST /api/dprs/[id]/variance` (with `autoGenerateScrap` +
  `scrapToLocationId` options). UI: DPR cards show work type badge; DPR
  detail dialog shows variance analysis table (actual vs standard vs
  variance %).
- **Tally ERP Integration**: `@nirman/services`/`tally.ts` — generates
  Tally-compatible XML vouchers from `JournalEntry` + `JournalLine`
  records and syncs them via a pluggable `TallyProvider` (stub logs XML;
  real provider POSTs to Tally's HTTP API on port 9000). Maps source
  types to Tally voucher types (Purchase, Sales, Receipt, Payment,
  Journal, Credit Note). Schema: `TallySyncLog` (one per journal entry,
  tracks sync status PENDING→SYNCED/FAILED, XML payload, Tally voucher
  number). `generateTallyVoucherXml()` builds the ENVELOPE/TALLYMESSAGE
  structure. `syncBatchToTally()` syncs all unsynced entries.
  `getTallySyncStats()` for dashboard. API at `GET/POST /api/tally/sync`,
  `GET /api/tally/log`. UI: `TallySyncPanel` on the `/gl` page (sync
  button, stats, log viewer).
- **WhatsApp / Notification Alerts**: `@nirman/services`/
  `notifications.ts` — pluggable `WhatsAppProvider` + `EmailProvider`
  (stubs log messages; real providers call WhatsApp Business API /
  SMTP). Templates per-company per-event-type with `{{variable}}`
  placeholders (`renderTemplate()`). Trigger functions: `notifyLowStock()`,
  `notifyTaskAssignment()`, `notifyQuoteApproval()`. Schema:
  `NotificationTemplate` (eventType, channel, template, isActive) +
  `NotificationLog` (status PENDING→SENT/FAILED, recipient, message,
  metadata). API at `GET/POST /api/notifications/templates`,
  `GET /api/notifications/log`, `POST /api/notifications/test`. UI:
  `NotificationsPanel` on the Settings page (template management, stats,
  delivery log).
- **GPS-Tagged Attendance**: `WorkerAttendance` now has `checkInLat`/
  `checkInLng`/`checkOutLat`/`checkOutLng` + `checkInLocation`/
  `checkOutLocation` fields. The mobile attendance form
  (`/m/site/attendance`) has a "Capture GPS location" button that uses
  `navigator.geolocation.getCurrentPosition()` (high accuracy, 10s
  timeout). GPS coordinates are attached to all attendance records in
  the bulk submission. Service: `recordAttendance()` +
  `bulkRecordAttendance()` accept the GPS fields. API:
  `POST /api/attendance` (bulk records include GPS fields); `GET
/api/attendance` returns GPS fields.
- **99acres / Portal Listings Sync**: `@nirman/services`/
  `portal-listing.ts` — syncs available built units to property portals
  (99acres, MagicBricks, Housing.com) via a pluggable `PortalProvider`
  (stub logs listings; real provider calls portal REST APIs). Schema:
  `PortalListing` (builtUnitId, portalName, title, askingPrice,
  bedrooms, area, photos, status DRAFT→LISTED→DELISTED/SYNC_FAILED,
  listingId, listingUrl, syncError). `createPortalListing()` creates a
  draft; `syncListingToPortal()` pushes to the portal (create or
  update); `delistPortalListing()` removes from the portal. API at
  `GET/POST /api/portal-listings`, `POST /api/portal-listings/[id]?
action=sync|delist`. UI at `/portal-listings` (grouped by portal,
  stats, create listing dialog with auto-fill from built unit, push/
  sync/delist buttons, link to live listing).
- **Per-Unit Material Issuance**: `MaterialIssue.builtUnitId` (optional) —
  when set, the issue's cost goes DIRECTLY to that unit's `productionCost`
  instead of being area-allocated across all units. The
  `reallocateProjectCosts()` function in `@nirman/services`/`valuation.ts`
  now separates project-level costs (area-allocated) from unit-direct costs
  (added on top of the area allocation for that specific unit). UI: the
  issue materials dialog shows a "Specific Unit (optional)" dropdown when
  a project is selected — choosing a unit routes the cost directly; leaving
  it blank keeps the legacy project-wide area allocation.
- **Auto-Delist from Portal on Sale**: `sellAsset()` in
  `@nirman/services`/`sale.ts` automatically delists all active portal
  listings (DRAFT/LISTED) when a built unit is marked SOLD — sets status
  to DELISTED + `delistedAt`. No manual intervention needed.
- **WhatsApp Notification Triggers (wired)**: notification triggers are
  now wired into actual approval workflows: (1) quote selection →
  `notifyQuoteApproval()` sends to the requisition's requester; (2) DPR
  sub-admin/admin approval → `sendNotification()` sends to the DPR
  submitter; (3) auto-requisition generation → `notifyLowStock()` sends
  to all OWNER/ADMIN/MANAGER members of the company. All notification
  calls are best-effort (wrapped in try/catch) — failures don't block
  the business operation. Requires `User.phone` field (added to schema)
  to be populated for WhatsApp delivery.
- **User.phone field**: added to the `User` model for WhatsApp
  notification delivery. Nullable — users without a phone number simply
  don't receive WhatsApp messages (email/in-app channels still work).
- **Inter-company Stock Transfer Order (STO)**: the transfer service
  (`@nirman/services`/`transfer.ts`) moves materials between locations in the
  same OR different companies. Inter-company STOs use a Transfer Price
  (TP = source MAC + freight + handling + markup%), computed by
  `computeTransferPrice()` (freight/handling allocated by cost weight). On
  completion: TRANSFER_OUT at source MAC, TRANSFER_IN at `unitTransferPrice`,
  per-line `unitCostAtSource`/`unitTransferPrice`/`lineTransferTotal` persisted.
  The destination's MAC reflects the markup — the prerequisite for inter-company
  accounting. **UI reachability**: the transfer dialog (`transfer-form-dialog.tsx`)
  offers destinations across the whole **company group** (current company +
  siblings/parent/children via `parentCompanyId`), grouped by company with an
  inter-company indicator + STO cost panel. `getCompanyGroupIds()` from
  `@/lib/server` scopes the destination list. Both sides see an STO: list
  queries use `OR: [{ fromLocation: { companyId } }, { toLocation: { companyId } }]`.
  `GET /api/transfers/[id]` returns the full STO economics and is visible to
  either the originating or receiving company. Completing an STO requires
  STOCK_TRANSFER permission in the **source** company (switch via the company
  switcher).
- **Hierarchical RBAC (Admin → Sub-Admin → Sub-Sub-Admin)**: the owner's
  system map specifies a 3-tier delegation hierarchy. It maps onto the
  existing role set: Admin = OWNER/ADMIN (scopeType COMPANY — unscoped),
  Sub-Admin = MANAGER (scopeType DEPARTMENT — sees their departments),
  Sub-Sub-Admin = SUPERVISOR (scopeType PROJECT — sees their sites). Schema:
  `UserCompany.scopeType` (COMPANY|DEPARTMENT|PROJECT) +
  `UserCompany.reportsToUserCompanyId` (self-relation — the reporting line,
  per-membership) + `UserScope` join table (multiple scope entries per
  membership — a Sub-Admin managing depts A+B has two rows; a Sub-Sub-Admin
  on sites P1+P2 has two rows). COMPANY-scoped memberships have no scope
  rows (unscoped = everything). Service: `@nirman/services`/`rbac.ts` —
  `resolveUserScope()` (DB-backed scope resolution for list filters),
  `assignScopedMembership()` (validates actor is above the target in the
  hierarchy, scope entries match scope type, entries belong to the company,
  reportsTo is same-company + cycle-free; atomically replaces scope entries
  - logs AuditLog), `getReportingChain()` / `getDirectReports()` (org chart).
- **Access scope on add (H1)**: a new membership must be given an explicit scope,
  never the role default. Company-wide is allowed only for OWNER/ADMIN (fixed) and
  PROJECT_DIRECTOR/FINANCE_HEAD/ACCOUNTANT (explicit choice); a custom role follows
  its base role, and a scratch role never gets company-wide. Every held hat must
  allow the scope (`allowedScopeTypes()` in `@nirman/rbac`, `assertScopeAllowedForRoles()`).
  Entries must belong to the company, and the actor's ceiling resolves through the
  parent company for group members (`resolveActorScope`). Re-adding an existing
  member keeps their scope. Bulk CSV import and add-to-company land non-executive
  memberships fail-closed (PROJECT, no projects) until scoped in the app. Shared
  picker: `components/settings/member-scope-fields.tsx` + `lib/member-scope.ts`.
  Pure helpers (`defaultScopeType`, `resolveScopeType`, `validateScopeEntries`,
  `wouldCreateCycle`, `_svcCanAssignRole`) are unit-tested (24 tests). API:
  `PATCH /api/companies/[id]/members/[memberId]` accepts `scopeType` +
  `reportsToUserCompanyId` + `scopeEntries` (routes through
  `assignScopedMembership`); a simple `{ role }` body still works (backwards
  compatible). `GET …/[memberId]?reports=1` → direct reports; otherwise →
  upward reporting chain. The members list GET now returns `scopeType` +
  `scopes[]` + `reportsToUserCompanyId`. UI: the Settings → Companies members
  table shows a Scope column (Company-wide / Depts (n) / Sites (n) with the
  detail list + "reports to X"). **Scope-filtered queries**: list pages call
  `getUserScope()` from `@/lib/server` and filter — PROJECT scope filters
  projects/DPRs/attendance/approvals to `projectId IN scope.projectIds`;
  DEPARTMENT scope filters the cost-centre consumption report to
  `departmentId IN scope.departmentIds`. `getAssignedProjectIds()` prefers
  the hierarchical UserScope and falls back to the legacy ProjectAssignment
  table. OWNER/ADMIN are always COMPANY-scoped (cannot be scoped down).
  **Account creation hierarchy**: `canAssignRole(actorRole, targetRole)` in
  `@/lib/roles` enforces that a role can only create/assign roles STRICTLY
  below its tier, OR at the same tier but a different role (OWNER↔ADMIN
  cross-assignment). Tier 3 (SUPERVISOR/SALES/ACCOUNTANT) cannot create any
  accounts. `assignableRoles(actorRole)` returns the filtered list for UI
  dropdowns. Enforced at: `POST /api/companies/[id]/members` (add member),
  `PATCH /api/companies/[id]/members/[memberId]` (change role + scope),
  `PATCH /api/users/[id]` (change role/active), and `assignScopedMembership()`
  in the service. The UI filters the "Add member" + inline role dropdowns to
  only show assignable roles, and hides the active-toggle / role-select for
  members at or above the actor's tier. The settings page gate is now
  `PERM.COMPANY_MANAGE` (which MANAGER has) instead of OWNER/ADMIN-only, so
  Sub-Admins can access the members management UI.
- **PWA / Field receiving**: `/field` page + `FieldReceive` client component
  with BarcodeDetector camera scanning + offline mutation queue
  (`@/lib/offline/queue`). Service worker at `public/sw.js`, registered by
  `SwRegister` in the root layout (production only). Manifest at
  `public/manifest.webmanifest`.
- **Responsive surface switching** (desktop `/` ↔ mobile `/m`): the app has
  two distinct UI surfaces on two route trees — desktop (`AppShell`, rail+
  panel) and mobile (`MobileShell`, persona tab bar). Switching is layered:
  (1) **initial load** — `middleware.ts` redirects a mobile UA at `/` to
  `/m`; the sign-in page checks `matchMedia("(max-width:1023px)")` once after
  login. (2) **live** — `ResponsiveSurfaceRedirector` (mounted in the root
  layout) watches the viewport and, on a surface mismatch, auto-redirects at
  **home routes** (`/` and persona homes `/m/{pulse,command,site,book,books}`)
  but on **deep routes** (forms, detail drawers, ledger drill-downs) only
  shows a non-blocking toast offering to switch — never yanks a user out of
  in-progress work. Both layers respect the `nirman-desktop=1` cookie
  (escape hatch set by `/?desktop=1`, surfaced from the mobile "More" tab):
  if set, mobile is never forced. Resize is debounced 250ms; the toast fires
  at most once per (mismatch, route) pair.
- **Formatting helpers**: `formatCurrency`, `formatNumber`, `formatDate` in `@/lib/utils`.
- **Task execution engine**: Tasks are not flat to-do lines — they are units of
  work composed of SubTasks (checkable steps driving a live progress %),
  TaskComments (threaded discussion), TaskActivity (an immutable, auto-generated
  per-task timeline), TaskDependencies (A blocks B; enforced server-side — a
  blocked task cannot move to IN_PROGRESS), and TaskTimeLogs (start/stop timers
  tracking real effort vs estimate). All mutations go through `@nirman/services`
  (`createTask`, `updateTaskStatus`, `reassignTask`, `addSubTask`,
  `toggleSubTask`, `deleteSubTask`, `addComment`, `deleteComment`,
  `addDependency`, `removeDependency`, `startTimer`, `stopTimer`,
  `getTaskDetail`) — each runs inside a Serializable transaction that appends a
  `TaskActivity` row (the per-task feed) AND an `AuditLog` row. The feed never
  diverges from reality. `TaskError` is a status-bearing error (→400/403/404/409).
  Pure helpers (`computeProgress`, `isBlocked`, `formatDuration`,
  `totalLoggedMinutes`) are unit-tested (17 tests). UI: the TaskDetailDrawer
  (slide-over) is the execution surface — tabs for Steps, Discussion, Activity,
  Links (dependencies), and Time. Wired into both `/tasks` (TasksManager) and
  `/my-tasks` (MyTasksPanel). The AssignTaskDialog supports initial subtask
  steps + a time estimate. API routes under `api/tasks/[id]/{subtasks,comments,
dependencies,time}`.

## Package layout

- `packages/db` — Prisma schema + generated client (`@nirman/db`). Import `prisma` + types from here.
- `packages/services` — business logic: stock ledger (`recordMovement`, `recordTransfer`),
  MAC calculation, valuation (`materialInventoryValue`, `unsoldAssetValue`, `projectPnl`,
  `reallocateProjectCosts`). Import from `@nirman/services`.
- `apps/web` — Next.js app (UI, API routes, auth).

## Gotchas

- Postgres runs on **port 5433** (docker-compose) to avoid clashing with other local DBs.
- Docker must be running for `db:push`/`db:migrate`. Dashboard loads without DB.
- pnpm 11 reads build allow-list from `pnpm-workspace.yaml` (`onlyBuiltDependencies`), NOT from
  the `pnpm` field in package.json.
- Next.js 16: Partial Prerendering is enabled via `cacheComponents: true` in `next.config.ts`
  (not `experimental.ppr`). Because PPR is on, `export const dynamic = "force-dynamic"` is
  **not allowed** on route segments — it throws at build/runtime. To opt a Server Component
  page into dynamic rendering (e.g. pages that read from the DB), import `connection` from
  `next/server` and call `await connection()` inside the component.
- **PPR + Suspense pattern**: `connection()` and Prisma calls must NOT be at the top level of
  the default export — that blocks the whole route from prerendering and triggers the
  "Uncached data or `connection()` was accessed outside of `<Suspense>`" warning. Instead,
  make the default export a **sync** function that returns a static shell (PageHeader, etc.)
  wrapping an async child component in `<Suspense fallback={<PageLoading />}>`. The async child
  does `await connection()` + the DB fetches. Use `<PageLoading label="…" />` from
  `@/components/page-loading` for the fallback. See `app/page.tsx` or `app/projects/page.tsx`
  for the canonical pattern.
- **Data flow pattern**: Server Components fetch via `prisma` directly (use `getCompany()` from
  `@/lib/server` for the single-company scope, and `toNum()` to serialize Prisma `Decimal` →
  number before passing to client components). Mutations go through Route Handlers under
  `api/` (Zod-validated via schemas in `@/lib/server`); client forms `fetch()` them then call
  `router.refresh()` to re-render the server component. Soft deletes use `softDelete()` from
  `@nirman/services` (guards block deleting entities with stock/open orders). Toasts via `sonner`
  (`<Toaster>` mounted in root layout).
- The generated Prisma client is at `packages/db/src/generated/prisma` (gitignored). Always
  `pnpm db:generate` after checkout.

---

# Design System — "Warm Industrial Precision"

Derived from the owner's hand-drawn system map (`docs/source-material/IMG_0871–0873`).
Read this before changing any UI. If a page needs something not described here, the
thing probably belongs here rather than in the page.

> **Voice-of-customer reference**: `docs/source-material/USER_SESSION_BUSINESS_LOGIC.md`
> distills 6 real onboarding transcripts (Alpha Road 1–5 + Amoria Cafe) into the
> owner's actual workflows — procurement quotation gates, land cost breakups,
> sale→BBA→registry lifecycle, GPS attendance traffic-light, rent/CRM needs. It
> includes a 23-item gap summary cross-referenced against the wayfinder backlog.
> Consult it before scoping any module work so the build matches how the business
> really runs.

## The three ideas

1. **Warm, not clinical.** Every neutral carries a trace of warmth (hue ~60–80). The app
   should feel like drafting paper and concrete, not a stainless-steel SaaS dashboard.
   Site staff use this in daylight; cold blue-greys wash out.
2. **One accent, earned.** Ochre (`--color-brand`) is the only chromatic accent in the
   chrome. It marks exactly one thing: _"you are here / act here."_ If ochre appears
   twice on a screen competing for attention, the screen is wrong.
3. **Colour is wayfinding, not decoration.** Each of the six worlds owns a hue, used only
   as a 2px rule, a 6px dot or an icon tint — **never** a filled panel.

## Information architecture — four worlds + settings

The nav is **not** a flat list of modules. `src/lib/nav.ts` is the single source of truth
and mirrors the owner's map. The original six worlds (Today, Materials, Property, People,
Money, Insights) were consolidated into four for clarity — Materials+Property became "Build",
Money+Insights became "Finance". Settings is a gear at the bottom, not a world.

| World       | Owner's term                | Route root                                                                                                                                                                        |
| ----------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Today**   | — (cross-cutting)           | `/`, `/my-tasks`, `/approvals`, `/tasks`                                                                                                                                          |
| **Build**   | Raw Material + Real Estate  | `/materials`, `/procurement`, `/requisitions`, `/vendors`, `/field`, `/stock-*`, `/equipment`, `/projects`, `/land`, `/units`, `/renovations`, `/sales`, `/rentals`, `/customers` |
| **HR**      | People                      | `/hr/*`                                                                                                                                                                           |
| **Finance** | Accounts (Tally) + Analysis | `/finance`, `/gl`, `/reports/*`                                                                                                                                                   |
| ⚙ Settings  | —                           | `/settings`, `/workflows`                                                                                                                                                         |

Rules:

- **Never add a top-level nav item.** Add a `NavLink` to the right `section` of the right
  `World` in `nav.ts`. The shell, command palette, mobile tabs and `/reports` hub all read
  from it, so they can never disagree.
- Every `NavLink` needs a **`hint`** — one plain-language line. It's reused as the page
  description, the palette sublabel and the tooltip. Write the explanation once.
- Every `NavLink` needs **`roles`**. A SALES user's nav must be genuinely smaller, not the
  same nav with dead ends.
- Add domain synonyms to `keywords` so people can search in their own words
  ("haziri" → Attendance, "indent" → Requisitions).
- Helpers: `worldsFor(role)`, `linksFor(role)`, `worldForPath()`, `linkForPath()`,
  `homeWorldFor(role)`, `badgeLinksFor(role)`.

## Shell

`components/app-shell.tsx` — 56px dark **world rail** (icons) + 224px light **world panel**
(that world's 5–8 links only) + content. The rail is dark and the panel is light on purpose:
that contrast makes "which world am I in" pre-attentive. Breadcrumb is `World / Page` with
the world-coloured dot. Panel collapse is a root `data-nav` attribute + CSS (set by an inline
script in `layout.tsx` before paint) — **never** React state restored in an effect.

## Layout vocabulary — `@/components/page`

Build pages from these; a page needing a seventh primitive means the primitive belongs here.
`<EmptyState>` is in `@/components/empty-state` and `<NoAccess>` is in `@/components/no-access`.

- `<Page>` — the page's vertical rhythm. Use instead of ad-hoc `space-y-*`.
- `<Section title description action bare>` — a titled block. `bare` drops card chrome.
- `<Toolbar>` / `<ToolbarCount>` — filters + search, visually joined to the data below.
- `<MetricGrid cols>` + `<Metric>` — a divided band, **not** a card grid. Six separate
  cards read as six things shouting; one band reads as an instrument panel.
- `<Figure>` — a labelled number for drawers and detail panels.
- `<StatusPill status>` + `humanStatus()` — **the one** definition of status colour, grouped
  by meaning (neutral / active / waiting / good / bad / alert). Never invent a local status
  colour map. Always includes a dot as well as colour (colour alone fails ~8% of men).
  `statusColor(status)` returns the raw CSS colour for dots/rails/borders where a pill is
  too heavy. `statusMeaning(status)` returns the meaning group string. Both draw from the
  same `STATUS_MEANING` map as `StatusPill`, so a dot and a pill for the same status can
  never disagree.
- `<Hint>` — a one-line inline explanation where a decision is made, not in a manual.
- `<PageHeader title description action secondaryActions stats>` — see below.
- `<EmptyState>` and `<NoAccess>` — see below.

## Non-negotiable rules

- **One primary action per page.** `PageHeader`'s `action` prop is it. Everything else goes
  in `secondaryActions` and renders quieter. Two `variant="default"` buttons on a screen
  means the screen has no primary action.
- **Button hierarchy**: `default` (ink) = the primary action · `brand` (ochre) = the single
  "start here" moment on an empty screen, never beside a `default` · `outline` = secondary ·
  `ghost` = tertiary/row actions · `destructive` = always paired with a confirm.
- **Every computed number explains itself.** Pass `provenance` to `Metric`/`Figure`/`KpiCard`
  (e.g. `"Σ qty × moving average cost, all locations"`). The user should never have to open
  a report to learn what a number means.
- **Numbers are `tnum`** (tabular mono) and right-aligned in tables — use `TDNum`/`THNum`
  from `ui/table`. Money and quantities must not jitter when they change.
- **Empty states answer three questions**: is this broken (no), why is it empty, what do I
  do now. If you can't answer the third, the page probably shouldn't exist.
- **Blocked screens are not dead ends.** Use `<NoAccess what="…" />` — it names what's
  restricted and points at Setup → Who Sees What. Never hand-roll a "no permission" div.
- **44px minimum touch target** on anything a field user taps. `Input`/`Select` are 44px
  below `sm:`, 36px above. `Button size="touch"` / `"icon-touch"` for field UI.
- **Focus is visible.** A 2px ochre `:focus-visible` ring is global — never `outline: none`
  without an equivalent replacement.
- **Status colour is defined in ONE place.** `StatusPill` / `statusColor()` /
  `statusMeaning()` in `@/components/page` are the single source of truth. Never create a
  local `STATUS_COLORS` / `STATUS_VARIANT` / `statusColor` map in a view component —
  import from `@/components/page` instead. The canonical `STATUS_MEANING` map covers all
  statuses across all modules (lifecycle, attendance, payroll, equipment, units, land,
  tasks, procurement, sales). If a new status is needed, add it to `STATUS_MEANING` in
  `page.tsx` — never branch on it locally.
- **Tabs are underlined, not segmented.** `TabsList` renders a horizontal row with a
  hairline border and a 2px active indicator attached to the content below. The old
  pill-in-a-well style breaks past 3–4 tabs and can't scroll. Use `TabsTrigger` with
  `font-semibold` for active and `font-medium text-muted-foreground` for inactive.

## Type scale

`text-micro` 10 · `text-caption` 11 · `text-meta` 12 · `text-body` 13 (default) ·
`text-section` 14/650 (block heading) · `text-figure` 19 mono (a number) ·
`text-title` 22/700 (page title) · `text-figure-lg` 26 mono · `text-label` 10 uppercase
tracked (field labels, table heads).

## Mobile — same worlds, fewer of them

"mobile + desktop 100%" (IMG_0873) means the two must never teach **two vocabularies**, not
that the desktop is crammed onto a phone. So:

- **What's on the tab bar** → the persona decides (`src/lib/mobile-nav.ts`). Curation by
  role is correct: 4–5 tabs, the things that role does on a phone. Executive and Sales
  personas use 4 tabs + a "More" link; Ops, Field, and Finance use 5 tabs.
- **What it's called** → the _world_ decides. Labels, icons and colours come from `nav.ts`
  via `tabColor()`. A tab and its desktop sidebar entry must be visibly the same thing.
- A tab may promote one deep action (a supervisor's commonest act is "Receive", not
  "browse Materials"). It keeps its world's colour so it reads as a shortcut, not a new place.
- Mobile primitives (`components/mobile/mobile-primitives.tsx`) change only what a phone
  requires: 56px rows, lists instead of tables, `text-figure` numbers. Never labels or colour.

## Roles, in the owner's words

The map says admin → sub-admin → sub-sub-admin: the owner thinks in **delegation depth**,
which maps to **scope** (company → project → site), not to six unrelated job titles. Same UI
everywhere; scope decides what's in it. Gate UI with `holdsPermission()` (a custom role holds
only its own permission list, never the matrix of the tier it normalizes to) and pass a
`permissions` prop down — never render a control the user can't use.

## Construction Execution Layer (H1–H8)

The system was expanded from basic inventory tracking to a comprehensive
construction-industry ERP. The expansion is organized into workstreams H1–H8:

- **H1: BOQ + WBS + Measurement Book**: Schema models `BoqItem`
  (hierarchical: SECTION→SUBSECTION→LINE_ITEM with qty/rate/amount),
  `WbsNode` (PROJECT_NODE→PHASE_NODE→ACTIVITY→SUB_ACTIVITY→MILESTONE with
  schedule dates, progress%, critical path), `MeasurementBookEntry` (site engineer's
  verified actual quantities per BOQ item, DRAFT→VERIFIED→APPROVED→REJECTED
  workflow), `WbsDependency` (FS/FF/SS/SF dependency types). Service:
  `@nirman/services`/`boq.ts` (CRUD + tree building + MTO generation).
  `@nirman/services`/`scheduling.ts` (CPM forward/backward pass, total
  float, critical path, EVM: PV/EV/AC/CPI/SPI/EAC/VAC, cost overrun
  forecast). API: `/api/boq/{items,tree}`, `/api/wbs/{nodes,tree,
dependencies}`, `/api/mb-entries`, `/api/material-take-off`,
  `/api/evm`, `/api/cost-overrun`, `/api/node-evm`, `/api/schedule`. UI:
  `/boq`, `/wbs`, `/measurement-book`, `/project-control`.

- **H2: Subcontractor Management + RA Bills + TDS**: Schema models
  `SubcontractorWorkOrder` (scope=BOQ items, rates, retention%,
  advance, TDS category INDIVIDUAL/COMPANY/OTHER → 1%/2%/2%),
  `SubcontractorWorkOrderLine` (per-BOQ-item agreed rate),
  `RaBill` (from MB entries, DRAFT→SUBMITTED→APPROVED→PAID/REJECTED),
  `RaBillLine` (prevQty/thisQty/totalQty with prevAmount/thisAmount/
  totalAmount). Deductions: retention, TDS, advance recovery.
  Service: `@nirman/services`/`subcontractor.ts`. API:
  `/api/work-orders`, `/api/work-orders/[id]`. UI: `/work-orders`.

- **H3: Project Scheduling + EVM**: CPM scheduling with forward pass
  (ES/EF), backward pass (LS/LF), total float, critical path
  identification. EVM: PV from schedule×BOQ rate, EV from MB×BOQ rate,
  AC from actuals (material issues + RA bills), CPI/SPI/EAC/VAC.
  Cost overrun forecast per BOQ item: actual + committed vs budget.
  Resource leveling across projects (planned). Service:
  `@nirman/services`/`scheduling.ts`. API: `/api/schedule`,
  `/api/evm`, `/api/cost-overrun`, `/api/node-evm`. UI: `/project-control`.

- **H4: Advanced Procurement**: Vendor rating (auto-computed: 40%
  on-time delivery + 30% quality acceptance + 30% price
  competitiveness). Rate contract / framework agreement
  (`RateContract` model: supplier+material+agreedRate+validity period,
  auto-expiry, POs auto-fill rate). Value-based PO approval routing
  (company-configurable thresholds: default <₹50K manager, <₹5L admin,
  ≥₹5L owner). Commitment tracking (open requisitions + POs = committed
  cost). Service: `@nirman/services`/`procurement-advanced.ts`. API:
  `/api/vendor-ratings`, `/api/rate-contracts`,
  `/api/approval-routing`, `/api/project-commitments`. UI:
  `/vendor-ratings`, `/rate-contracts`.

- **H5: Real Estate CRM + Sales Workflow**: Payment schedule generation
  (CLP tied to WBS milestones — payment becomes DUE when milestone
  reaches 100% progress; TLP fixed installments; DPP down payment +
  installments). GST on real estate: residential affordable 1% on full
  price, residential non-affordable 5% on 2/3 (land 1/3 exempt),
  commercial 18% on full price. `computeRealEstateGst()` helper.
  Milestone payment checking: `checkMilestonePayments()` auto-marks
  CLP items as DUE when WBS nodes hit 100%. Payment recording against
  schedule items with automatic sale payment status updates.
  Service: `@nirman/services`/`crm.ts`. API: `/api/payment-schedules`,
  `/api/payment-schedules/items/[id]/pay`, `/api/milestone-payments/check`.

- **H6: Finance Enhancement**: Project profit centers (per-project P&L:
  revenue from asset sales + cost recovery from scrap, costs from land +
  materials + labour + equipment + subcontractor + overhead, gross
  profit + margin%, cost/revenue per sqft). Cash flow forecasting
  (inflows from due payment schedule items, outflows from open PO
  commitments + pending RA bills + pending payroll, net cash flow).
  Job costing (direct vs indirect costs, overhead absorption rate).
  Budget variance (BOQ budget vs actual cost by line item, with
  UNDER/ON_TRACK/OVER status flags). Service:
  `@nirman/services`/`finance-advanced.ts`. API: `/api/profit-center`,
  `/api/cash-flow`, `/api/job-costing`, `/api/budget-variance`. UI:
  `/profit-center`, `/budget-variance`.

- **H7: Material Reconciliation + Cost Control**: Per BOQ item
  reconciliation: required (BOQ) vs issued (MaterialIssue) vs consumed
  (MB entries) vs physical stock (StockLocationItem). Wastage %
  = (consumed - required) / required × 100. Tolerance-based alerts
  (default 5% → WARNING, 2× tolerance → CRITICAL). Site-wise stock
  valuation (per location: qty × MAC = value, sorted by value).
  Service: `@nirman/services`/`reconciliation.ts`. API:
  `/api/material-reconciliation`, `/api/site-stock-valuation`. UI:
  `/material-reconciliation`.

- **Schema additions**: `RateContract` model (supplier+material+rate+
  validity+min/max qty+totalReleasedQty+status ACTIVE/EXPIRED/CANCELLED).
  `Company` fields: `poApprovalThresholdManager` (default ₹50K),
  `poApprovalThresholdAdmin` (default ₹5L). `AssetSale` back-relation
  to `BuiltUnit` (was missing — `builtUnitId` existed but no relation).
  `BuiltUnit` back-relation `assetSales`. All back-relations added to
  `Supplier`, `Material`, `User` for `RateContract`.

- **Standalone Quotation Request + HSN/GST Master**: A standalone
  quotation system (not tied to requisitions) with comparative per-piece
  landed cost analysis and hierarchical approval. `@nirman/services`/
  `quotation.ts` — `createQuotationRequest()` creates a request with
  material lines (snapshots HSN+GST from each material at creation);
  `addQuoteToRequest()` adds a vendor quote with per-line computation of
  `unitLandedCost = unitPrice + (unitPrice × gstRate/100) + freightPerUnit
  - handlingPerUnit`, `gstAmount`, `lineSubtotal`, `lineTotal`, and
header totals (`subtotal`, `gstTotal`, `freightTotal`,
`handlingTotal`, `landedTotal`); `approveQuotation()`selects the
winning quote — ENFORCEMENT: only the submitter's DIRECT REPORTING
MANAGER (one level up via`UserCompany.reportsToUserCompanyId`) can
approve, not anyone with a permission flag. If the selected quote is
NOT the cheapest, a reason is mandatory. `getComparativeMatrix()`returns the full per-material × per-supplier matrix with cheapest
flags and variances.`getPendingApprovalsForManager()`lists requests
from direct reports. HSN/GST master:`@nirman/services`/`hsn-gst.ts`—`seedHsnGstRates()`seeds 81 curated construction-industry HSN codes
(cement, steel, bricks, sand, paint, electrical, PVC, sanitary ware,
hardware, machinery, services/SAC);`lookupGstByHsn()`for exact
lookup;`suggestHsnByMaterial()`for fuzzy match by material name;`searchHsnGst()`for the HSN picker UI. Schema:`HsnGstRate`(hsnCode
unique, description, gstRate, sacCode, category Goods/Services) +`QuotationRequest`(requestNumber, companyId, projectId, title, notes,
minQuotesRequired, submittedById, submittedByUserCompanyId, status
OPEN→QUOTES_COLLECTED→APPROVED, approvedById, approvedByUserCompanyId,
approvedAt, approvalReason, selectedQuoteId) +`QuotationRequestLine`(materialId, qtyRequired, hsnCode, gstRate — snapshotted from
material).`VendorQuote`enhanced with optional`quotationRequestId`(standalone quotes) +`subtotal`, `gstTotal`, `freightTotal`,
`handlingTotal`header fields.`VendorQuoteLine`enhanced with`gstAmount`, `freightPerUnit`, `handlingPerUnit`, `unitLandedCost`,
`lineSubtotal`. `VendorQuote.requisitionId`made optional (nullable)
to support standalone quotes. Permissions:`QUOTATION_VIEW`,
`QUOTATION_MANAGE`(MANAGER, SUPERVISOR get manage; SALES, ACCOUNTANT
get view). API:`GET/POST /api/quotations`(list/create,`?scope=mine|
    pending|all`, `?status=`filter),`GET /api/quotations/[id]`(comparative matrix),`POST /api/quotations/[id]/quotes`(add quote
with inline supplier creation via`newSupplier`field),`POST
    /api/quotations/[id]/approve`(hierarchy-enforced approval),`GET/PUT
    /api/hsn-gst`(search/lookup/suggest + seed). UI: mobile-first at`/m/quotations`(list with All/Mine/Pending tabs),`/m/quotations/new`(material picker with HSN/GST display),`/m/quotations/[id]`(comparative analysis: per-material per-piece landed cost cards,
expandable breakdown with GST/freight/handling, quote document list,
sticky approve bar with winner selection dialog, reason required if
not cheapest). Desktop overview at`/quotations` (table view,
    redirects to mobile for detail). Inline supplier creation in the
    quote upload dialog — no separate "add supplier" page needed. Nav:
    Build → Procure section on desktop; "More" menu on mobile for
    executive/ops/field personas.
- **Guidance layer (orientation + next-action)**: a set of primitives
  that answer "what is this page for / where am I in the flow / what do
  I do next — on this page" without adding chrome or changing the
  existing UI. Built on the existing warm-palette mobile v2 tokens.
  Single rule (inherited from the `Callout` contract: _"a callout must
  always carry an action, or it is nagging"_): every guidance element
  either (a) explains the screen in one line, (b) shows flow position,
  or (c) offers a single next action doable on the same page — else
  don't render it.
  - **Flow map** (`@/lib/flow-map.ts`): the single source of truth for
    transactional flows (procurement, requisition, stockTransfer,
    materialIssue, materialSale, dpr, ncr, builtUnit). Each `FlowDef`
    has `listLead` (one-line page description), ordered `nodes`
    (lifecycle statuses), `next` (status → next-action with label,
    reason, on-page action anchor/filter/navigate, required permission,
    tone), and optional `listNext` (queue count for list pages).
    `resolveNextAction(flowId, status, role)` resolves server-side via
    `hasPermission` — no function crosses the server/client boundary.
    `flowForRoute(route)` maps a /m/* list route to its flow. Add a new
    flow by appending to `FLOWS`; add a status by adding a `NextAction`.
  - **Primitives** (`@/components/mobile/v2/guidance.tsx`):
    - `PageLead` — one muted line under the page title; auto-collapses
      after 3 visits (localStorage `nirman:page-visits`, no backend).
      Pass `flow="procurement"` (reads `listLead` from the flow map) or
      `text="…"`.
    - `NextActionCard` (client) / `NextActionCardView` (server,
      presentational) — the one thing to do next, as a left-accent card.
      Only renders when an action exists AND the user has the perm.
      Record-level: pass `flow` + `status` + `can(perm)`. List-level:
      pass `flow` + `count` + `can` (uses `flow.listNext`). Actions
      stay on-page via `#anchor` hashes or `?status=` filter chips;
      only navigates when there's genuinely no on-page action.
    - `ContextTag` — the "before" in the flow: a tappable chip showing
      where this thing came from ("from Requisition RQ-2401-012",
      "to Project Riviera"). Formalises the ad-hoc source/parent links.
    - `DoneStrip` — replaces floating toasts for successful mutations;
      stays on-page (no portal, never covers the bottom action bar),
      auto-hides after 5s, carries the next-flow-step link.
    - `MobileFieldHint` — the mobile cousin of the desktop `Hint`;
      one-line business-rule explanation under a form field, shown when
      focused/empty.
  - **Pilot**: `/m/procurement` (list) renders `PageLead` +
    `NextActionCard` (drafts-awaiting-approval queue, filter-chip
    action). `/m/procurement/[id]` (detail) renders
    `NextActionCardView` (status-driven, server-resolved). The PO
    detail already had `MobilePipelineStepper` (the "where am I" strip)
    and ad-hoc source-requisition/project links — these are the
    reference for wiring other flows.
  - **Wiring other flows**: (1) add the flow to `FLOWS` in
    `flow-map.ts`; (2) on the list page (server), compute the queue
    count + pass `canApprove`-style booleans; (3) render `<PageLead
flow="…" />` + `<NextActionCard flow="…" count={n} can={…} />`; (4)
    on the detail page, `const next = resolveNextAction("…", status,
role)` and render `<NextActionCardView …/>` if non-null.
  - **InlineWarn (row-level warnings)**: `MobileRow` already has a
    `tone: "warning" | "danger"` prop — wire it on list pages so
    problems sit on the row that has them (3px left border + chip),
    not as a floating banner. Rule: at most ONE banner (the most
    severe) at the top; everything else is row-level. The procurement
    list already does this on its custom `PoCard` (overdue accent
    strip) — extend the pattern to other lists that use `MobileRow`.

## Instant Feedback (screenshot + voice + text)

A floating feedback button on **every page** (desktop + mobile) lets any user
send instant feedback to the developer/owner. When clicked, the dialog
auto-captures a screenshot of the current page (via `html-to-image`), lets the
user record a voice note (MediaRecorder API), and write free-text. All
feedback is routed to the DEVELOPER (god-mode) + OWNER + ADMIN accounts.

- **DEVELOPER role (god mode)**: a new tier-1 role (like OWNER/ADMIN) with
  `permissions: "*"`, full access to everything, plus exclusive access to the
  feedback inbox. Added to `ALL_ROLES`, `ROLE_TIER`, `ROLES` in `@/lib/roles`.
  Demo login: `sparsh@nirman.in` / `nirman123` (one-click button on `/sign-in`).
- **Schema**: `Feedback` model (userId, companyId, message, category
  BUG/FEATURE/UX/PRAISE/QUESTION/OTHER, screenshotUploadId, voiceUploadId,
  currentUrl, userAgent, status NEW/READ/RESOLVED/ARCHIVED, resolvedById,
  resolvedAt, resolutionNote). `FeedbackStatus` + `FeedbackCategory` enums.
  Relations on `User` (`submittedFeedback`, `resolvedFeedback`) + `Upload`
  (`feedbackScreenshots`, `feedbackVoiceNotes`).
- **Service**: `@nirman/services`/`feedback.ts` — `createFeedback()`,
  `listFeedback()`, `getFeedback()`, `markFeedbackRead()`, `resolveFeedback()`,
  `archiveFeedback()`, `reopenFeedback()`, `getFeedbackStats()`. Each mutation
  logs an `AuditLog` entry (`FEEDBACK_CREATE`, `FEEDBACK_RESOLVE`).
- **API**: `POST /api/feedback` (any authenticated user — submits feedback),
  `GET /api/feedback` (DEVELOPER/OWNER/ADMIN — list with status/category
  filters), `GET /api/feedback/[id]` (detail, auto-marks NEW→READ),
  `PATCH /api/feedback/[id]` (resolve/archive/reopen/markRead),
  `GET /api/feedback/stats` (counts by status for the inbox header + badge).
- **UI**: `FeedbackButton` (floating, bottom-right, in root layout — visible
  on every page except auth/print). `FeedbackDialog` — auto-captures
  screenshot on open, category selector (6 categories with icons), voice
  recording with live timer + playback, text area (max 5000 chars), context
  info (page URL). For DEVELOPER/OWNER/ADMIN, the button shows an unread
  count badge + a "N new feedback" pill linking to `/feedback`.
- **Feedback inbox**: `/feedback` page (PPR + Suspense pattern) with
  `FeedbackInbox` client component — list/detail split view, status filter
  tabs (All/New/Read/Resolved/Archived), screenshot display, voice note
  playback, user info (name/email/role/company), page URL link, resolve/
  archive/reopen actions. Nav: Settings gear → "Feedback Inbox" link
  (OWNERS only = OWNER/ADMIN/DEVELOPER).

## Mobile UI review & conventions (learned)

- **Scripted mobile walkthrough (Playwright, dev)**: sign in by calling
  `POST /api/auth/demo-login {role:"OWNER"}` then `POST /api/auth/sign-in/email`
  with the returned `{email,password}` from inside the page (demo-login alone
  does NOT create a session). Use a 390×844 `isMobile` context. `/m` scrolls
  an inner container (`.m-shell-content`), not the window — `fullPage`
  screenshots only capture the viewport; resize the viewport to the scroller's
  `scrollHeight` instead. Keep throwaway scripts outside the repo (copy into
  `apps/web` only to resolve `@playwright/test`, then delete).
- **List cards lead with the "what", not the machine ID**: indent / PO /
  quotation cards headline the material via `summarizeLines()`
  (`lib/line-summary.ts` → "Cement PPC · 50 BAG +2 more"); the REQ/PO/QR
  number is a `text-m-micro font-mono` tag. Search must match that summary.
  Server page and `/api/mobile/list/[type]` must return the same item shape.
- **Summary stats are filters**: `MobileSummaryStrip` stats take
  `onClick`/`active`; a count you can't tap is a dead end. Zero counts render
  neutral even when toned.
- **Flow-map `verb` is required** on every `NextAction` (the NextActionCard
  button text — never a generic "Do"); `flow-map.test.ts` enforces it.
  Record-specific hrefs use placeholders (`{id}`, `{poId}`) substituted by
  the detail page; the NavSheet drops any href with an unresolved placeholder.
- **Floating buttons**: `useHideOnScroll()` (`lib/use-hide-on-scroll.ts`)
  tucks the feedback button and `MobileFab` away on scroll-down; a globals.css
  rule lifts the feedback button above any `sticky bottom-0` form footer.
- **No-data ≠ bad**: never tint a placeholder metric red/green (e.g. vendor
  quality before any inspection — show "—"). Vendor quality is measured over
  inspected receipts only (`countInspectionOutcomes`).
- **Known pre-existing web test failures** (not from mobile work, as of
  2026-09-27): route-manifest (`/m/hr/payroll`, `/m/notifications` missing),
  scope-registry (`EquipmentUsageLog`), middleware desktop-UA `/m` redirects,
  `sales/[id]/print` page test.
- **Service-test reset safety (2026-10-06)**: excluding `src/test/**` does NOT make
  a broad service test run non-destructive. `src/integration-config.test.ts`
  dynamically imports `resetDb()` and truncates the configured test database.
  For audits, run explicitly reviewed pure/mocked files. Database-backed tests
  require confirmation of their reset action even on disposable data. `resetDb()`
  now rejects targets other than `nirman_inventory_test` in `NODE_ENV=test`, but
  this target guard is not permission to reset that database.
- **Payroll date-only boundaries**: payroll and attendance dates use `@db.Date`;
  month boundaries and working-day iteration must use UTC constructors/accessors,
  not server-local Dates. Covered by `packages/services/src/hr.test.ts` across
  Asia/Kolkata, America/Los_Angeles, and UTC. Existing processed periods must not
  be silently rewritten; draft regeneration refreshes the date boundaries.

## Audit Notes (2026-10-10)

- **ErrorLog telemetry** — `ErrorLog` rows are readable via psql for triage:
  `SELECT url, LEFT(message,60), stack FROM "ErrorLog" ORDER BY "createdAt" DESC`.
  So far all captured errors are the documented Turbopack dev-cache desync class
  (`React is not defined`, `Failed to fetch RSC payload`, `measure on Performance`)
  that ChunkErrorRecovery auto-heals — not product bugs. A NEW recurring message
  = a real bug worth triaging.
- **Idempotency** — mutations accept `X-Idempotency-Key` (handled centrally in
  `apiHandler`, `src/lib/server.ts`): body-hash rejects wrong-payload reuse with
  422; successful responses are stored + replayed with `X-Idempotent-Replay`. The
  offline queue sends each op's UUID as the key — retried syncs are safe.
- **Phone OTP** — `sendOtpSms` (`src/lib/otp-sms.ts`) is the single SMS sender
  (MSG91 → Twilio fallback). Staff `verify-phone` and the portal OTP both use it.
  Both enforce `OTP_CONFIG.MAX_ATTEMPTS` on the `PhoneOtp.attempts` column.
