import type { Server as HttpServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { isAllowedCorsOrigin } from "../config/env.js";
import { pool } from "../db/pool.js";
import { redisSub } from "../redis/client.js";
import { localMatchBus } from "../services/ballEngine.js";
import type { BallRecord } from "../services/scorecard.js";

interface ClientState {
  ws: WebSocket;
  matchId: string;
  isReplaying: boolean;
  lastSentSeq: number;
  pendingLive: string[];
  isAlive: boolean;
}

const MATCH_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_PENDING_LIVE = 500;
const MAX_WS_PER_IP = 200;

const ipConnectionCounts = new Map<string, number>();

const matchClients = new Map<string, Set<ClientState>>();
const redisSubPromises = new Map<string, Promise<void>>();
const localBusHandlers = new Map<string, (raw: string) => void>();
let redisListenersRegistered = false;

interface ParsedEventMeta {
  type?: string;
  seq?: number;
}

function parseEventMeta(rawMessage: string): ParsedEventMeta | null {
  try {
    return JSON.parse(rawMessage) as ParsedEventMeta;
  } catch {
    return null;
  }
}

function broadcastRaw(matchId: string, rawMessage: string) {
  const clients = matchClients.get(matchId);
  if (!clients || clients.size === 0) return;
  const meta = parseEventMeta(rawMessage);
  for (const c of clients) {
    dispatchToClient(c, rawMessage, meta);
  }
}

function addClient(client: ClientState) {
  let set = matchClients.get(client.matchId);
  if (!set) {
    set = new Set();
    matchClients.set(client.matchId, set);
  }
  set.add(client);
}

function removeClient(client: ClientState) {
  const set = matchClients.get(client.matchId);
  if (set) {
    set.delete(client);
    if (set.size === 0) {
      matchClients.delete(client.matchId);
      const localHandler = localBusHandlers.get(client.matchId);
      if (localHandler) {
        localMatchBus.off(`match:${client.matchId}`, localHandler);
        localBusHandlers.delete(client.matchId);
      }
      const channel = `match:${client.matchId}:balls`;
      if (redisSubPromises.has(channel) && redisSub.status === "ready") {
        redisSubPromises.delete(channel);
        void redisSub.unsubscribe(channel).catch(() => {});
      }
    }
  }
}

function dispatchToClient(
  client: ClientState,
  rawMessage: string,
  meta?: ParsedEventMeta | null
) {
  if (client.ws.readyState !== WebSocket.OPEN) return;

  if (client.isReplaying) {
    if (client.pendingLive.length < MAX_PENDING_LIVE) {
      client.pendingLive.push(rawMessage);
    }
    return;
  }

  const parsed = meta === undefined ? parseEventMeta(rawMessage) : meta;
  if (parsed && parsed.type === "ball" && typeof parsed.seq === "number") {
    if (parsed.seq <= client.lastSentSeq) return;
    client.lastSentSeq = parsed.seq;
  }
  client.ws.send(rawMessage);
}

async function ensureChannelSubscribed(matchId: string): Promise<void> {
  if (!localBusHandlers.has(matchId)) {
    const handler = (raw: string) => broadcastRaw(matchId, raw);
    localBusHandlers.set(matchId, handler);
    localMatchBus.on(`match:${matchId}`, handler);
  }

  const channel = `match:${matchId}:balls`;
  if (redisSub.status !== "ready") return;

  let existing = redisSubPromises.get(channel);
  if (!existing) {
    existing = redisSub
      .subscribe(channel)
      .then(() => undefined)
      .catch((err) => {
        console.error(`[ws] Redis subscribe failed for ${channel}:`, err.message);
        redisSubPromises.delete(channel);
      });
    redisSubPromises.set(channel, existing);
  }
  await existing;
}

export function attachWebSocketHub(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload: 16 * 1024,
  });

  if (!redisListenersRegistered) {
    redisListenersRegistered = true;

    redisSub.on("message", (channel, message) => {
      const match = /^match:(.+):balls$/.exec(channel);
      if (!match) return;
      broadcastRaw(match[1]!, message);
    });

    redisSub.on("ready", () => {
      redisSubPromises.clear();
      for (const matchId of matchClients.keys()) {
        void ensureChannelSubscribed(matchId);
      }
    });
  }

  wss.on("connection", async (ws, req) => {
    const origin = req.headers.origin;
    if (process.env.NODE_ENV === "production" && origin && !isAllowedCorsOrigin(origin)) {
      ws.close(1008, "Origin not allowed");
      return;
    }

    const forwarded = req.headers["x-forwarded-for"];
    const clientIp =
      (typeof forwarded === "string" ? forwarded.split(",")[0]?.trim() : undefined) ||
      req.socket.remoteAddress ||
      "unknown";
    const activeForIp = ipConnectionCounts.get(clientIp) ?? 0;
    if (activeForIp >= MAX_WS_PER_IP) {
      ws.close(1008, "Too many concurrent WebSocket connections");
      return;
    }
    ipConnectionCounts.set(clientIp, activeForIp + 1);
    let releasedIp = false;
    const releaseIp = () => {
      if (releasedIp) return;
      releasedIp = true;
      const cur = ipConnectionCounts.get(clientIp) ?? 1;
      if (cur <= 1) ipConnectionCounts.delete(clientIp);
      else ipConnectionCounts.set(clientIp, cur - 1);
    };

    let matchId = "demo";
    let since = 0;
    try {
      const url = new URL(req.url ?? "/ws", "http://localhost");
      matchId = url.searchParams.get("matchId") ?? "demo";
      const sinceParam = Number(url.searchParams.get("since") ?? "0");
      since = Number.isFinite(sinceParam) && sinceParam >= 0 ? Math.floor(sinceParam) : 0;
    } catch {
      releaseIp();
      ws.close(1008, "Invalid WebSocket URL");
      return;
    }
    if (!MATCH_ID_RE.test(matchId)) {
      releaseIp();
      ws.close(1008, "Invalid matchId");
      return;
    }

    const client: ClientState = {
      ws,
      matchId,
      isReplaying: true,
      lastSentSeq: since,
      pendingLive: [],
      isAlive: true,
    };

    ws.on("pong", () => {
      client.isAlive = true;
    });

    ws.on("message", () => {
      // Broadcast-only socket; ignore unexpected client frames
    });

    ws.on("close", () => {
      releaseIp();
      removeClient(client);
    });

    ws.on("error", () => {
      releaseIp();
      removeClient(client);
    });

    addClient(client);

    try {
      const matchCheck = await pool.query<{ id: string; cycle: number }>(
        `SELECT id, cycle FROM matches WHERE id = $1`,
        [matchId]
      );
      const matchRow = matchCheck.rows[0];
      if (!matchRow) {
        removeClient(client);
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(1008, "Match not found");
        }
        return;
      }

      await ensureChannelSubscribed(matchId);

      // Replay missed balls in strict seq order before flushing live buffer
      const missedRes = await pool.query<BallRecord>(
        `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 AND seq > $3 ORDER BY seq ASC`,
        [matchId, matchRow.cycle, since]
      );

      for (const b of missedRes.rows) {
        if (ws.readyState !== WebSocket.OPEN) break;
        const payload = JSON.stringify({
          type: "ball",
          seq: b.seq,
          matchId,
          cycle: b.cycle ?? matchRow.cycle,
          ball: b,
        });
        ws.send(payload);
        client.lastSentSeq = b.seq;
      }

      // Drain buffered live messages that arrived during DB replay
      client.isReplaying = false;
      for (const raw of client.pendingLive) {
        dispatchToClient(client, raw);
      }
      client.pendingLive = [];
    } catch (err) {
      console.error("[ws] Replay error:", err);
      client.isReplaying = false;
      client.pendingLive = [];
    }
  });

  const heartbeat = setInterval(() => {
    for (const clients of matchClients.values()) {
      for (const client of clients) {
        if (!client.isAlive) {
          client.ws.terminate();
          removeClient(client);
          continue;
        }
        client.isAlive = false;
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.ping();
        }
      }
    }
  }, 30000);
  heartbeat.unref();

  wss.on("close", () => {
    clearInterval(heartbeat);
  });

  return wss;
}
