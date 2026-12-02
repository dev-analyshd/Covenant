import fs from "node:fs";
import express, { type Express } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import pinoHttp from "pino-http";
import path from "path";
import { fileURLToPath } from "url";
import router from "./routes";
import { logger } from "./lib/logger";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app: Express = express();

// ── Trust proxy — required for accurate IP-based rate limiting behind Replit /
//    Nginx / any reverse proxy. Without this, req.ip is always the proxy's IP
//    and all requests count against the same rate-limit bucket.
app.set("trust proxy", 1);

// ── Security headers ─────────────────────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: false,   // API-only server, no HTML served
  crossOriginEmbedderPolicy: false,
}));

// ── Logging ──────────────────────────────────────────────────────────────────
app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return { id: req.id, method: req.method, url: req.url?.split("?")[0] };
      },
      res(res) {
        return { statusCode: res.statusCode };
      },
    },
  }),
);

// ── CORS — restrict to explicit allowlist ────────────────────────────────────
// In production set CORS_ORIGIN to your deployed frontend domain(s).
// Comma-separated for multiple origins: "https://app.example.com,https://staging.example.com"
// Development default allows localhost:5000 and the Replit preview domain.
//
// BUGFIX (Render/production): the built index.html loads its module script and
// CSS with `crossorigin`, so browsers attach an Origin header even though the
// request is same-origin. The old logic threw a 500 on any origin outside the
// allowlist — with CORS_ORIGIN unset the app served a blank page (assets 500).
// Same-origin requests are now allowed unconditionally; cross-origin requests
// still require the allowlist / *.replit.app / *.replit.dev.
const rawCorsOrigins = process.env.CORS_ORIGIN ?? "http://localhost:5000";
const allowedOrigins = rawCorsOrigins
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

const corsDelegate: cors.CorsOptionsDelegate = (req, callback) => {
  const origin = req.headers.origin as string | undefined;
  if (!origin) return callback(null, { origin: true, credentials: true });
  // Same-origin request (behind Render/Replit proxies with trust proxy = 1,
  // req.protocol honours X-Forwarded-Proto, so this is https on Render).
  const selfOrigin = `${req.protocol}://${req.get("host")}`;
  if (origin === selfOrigin) return callback(null, { origin: true, credentials: true });
  if (allowedOrigins.includes(origin)) return callback(null, { origin: true, credentials: true });
  // Also allow any *.replit.app / *.replit.dev for Replit previews
  if (/\.replit\.(app|dev)$/.test(origin)) return callback(null, { origin: true, credentials: true });
  // Unknown origin: reject via CORS headers (do NOT 500 the whole request).
  return callback(null, { origin: false });
};

app.use(cors(corsDelegate));

// ── Body parsing — 100 kb limit prevents DoS via huge payloads ───────────────
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: true, limit: "100kb" }));

// ── Rate limiting — per-IP ───────────────────────────────────────────────────
// Proof generation involves BN254 scalar multiplications — cost-limit it per IP.
// PROVE_RATE_LIMIT env var overrides the default (useful for dev/test runs).
const _rawLimit = Number(process.env.PROVE_RATE_LIMIT);
const PROVE_MAX = Number.isFinite(_rawLimit) && _rawLimit > 0 && Number.isInteger(_rawLimit) && _rawLimit <= 10000
  ? _rawLimit
  : 10;  // Default: 10 prove requests per IP per 15 minutes

const getClientIp = (req: express.Request): string =>
  (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ?? req.ip ?? "unknown";

const proveRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: PROVE_MAX,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: getClientIp,
  validate: { keyGeneratorIpFallback: false },
  message: { error: "Too many proof requests from this IP — please wait before retrying" },
});

// GENERAL_RATE_LIMIT env var overrides the default (useful for dev/test runs).
const _rawGeneralLimit = Number(process.env.GENERAL_RATE_LIMIT);
const GENERAL_MAX =
  Number.isFinite(_rawGeneralLimit) && _rawGeneralLimit > 0 && Number.isInteger(_rawGeneralLimit) && _rawGeneralLimit <= 100000
    ? _rawGeneralLimit
    : 150; // Default: 150 requests per IP per 15 minutes

const generalRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: GENERAL_MAX,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: getClientIp,
  validate: { keyGeneratorIpFallback: false },
  message: { error: "Too many requests — please slow down" },
});

const sensitiveRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: getClientIp,
  validate: { keyGeneratorIpFallback: false },
  message: { error: "Too many regulatory requests — rate limit applied" },
});

// Apply rate limits
app.use("/api/prove", proveRateLimit);
app.use("/api/export", sensitiveRateLimit);
app.use("/api/asp/audit", sensitiveRateLimit);
app.use("/api", generalRateLimit);

app.use("/api", router);

// ── Static frontend (production only) ────────────────────────────────────────
// In production the Vite build output lands at <repo>/dist/public.
// The API server is the only process, so it serves both the API and the SPA.
//
// Path resolution: from the bundled artifacts/api-server/dist/index.mjs the
// repo root is THREE levels up — not two. The old "../../dist/public" resolved
// to <repo>/artifacts/dist/public which never exists, so every Render/Docker
// deployment 404'd at "/" while /api/health still returned 200.
if (process.env.NODE_ENV === "production") {
  const candidates = [
    path.resolve(__dirname, "../../../dist/public"), // bundle (dist/) or source (src/)
    path.resolve(process.cwd(), "dist/public"),      // Docker WORKDIR / repo root
    path.resolve(__dirname, "../../dist/public"),    // legacy fallback
  ];
  const staticDir =
    candidates.find((d) => fs.existsSync(path.join(d, "index.html"))) ??
    candidates[0];
  if (!fs.existsSync(path.join(staticDir, "index.html"))) {
    logger.warn(
      { staticDir },
      "Frontend bundle not found — serving API only. Did `pnpm run build` run?",
    );
  }
  app.use(express.static(staticDir));
  app.get("/{*path}", (_req, res) => {
    res.sendFile(path.join(staticDir, "index.html"));
  });
}

export default app;
