import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { WebSocket } from "ws";
import { createApp } from "../src/index.js";
import { attachWebSocketHub } from "../src/ws/hub.js";
import { runMigrations } from "../src/db/migrate.js";
import { connectRedis, redis, redisPub, redisSub } from "../src/redis/client.js";
import { pool } from "../src/db/pool.js";

let server: http.Server;
let baseUrl: string;
let wsBaseUrl: string;

test.before(async () => {
  await runMigrations();
  await connectRedis().catch(() => {});
  const app = createApp();
  server = http.createServer(app);
  attachWebSocketHub(server);
  await new Promise<void>((resolve) => {
    server.listen(0, () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind test port");
  baseUrl = `http://localhost:${addr.port}`;
  wsBaseUrl = `ws://localhost:${addr.port}`;
});

test.after(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  redis.disconnect();
  redisPub.disconnect();
  redisSub.disconnect();
  await pool.end();
});

test("GET /api/health returns ok", async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { status: string };
  assert.equal(body.status, "ok");
});

test("Auth signup forces fan role and simulate enforces admin role", async () => {
  const uniqueEmail = `fan_${Date.now()}@test.local`;
  const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: uniqueEmail,
      password: "password123",
      name: "Test Fan",
      role: "admin",
    }),
  });
  assert.equal(signupRes.status, 201);
  const signupBody = (await signupRes.json()) as { token: string; user: { role: string } };
  assert.equal(signupBody.user.role, "fan");
  assert.ok(signupBody.token);

  const noAuth = await fetch(`${baseUrl}/api/matches/demo/simulate`, { method: "POST" });
  assert.equal(noAuth.status, 401);

  const fanSim = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
    method: "POST",
    headers: { authorization: `Bearer ${signupBody.token}` },
  });
  assert.equal(fanSim.status, 403);

  const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "admin@krikbuzz.live", password: "admin123" }),
  });
  assert.equal(adminLogin.status, 200);
  const adminBody = (await adminLogin.json()) as { token: string };

  const adminSim = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
    method: "POST",
    headers: { authorization: `Bearer ${adminBody.token}` },
  });
  assert.equal(adminSim.status, 201);
});

test("WS /ws replays missed balls and streams live ball under 1s", async () => {
  const ballsRes = await fetch(`${baseUrl}/api/matches/demo/balls?since=0`);
  assert.equal(ballsRes.status, 200);
  const ballsBody = (await ballsRes.json()) as { balls: Array<{ seq: number }> };
  assert.ok(ballsBody.balls.length >= 1);

  const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "admin@krikbuzz.live", password: "admin123" }),
  });
  const { token: adminToken } = (await adminLogin.json()) as { token: string };

  const received: Array<{ type: string; seq: number }> = [];
  const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo&since=0`);

  await new Promise<void>((resolve, reject) => {
    ws.on("open", () => resolve());
    ws.on("error", reject);
  });

  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString()) as { type: string; seq: number };
    if (msg.type === "ball") received.push(msg);
  });

  // Wait briefly for replay
  await new Promise((r) => setTimeout(r, 300));
  const replayedCount = received.length;
  assert.ok(replayedCount >= ballsBody.balls.length);

  // Trigger a live ball and assert it arrives within 1s
  const t0 = Date.now();
  const simRes = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assert.equal(simRes.status, 201);

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Live ball not received within 1s")), 1000);
    const check = setInterval(() => {
      if (received.length > replayedCount) {
        clearInterval(check);
        clearTimeout(timeout);
        resolve();
      }
    }, 20);
  });

  const latency = Date.now() - t0;
  assert.ok(latency < 1000, `Expected <1000ms, got ${latency}ms`);

  for (let i = 1; i < received.length; i++) {
    assert.ok(received[i]!.seq > received[i - 1]!.seq, "seq must strictly increase");
  }

  ws.close();
});
