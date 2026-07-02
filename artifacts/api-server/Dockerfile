# ============================================================================
# Covenant API Server — Dockerfile
# ============================================================================
# Multi-stage build: build stage compiles TypeScript, production stage runs
# the compiled JS. Runs as non-root user for security.
#
# Build:  docker build -t covenant-api -f artifacts/api-server/Dockerfile .
# Run:    docker run -p 3000:3000 --env-file .env covenant-api
# ============================================================================

# ── Stage 1: Build ───────────────────────────────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

# Install pnpm
RUN corepack enable && corepack prepare pnpm@latest --activate

# Copy workspace config
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY artifacts/api-server/package.json ./artifacts/api-server/

# Install dependencies (frozen for reproducibility)
RUN pnpm install --frozen-lockfile --filter @workspace/api-server

# Copy source
COPY artifacts/api-server ./artifacts/api-server/

# Build
WORKDIR /app/artifacts/api-server
RUN pnpm run build

# ── Stage 2: Production ──────────────────────────────────────────────────────
FROM node:22-alpine AS production

WORKDIR /app

# Create non-root user
RUN addgroup -S covenant && adduser -S covenant -G covenant

# Install pnpm (needed for production deps)
RUN corepack enable && corepack prepare pnpm@latest --activate

# Copy package files for production install
COPY --from=builder /app/package.json /app/pnpm-workspace.yaml /app/pnpm-lock.yaml ./
COPY --from=builder /app/artifacts/api-server/package.json ./artifacts/api-server/

# Install production dependencies only
RUN pnpm install --frozen-lockfile --prod --filter @workspace/api-server

# Copy compiled output
COPY --from=builder /app/artifacts/api-server/dist ./artifacts/api-server/dist

# Create data directory for persistence
RUN mkdir -p /app/data && chown -R covenant:covenant /app

USER covenant

EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/api/healthz || exit 1

ENV NODE_ENV=production
ENV PORT=3000

CMD ["node", "--enable-source-maps", "/app/artifacts/api-server/dist/index.mjs"]
