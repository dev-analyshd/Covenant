# ============================================================================
# Covenant — Multi-stage Docker build
# Stage 1 (builder): installs deps, builds API server + Vite frontend
# Stage 2 (runner):  lean runtime image — no node_modules, no source
# ============================================================================

# ── Stage 1: builder ─────────────────────────────────────────────────────────
FROM node:22-alpine AS builder

# pnpm
RUN corepack enable && corepack prepare pnpm@10 --activate

WORKDIR /app

# ── Copy workspace manifests first (layer-cache friendly) ───────────────────
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml* ./
COPY artifacts/api-server/package.json ./artifacts/api-server/
COPY artifacts/api-server/build.mjs   ./artifacts/api-server/

# ── Install root deps (Vite, React, Tailwind, etc.) ─────────────────────────
RUN pnpm install --frozen-lockfile

# ── Install + build the API server ──────────────────────────────────────────
WORKDIR /app/artifacts/api-server
RUN pnpm install --frozen-lockfile
WORKDIR /app

# ── Copy all source (after installs so layer cache is preserved) ─────────────
COPY . .

# Build the API server bundle → artifacts/api-server/dist/
RUN cd artifacts/api-server && pnpm run build

# ── Build the Vite frontend ──────────────────────────────────────────────────
# VITE_ vars are baked into the JS bundle at build time.
# Pass real values via --build-arg if overriding the testnet defaults.
ARG VITE_STELLAR_NETWORK=testnet
ARG VITE_CONTRACT_ULTRAHONK_VERIFIER=CAURSBIA5JVEZTRDN2OATBLMQUUTNEDFKJUDHUB5KBDKF3JCGCT67VYW
ARG VITE_CONTRACT_REGISTRY=CDGVCDVWUZSCO4AIE34RVOEV7GUMZYGS7WN7PIJMZF5GN3K7WI3NZ7NJ
ARG VITE_CONTRACT_SETTLEMENT=CCDELZD24MZDQY4U7IA6MR5PLQVQXMVVAG4RX6RHWTD57U7YRH42VF35
ARG VITE_CONTRACT_BRIDGE=CCHOTPRBSC52QENAQ7KTZN6BMYZG4JD3JOZ7GXPUVIA5X2LVF6QT3JP2

ENV VITE_STELLAR_NETWORK=$VITE_STELLAR_NETWORK
ENV VITE_CONTRACT_ULTRAHONK_VERIFIER=$VITE_CONTRACT_ULTRAHONK_VERIFIER
ENV VITE_CONTRACT_REGISTRY=$VITE_CONTRACT_REGISTRY
ENV VITE_CONTRACT_SETTLEMENT=$VITE_CONTRACT_SETTLEMENT
ENV VITE_CONTRACT_BRIDGE=$VITE_CONTRACT_BRIDGE

# PORT and BASE_PATH are required by vite.config.ts even during `vite build`
RUN PORT=5000 BASE_PATH=/ pnpm run build


# ── Stage 2: runner ──────────────────────────────────────────────────────────
FROM node:22-alpine AS runner

RUN apk add --no-cache tini

WORKDIR /app

# ── Copy only what the server needs at runtime ───────────────────────────────
# API server bundle (esbuild output — self-contained, no node_modules needed)
COPY --from=builder /app/artifacts/api-server/dist ./artifacts/api-server/dist

# Built frontend static files (served by Express in production)
COPY --from=builder /app/dist/public ./dist/public

# ── Persistent data directory ─────────────────────────────────────────────────
# Mount a Docker volume here to survive container restarts:
#   docker run -v covenant_data:/app/data ...
RUN mkdir -p /app/data && chown node:node /app/data

# ── Non-root user ─────────────────────────────────────────────────────────────
USER node

# ── Environment ───────────────────────────────────────────────────────────────
ENV NODE_ENV=production \
    PORT=8080 \
    CREDENTIAL_STORE_PATH=/app/data/credentials.json \
    AUDIT_LOG_PATH=/app/data/audit.log \
    ASP_STORE_PATH=/app/data/asp-store.json

EXPOSE 8080

# tini handles PID 1 / signal forwarding cleanly
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--enable-source-maps", "artifacts/api-server/dist/index.mjs"]
