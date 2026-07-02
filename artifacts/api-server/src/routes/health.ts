import { Router, type IRouter } from "express";
import { z } from "zod";

const HealthCheckResponse = z.object({ status: z.literal("ok") });

const router: IRouter = Router();

router.get(["/healthz", "/health"], (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

// ── GET /api/metrics — basic process + health metrics (#30) ──────────────────
// Returns Prometheus-compatible text or JSON for monitoring systems.
// Production: replace with prom-client for full Prometheus integration.
router.get("/metrics", (_req, res) => {
  const mem = process.memoryUsage();
  const uptimeSec = process.uptime();

  // Prometheus text format
  const text = [
    "# HELP process_uptime_seconds Server uptime in seconds",
    "# TYPE process_uptime_seconds gauge",
    `process_uptime_seconds ${uptimeSec.toFixed(3)}`,
    "",
    "# HELP process_heap_used_bytes Heap used bytes",
    "# TYPE process_heap_used_bytes gauge",
    `process_heap_used_bytes ${mem.heapUsed}`,
    "",
    "# HELP process_heap_total_bytes Heap total bytes",
    "# TYPE process_heap_total_bytes gauge",
    `process_heap_total_bytes ${mem.heapTotal}`,
    "",
    "# HELP process_rss_bytes Resident set size bytes",
    "# TYPE process_rss_bytes gauge",
    `process_rss_bytes ${mem.rss}`,
    "",
    "# HELP covenant_api_up API server status (1 = up)",
    "# TYPE covenant_api_up gauge",
    "covenant_api_up 1",
    "",
  ].join("\n");

  res.set("Content-Type", "text/plain; version=0.0.4");
  res.send(text);
});

export default router;
