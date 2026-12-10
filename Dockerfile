# ─────────────────────────────────────────────────────────────────────────────
# Nirman Inventory OS — Dockerfile for Coolify / VPS deployment
#
# Multi-stage build:
#   1. deps    — install all dependencies (cached layer)
#   2. builder — generate Prisma client + build Next.js (webpack, not Turbopack)
#   3. runner  — slim production image with only built artifacts + prod deps
#
# Render config (render.yaml) is NOT touched — this is an alternative deploy
# target. Both can coexist; pick whichever platform you deploy to.
#
# Build args (set via Coolify dashboard or docker build --build-arg):
#   NEXT_PUBLIC_APP_URL — public URL, e.g. https://nirman.yourdomain.com
#                         (baked into the client bundle at build time — required)
#   NEXT_PUBLIC_SENTRY_DSN — optional, client-side Sentry DSN
#
# Runtime env vars (set in Coolify dashboard / docker-compose):
#   DATABASE_URL        — Postgres connection string (pooled)
#   DIRECT_URL          — Postgres connection string (non-pooled, for migrations)
#   BETTER_AUTH_URL     — same as NEXT_PUBLIC_APP_URL
#   BETTER_AUTH_SECRET  — random 32+ char secret
#   SEED_PASSWORD       — password for demo users (defaults to nirman123)
#   CRON_SECRET         — shared secret for /api/cron/* endpoints
#   SENTRY_DSN          — optional, server-side Sentry
#   NODE_OPTIONS        — leave empty; auto-memory wrapper tunes the heap
# ─────────────────────────────────────────────────────────────────────────────

# Node 22 LTS — matches render.yaml (NODE_VERSION: 22.18.0)
FROM node:22-bookworm-slim AS deps

# Install pnpm directly via npm (more reliable than corepack in Docker builds)
# Also install git + build tools needed by native deps (sharp, esbuild, prisma engines)
RUN apt-get update && apt-get install -y --no-install-recommends \
    git python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g pnpm@11.18.0

WORKDIR /app

# Copy lockfile + workspace manifests first (cache-friendly)
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json ./apps/web/
COPY packages/db/package.json ./packages/db/
COPY packages/rbac/package.json ./packages/rbac/
COPY packages/services/package.json ./packages/services/

# Install ALL deps (including devDeps — needed for build)
# --ignore-scripts skips the root postinstall (which runs prisma generate
# and needs the schema file that isn't copied yet at this stage).
# We run prisma generate explicitly later in the builder stage.
RUN pnpm install --frozen-lockfile --ignore-scripts

# ── Stage 2: Build ──────────────────────────────────────────────────────────
FROM deps AS builder

WORKDIR /app

# Copy the full source (everything not excluded by .dockerignore)
COPY . .

# Build args — NEXT_PUBLIC_* vars are inlined at build time by Next.js.
# If not provided, the app still builds but client-side URL defaults to
# whatever is in the code (localhost). Set these!
ARG NEXT_PUBLIC_APP_URL=""
ARG NEXT_PUBLIC_SENTRY_DSN=""

ENV NEXT_PUBLIC_APP_URL=${NEXT_PUBLIC_APP_URL} \
    NEXT_PUBLIC_SENTRY_DSN=${NEXT_PUBLIC_SENTRY_DSN} \
    NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    TURBO_TELEMETRY_DISABLED=1 \
    # Cap build-time heap — build.mjs auto-detects host RAM and over-allocates
    # when the builder shares a host with Coolify/Postgres (OOM 137). This cap
    # is honored by build.mjs (unlike NODE_OPTIONS, which it overrides).
    BUILD_MAX_HEAP_MB=3072 \
    # Deps were installed frozen in the deps stage with --ignore-scripts.
    # pnpm 11's verify-deps-before-run sees that script-skipped state and
    # re-runs a FULL `pnpm install` (with scripts) before every `pnpm run` —
    # which makes sharp re-download libvips from GitHub releases mid-build.
    # That download is flaky and has killed deploys twice; the lockfile
    # install already ran, so the check is pure downside here.
    PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false

# Generate Prisma client BEFORE build — the app imports types from @nirman/db
# at compile time, so the generated client must exist first.
RUN pnpm --filter @nirman/db generate

# Build with webpack (not Turbopack). The build.mjs wrapper auto-detects RAM
# and sets --max-old-space-size. Turbopack production builds have a known
# "module factory is not available" bug with Prisma's `export *` pattern
# (vercel/next.js#86132, #88534, #86714). Webpack is stable.
# The auth guards need a secret while pages are collected. CI passes the same
# placeholder. It exists only for this RUN, never in ENV, and nothing is signed
# at build time. Runtime still requires the real secrets.
RUN BETTER_AUTH_SECRET=build-placeholder-not-used-at-runtime DATABASE_URL=postgresql://placeholder@localhost:5432/placeholder pnpm build

# NOTE: We intentionally do NOT run `pnpm prune --prod` here. The runtime
# entrypoint needs `prisma` CLI (devDep — used by migrate-deploy.mjs) and
# `tsx` (devDep — used by seed-prod.ts). Pruning would break the entrypoint.
# The extra ~300MB of dev deps is irrelevant on a 40GB VPS disk, and keeping
# them avoids fragile workarounds. If image size matters later, move `prisma`
# and `tsx` to dependencies or install them globally in the runner stage.

# ── Stage 3: Production runner ──────────────────────────────────────────────
FROM node:22-bookworm-slim AS runner

# Install procps (provides `ps`) — needed by the start-with-recovery wrapper
# for process-group memory monitoring. Also install openssl for Prisma engine
# detection (eliminates the "failed to detect libssl/openssl version" warning),
# and postgresql-client-16 (pg_dump) for the pre-migration database snapshot
# the entrypoint takes before applying migrations.
RUN apt-get update && apt-get install -y --no-install-recommends procps openssl ca-certificates wget curl \
    && install -d /usr/share/postgresql-common/pgdg \
    && wget -qO /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] http://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update && apt-get install -y --no-install-recommends postgresql-client-16 \
    && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@11.18.0

WORKDIR /app

# Security: run as non-root user
RUN groupadd --system --gid 1001 nirman && \
    useradd --system --uid 1001 --gid nirman --no-create-home --home-dir /app nirman

# Copy the built monorepo from the builder stage.
# We need: node_modules (prod-only), all package.json files, the built
# .next output, prisma schema + migrations, scripts, and public assets.
COPY --from=builder --chown=nirman:nirman /app/node_modules ./node_modules
COPY --from=builder --chown=nirman:nirman /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=builder --chown=nirman:nirman /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=builder --chown=nirman:nirman /app/packages/services/node_modules ./packages/services/node_modules
COPY --from=builder --chown=nirman:nirman /app/package.json ./package.json
COPY --from=builder --chown=nirman:nirman /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=builder --chown=nirman:nirman /app/apps/web/package.json ./apps/web/package.json
COPY --from=builder --chown=nirman:nirman /app/apps/web/.next ./apps/web/.next
COPY --from=builder --chown=nirman:nirman /app/apps/web/public ./apps/web/public
COPY --from=builder --chown=nirman:nirman /app/apps/web/scripts ./apps/web/scripts
COPY --from=builder --chown=nirman:nirman /app/apps/web/next.config.ts ./apps/web/next.config.ts
COPY --from=builder --chown=nirman:nirman /app/packages/db/package.json ./packages/db/package.json
COPY --from=builder --chown=nirman:nirman /app/packages/db/prisma ./packages/db/prisma
COPY --from=builder --chown=nirman:nirman /app/packages/db/src ./packages/db/src
COPY --from=builder --chown=nirman:nirman /app/packages/db/scripts ./packages/db/scripts
COPY --from=builder --chown=nirman:nirman /app/packages/services/package.json ./packages/services/package.json
COPY --from=builder --chown=nirman:nirman /app/packages/services/src ./packages/services/src
COPY --from=builder --chown=nirman:nirman /app/packages/services/prisma ./packages/services/prisma
COPY --from=builder --chown=nirman:nirman /app/packages/rbac/package.json ./packages/rbac/package.json
COPY --from=builder --chown=nirman:nirman /app/packages/rbac/src ./packages/rbac/src

# Persistent upload directory — Coolify mounts a volume here.
# Files are stored outside public/ for auth-gated access (see /api/uploads).
RUN mkdir -p /app/storage/uploads /app/storage/recordings && chown -R nirman:nirman /app/storage

# Entrypoint script: runs migrations + seed, then starts the recovery wrapper.
COPY --chown=nirman:nirman apps/web/scripts/docker-entrypoint.sh ./apps/web/scripts/docker-entrypoint.sh
RUN chmod +x ./apps/web/scripts/docker-entrypoint.sh

USER nirman

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    TURBO_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    UPLOAD_DIR=/app/storage/uploads \
    RECORDINGS_DIR=/app/storage/recordings

EXPOSE 3000

# Coolify / Docker health check — liveness only (no DB query).
# The start-with-recovery wrapper does its own deep health check internally.
HEALTHCHECK --interval=30s --timeout=10s --start-period=90s --retries=3 \
    CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Entrypoint: migrate → seed → start-with-recovery wrapper
ENTRYPOINT ["./apps/web/scripts/docker-entrypoint.sh"]
