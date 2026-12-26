import http from "node:http";
import express from "express";
import cors from "cors";
import { env } from "./config/env.js";
import { runMigrations } from "./db/migrate.js";
import { connectRedis } from "./redis/client.js";
import { healthRouter } from "./routes/health.js";
import { authRouter } from "./routes/auth.js";
import { matchesRouter } from "./routes/matches.js";
import { predictionsRouter } from "./routes/predictions.js";
import { chatAndAskRouter } from "./routes/chat.js";
import { attachWebSocketHub } from "./ws/hub.js";
import { startDemoSimulator } from "./services/simulator.js";
import { registerAiHooks } from "./services/ballEngine.js";
import { generateBallCommentary, generateInningsSummary } from "./services/ai.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });
  app.use(cors({ origin: env.corsOrigin, credentials: true }));
  app.use(express.json({ limit: "32kb" }));

  app.use("/api", healthRouter);
  app.use("/api", authRouter);
  app.use("/api", matchesRouter);
  app.use("/api", predictionsRouter);
  app.use("/api", chatAndAskRouter);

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
  attachWebSocketHub(server);

  server.listen(env.port, () => {
    console.log(`[server] listening on http://localhost:${env.port}`);
    startDemoSimulator();
  });
}

if (require.main === module) {
  start().catch((err) => {
    console.error("[server] fatal startup error:", err);
    process.exit(1);
  });
}
