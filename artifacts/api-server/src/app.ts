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
const rawCorsOrigins = process.env.CORS_ORIGIN ?? "http://localhost:5000";
const allowedOrigins = rawCorsOrigins
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (curl, health checks, same-origin)
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      // Also allow any *.replit.app / *.replit.dev for Replit previews
      if (/\.replit\.(app|dev)$/.test(origin)) return callback(null, true);
      callback(new Error(`CORS: origin '${origin}' not allowed`));
    },
    credentials: true,
  }),
);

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
// In production the Vite build output lands at dist/public (repo root).
// The API server is the only process, so it serves both the API and the SPA.
if (process.env.NODE_ENV === "production") {
  const staticDir = path.resolve(__dirname, "../../dist/public");
  app.use(express.static(staticDir));
  app.get("/{*path}", (_req, res) => {
    res.sendFile(path.join(staticDir, "index.html"));
  });
}

export default app;
