import dotenv from "dotenv";
dotenv.config();

export const env = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl:
    process.env.DATABASE_URL ??
    "postgresql://krikbuzz:krikbuzz_password@localhost:5432/krikbuzz",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  jwtSecret: process.env.JWT_SECRET ?? "krikbuzz-dev-jwt-secret-change-in-prod",
  geminiApiKey: process.env.GEMINI_API_KEY ?? "",
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite",
  simulatorIntervalMs: Number(process.env.SIMULATOR_INTERVAL_MS ?? 3000),
  corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:3000",
};

