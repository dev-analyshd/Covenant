import express, { type Express } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";

const app: Express = express();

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

const proveRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: PROVE_MAX,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.ip ?? "unknown",   // per-IP limiting
  message: { error: "Too many proof requests from this IP — please wait before retrying" },
});

const generalRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 150,   // Tightened from 300 — 150 requests per IP per 15 minutes
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.ip ?? "unknown",
  message: { error: "Too many requests — please slow down" },
});

// Strict limit for sensitive export/audit endpoints
const sensitiveRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,   // 1 hour window
  max: 20,                     // max 20 regulatory export/audit calls per IP per hour
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.ip ?? "unknown",
  message: { error: "Too many regulatory requests — rate limit applied" },
});

// Apply rate limits
app.use("/api/prove", proveRateLimit);
app.use("/api/export", sensitiveRateLimit);
app.use("/api/asp/audit", sensitiveRateLimit);
app.use("/api", generalRateLimit);

app.use("/api", router);

export default app;
