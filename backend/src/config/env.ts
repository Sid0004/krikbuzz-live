import dotenv from "dotenv";
dotenv.config();

const DEFAULT_JWT_SECRET = "krikbuzz-dev-jwt-secret-change-in-prod";
const jwtSecret = process.env.JWT_SECRET ?? DEFAULT_JWT_SECRET;

if (process.env.NODE_ENV === "production" && jwtSecret === DEFAULT_JWT_SECRET) {
  throw new Error("JWT_SECRET must be explicitly set in production");
}

export const env = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl:
    process.env.DATABASE_URL ??
    "postgresql://krikbuzz:krikbuzz_password@localhost:5432/krikbuzz",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  jwtSecret,
  geminiApiKey: process.env.GEMINI_API_KEY ?? "",
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite",
  simulatorIntervalMs: Number(process.env.SIMULATOR_INTERVAL_MS ?? 3000),
  corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:3000",
};

