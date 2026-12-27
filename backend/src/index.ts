import http from "node:http";
import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { env } from "./config/env.js";
import { pool } from "./db/pool.js";
import { runMigrations } from "./db/migrate.js";
import { connectRedis, redis, redisPub, redisSub } from "./redis/client.js";
import { healthRouter } from "./routes/health.js";
import { authRouter } from "./routes/auth.js";
import { matchesRouter } from "./routes/matches.js";
import { predictionsRouter } from "./routes/predictions.js";
import { chatAndAskRouter } from "./routes/chat.js";
import { attachWebSocketHub } from "./ws/hub.js";
import { startDemoSimulator, stopDemoSimulator } from "./services/simulator.js";
import { registerAiHooks } from "./services/ballEngine.js";
import { generateBallCommentary, generateInningsSummary } from "./services/ai.js";

// Dev-only LAN origin helper (disabled automatically when NODE_ENV=production)
const LAN_ORIGIN_RE =
  /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/;

function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  const configured = env.corsOrigin
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  if (configured.includes(origin)) return true;
  if (process.env.NODE_ENV !== "production" && LAN_ORIGIN_RE.test(origin)) {
    return true;
  }
  return false;
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });
  app.use(
    cors({
      origin: (origin, callback) => {
        if (isAllowedCorsOrigin(origin)) {
          callback(null, true);
        } else {
          callback(new Error("CORS origin not allowed"));
        }
      },
      credentials: true,
    })
  );
  app.use(express.json({ limit: "32kb" }));

  app.use("/api", healthRouter);
  app.use("/api", authRouter);
  app.use("/api", matchesRouter);
  app.use("/api", predictionsRouter);
  app.use("/api", chatAndAskRouter);

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Endpoint not found" });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError && "status" in err && (err as { status?: number }).status === 400) {
      res.status(400).json({ error: "Invalid JSON payload" });
      return;
    }
    console.error("[express] unhandled error:", err);
    res.status(500).json({ error: "Internal server error" });
  });

  return app;
}

async function start() {
  await runMigrations();
  await connectRedis().catch((err) => {
    console.warn("[redis] initial connect warning:", err.message);
  });

  registerAiHooks({
    onBallCommentary: generateBallCommentary,
    onInningsComplete: generateInningsSummary,
  });

  const app = createApp();
  const server = http.createServer(app);
  const wss = attachWebSocketHub(server);

  server.listen(env.port, () => {
    console.log(`[server] listening on http://localhost:${env.port}`);
    startDemoSimulator();
  });

  const shutdown = async (signal: string) => {
    console.log(`[server] ${signal} received, shutting down gracefully...`);
    stopDemoSimulator();
    wss.close();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    redis.disconnect();
    redisPub.disconnect();
    redisSub.disconnect();
    await pool.end().catch(() => {});
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

if (require.main === module) {
  start().catch((err) => {
    console.error("[server] fatal startup error:", err);
    process.exit(1);
  });
}
