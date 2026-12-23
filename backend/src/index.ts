import http from "node:http";
import express from "express";
import cors from "cors";
import { env } from "./config/env.js";
import { runMigrations } from "./db/migrate.js";
import { connectRedis } from "./redis/client.js";
import { healthRouter } from "./routes/health.js";
import { authRouter } from "./routes/auth.js";
import { matchesRouter } from "./routes/matches.js";
import { attachWebSocketHub } from "./ws/hub.js";
import { startDemoSimulator } from "./services/simulator.js";

export function createApp() {
  const app = express();
  app.use(cors({ origin: env.corsOrigin, credentials: true }));
  app.use(express.json());

  app.use("/api", healthRouter);
  app.use("/api", authRouter);
  app.use("/api", matchesRouter);

  return app;
}

async function start() {
  await runMigrations();
  await connectRedis().catch((err) => {
    console.warn("[redis] initial connect warning:", err.message);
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
