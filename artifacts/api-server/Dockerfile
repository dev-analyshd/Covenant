# ============================================================================
# Covenant API Server — Dockerfile (#29)
# ============================================================================
# Multi-stage build: builder installs + compiles, runner is minimal alpine.
#
# Build:
#   docker build -t covenant-api ./artifacts/api-server
#
# Run:
#   docker run -p 3000:3000 \
#     -e API_KEY=... \
#     -e ADMIN_API_KEY=... \
#     -e REGULATOR_API_KEY=... \
#     -e STELLAR_SECRET=... \
#     -v /data/covenant:/app/data \
#     covenant-api
#
# TLS (#25): terminate TLS at a reverse proxy (nginx, Caddy) in front of this
#            container. Never expose port 3000 directly to the internet.
# ============================================================================

# ── Stage 1: builder ─────────────────────────────────────────────────────────
FROM node:22-alpine AS builder

# Install pnpm
RUN corepack enable && corepack prepare pnpm@latest --activate

WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml* ./

# Copy api-server package.json
COPY artifacts/api-server/package.json ./artifacts/api-server/

# Install dependencies (frozen lockfile for reproducibility)
RUN pnpm install --filter @workspace/api-server --frozen-lockfile 2>/dev/null \
    || pnpm install --filter @workspace/api-server

# Copy source
COPY artifacts/api-server/src ./artifacts/api-server/src
COPY artifacts/api-server/tsconfig.json ./artifacts/api-server/

# Build TypeScript → dist/
RUN pnpm --filter @workspace/api-server run build

# ── Stage 2: runner ──────────────────────────────────────────────────────────
FROM node:22-alpine AS runner

# Security: run as non-root
RUN addgroup --system --gid 1001 covenant \
    && adduser --system --uid 1001 covenant

WORKDIR /app

# Copy compiled output + node_modules from builder
COPY --from=builder /app/artifacts/api-server/dist ./dist
COPY --from=builder /app/node_modules ./node_modules

# Persistent data volume — credential store + audit log live here
# In production, mount a durable volume: -v /data/covenant:/app/data
RUN mkdir -p /app/data && chown covenant:covenant /app/data
VOLUME ["/app/data"]

# Set non-sensitive defaults; inject secrets via docker run -e or orchestrator
ENV PORT=3000 \
    NODE_ENV=production \
    CREDENTIAL_STORE_PATH=/app/data/credentials.json \
    AUDIT_LOG_PATH=/app/data/audit.log \
    CORS_ORIGIN=https://your-app.example.com

USER covenant

EXPOSE 3000

# Health check so orchestrators can restart if API is unhealthy
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- http://localhost:3000/api/healthz || exit 1

CMD ["node", "--enable-source-maps", "dist/index.mjs"]
