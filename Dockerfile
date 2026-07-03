# ============================================================================
# Covenant — Multi-stage Docker build
# Stage 1 (builder): installs deps, builds API server + Vite frontend
# Stage 2 (runner):  lean runtime image — no node_modules, no source
# ============================================================================

# ── Stage 1: builder ─────────────────────────────────────────────────────────
FROM node:22-alpine AS builder

RUN corepack enable && corepack prepare pnpm@11.9.0 --activate

WORKDIR /app

# ── Root deps — cached until package.json / pnpm-lock.yaml change ───────────
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml* ./
RUN pnpm install --frozen-lockfile

# ── Copy all source AFTER root install (keeps the install layer cached) ──────
COPY . .

# ── API server deps — installed here so pnpm sees the full workspace tree ───
# Uses --no-frozen-lockfile because the api-server has no separate lockfile.
RUN cd artifacts/api-server && pnpm install --no-frozen-lockfile

# ── Build the API server bundle ───────────────────────────────────────────────
RUN cd artifacts/api-server && pnpm run build

# ── Build the Vite frontend ───────────────────────────────────────────────────
# VITE_ vars are baked into the JS bundle at build time.
# Override at image build time via --build-arg if switching contracts or network.
ARG VITE_STELLAR_NETWORK=testnet
ARG VITE_CONTRACT_ULTRAHONK_VERIFIER=CAURSBIA5JVEZTRDN2OATBLMQUUTNEDFKJUDHUB5KBDKF3JCGCT67VYW
ARG VITE_CONTRACT_REGISTRY=CDGVCDVWUZSCO4AIE34RVOEV7GUMZYGS7WN7PIJMZF5GN3K7WI3NZ7NJ
ARG VITE_CONTRACT_SETTLEMENT=CCDELZD24MZDQY4U7IA6MR5PLQVQXMVVAG4RX6RHWTD57U7YRH42VF35
ARG VITE_CONTRACT_BRIDGE=CCHOTPRBSC52QENAQ7KTZN6BMYZG4JD3JOZ7GXPUVIA5X2LVF6QT3JP2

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
RUN mkdir -p /app/data && chown node:node /app/data

# Run as non-root
USER node

ENV NODE_ENV=production \
    PORT=8080 \
    CREDENTIAL_STORE_PATH=/app/data/credentials.json \
    AUDIT_LOG_PATH=/app/data/audit.log \
    ASP_STORE_PATH=/app/data/asp-store.json

EXPOSE 8080

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--enable-source-maps", "artifacts/api-server/dist/index.mjs"]
