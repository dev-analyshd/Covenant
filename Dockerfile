# ============================================================================
# Covenant — Multi-stage Docker build
# Stage 1 (builder): installs deps, builds API server + Vite frontend
# Stage 2 (runner):  lean runtime image — no node_modules, no source
# ============================================================================

# ── Stage 1: builder ─────────────────────────────────────────────────────────
FROM node:22-alpine AS builder

# Install pnpm directly instead of via corepack: corepack on Alpine can stall on
# an interactive download prompt or fail on npm registry key rotation, which
# breaks non-interactive CI builds like Render's.
RUN npm install -g pnpm@11.9.0

WORKDIR /app

# ── Root deps — cached until package.json / pnpm-lock.yaml change ───────────
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml* ./
RUN pnpm install --frozen-lockfile

# ── Copy all source AFTER the install layer (keeps it cached) ────────────────
COPY . .

# The root install is a pnpm workspace install, so it already covers
# artifacts/api-server (including esbuild for its bundle).

# ── Build the API server bundle ───────────────────────────────────────────────
RUN cd artifacts/api-server && pnpm run build

# ── Build the Vite frontend ───────────────────────────────────────────────────
# VITE_ vars are baked into the JS bundle at build time. Render passes service
# env vars to `docker build` as build args, so the ARG defaults below are only
# fallbacks; override via render.yaml envVars or --build-arg.
ARG VITE_STELLAR_NETWORK=testnet
ARG VITE_CONTRACT_ULTRAHONK_VERIFIER=CAURSBIA5JVEZTRDN2OATBLMQUUTNEDFKJUDHUB5KBDKF3JCGCT67VYW
ARG VITE_CONTRACT_REGISTRY=CAZV6LXUJILMUZM5AN5GO2Z4RZ6ZYA57GJGV4PQ5QC53SFFGGALJ2DRM
ARG VITE_CONTRACT_SETTLEMENT=CCWK2SUIGI6KRNI5KZPUADGIYMVSQOX5AL3SUVEODPTQA7DQOYMX5AD5
ARG VITE_CONTRACT_BRIDGE=CC7JRYWWMRDZROKSK5USUJ446DH432OEYQDYSSU2BTJR6PGOEPKKLD4D

ENV VITE_STELLAR_NETWORK=$VITE_STELLAR_NETWORK \
    VITE_CONTRACT_ULTRAHONK_VERIFIER=$VITE_CONTRACT_ULTRAHONK_VERIFIER \
    VITE_CONTRACT_REGISTRY=$VITE_CONTRACT_REGISTRY \
    VITE_CONTRACT_SETTLEMENT=$VITE_CONTRACT_SETTLEMENT \
    VITE_CONTRACT_BRIDGE=$VITE_CONTRACT_BRIDGE

# PORT and BASE_PATH are required by vite.config.ts even during `vite build`
RUN PORT=5000 BASE_PATH=/ pnpm run build


# ── Stage 2: runner ───────────────────────────────────────────────────────────
FROM node:22-alpine AS runner

RUN apk add --no-cache tini

WORKDIR /app

# API server bundle — esbuild output, self-contained (no node_modules needed)
COPY --from=builder /app/artifacts/api-server/dist ./artifacts/api-server/dist

# Built frontend static files — served by Express in production
COPY --from=builder /app/dist/public ./dist/public

# Persistent data directory
# Mount a Docker volume here to survive container restarts:
#   docker run -v covenant_data:/app/data ...
#   (Render: uncomment the disk: block in render.yaml)
# /app/artifacts also holds the replay-prevention store next to the bundle.
RUN mkdir -p /app/data && chown -R node:node /app/data /app/artifacts

# Run as non-root
USER node

# Render injects PORT (default 10000) for Docker services and health-checks it.
ENV NODE_ENV=production \
    PORT=10000 \
    CREDENTIAL_STORE_PATH=/app/data/credentials.json \
    AUDIT_LOG_PATH=/app/data/audit.log \
    ASP_STORE_PATH=/app/data/asp-store.json

EXPOSE 10000

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--enable-source-maps", "artifacts/api-server/dist/index.mjs"]
