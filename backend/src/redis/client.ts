import Redis from "ioredis";
import { env } from "../config/env.js";

export const redis = new Redis(env.redisUrl, {
  maxRetriesPerRequest: 3,
  lazyConnect: true,
});

export const redisPub = new Redis(env.redisUrl, {
  maxRetriesPerRequest: 3,
  lazyConnect: true,
});

export const redisSub = new Redis(env.redisUrl, {
  maxRetriesPerRequest: 3,
  lazyConnect: true,
});

for (const [name, client] of [
  ["redis", redis],
  ["redisPub", redisPub],
  ["redisSub", redisSub],
] as const) {
  client.on("error", (err) => {
    console.error(`[${name}] error:`, err.message);
  });
}

export async function connectRedis(): Promise<void> {
  await Promise.all([redis.connect(), redisPub.connect(), redisSub.connect()]);
}

