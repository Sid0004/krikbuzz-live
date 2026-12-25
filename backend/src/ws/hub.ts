import type { Server as HttpServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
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

const matchClients = new Map<string, Set<ClientState>>();
const subscribedChannels = new Set<string>();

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
    }
  }
}

function dispatchToClient(client: ClientState, rawMessage: string) {
  if (client.ws.readyState !== WebSocket.OPEN) return;

  if (client.isReplaying) {
    client.pendingLive.push(rawMessage);
    return;
  }

  try {
    const parsed = JSON.parse(rawMessage) as { type?: string; seq?: number };
    if (parsed.type === "ball" && typeof parsed.seq === "number") {
      if (parsed.seq <= client.lastSentSeq) return;
      client.lastSentSeq = parsed.seq;
    }
    client.ws.send(rawMessage);
  } catch {
    client.ws.send(rawMessage);
  }
}

async function ensureChannelSubscribed(matchId: string) {
  const channel = `match:${matchId}:balls`;
  if (subscribedChannels.has(channel)) return;
  subscribedChannels.add(channel);

  if (redisSub.status === "ready") {
    await redisSub.subscribe(channel).catch((err) => {
      console.error(`[ws] Redis subscribe failed for ${channel}:`, err.message);
      subscribedChannels.delete(channel);
    });
  } else {
    localMatchBus.on(`match:${matchId}`, (raw: string) => {
      const clients = matchClients.get(matchId);
      if (!clients) return;
      for (const c of clients) {
        dispatchToClient(c, raw);
      }
    });
  }
}

export function attachWebSocketHub(server: HttpServer): WebSocketServer {
  const wss = new WebSocketServer({ server, path: "/ws" });

  redisSub.on("message", (channel, message) => {
    const match = /^match:(.+):balls$/.exec(channel);
    if (!match) return;
    const matchId = match[1]!;
    const clients = matchClients.get(matchId);
    if (!clients) return;
    for (const c of clients) {
      dispatchToClient(c, message);
    }
  });

  wss.on("connection", async (ws, req) => {
    const url = new URL(req.url ?? "/ws", `http://${req.headers.host ?? "localhost"}`);
    const matchId = url.searchParams.get("matchId") ?? "demo";
    const sinceParam = Number(url.searchParams.get("since") ?? "0");
    const since = Number.isFinite(sinceParam) && sinceParam >= 0 ? Math.floor(sinceParam) : 0;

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

    ws.on("close", () => {
      removeClient(client);
    });

    ws.on("error", () => {
      removeClient(client);
    });

    addClient(client);

    try {
      await ensureChannelSubscribed(matchId);

      // Replay missed balls in strict seq order before flushing live buffer
      const missedRes = await pool.query<BallRecord>(
        `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`,
        [matchId, since]
      );

      for (const b of missedRes.rows) {
        if (ws.readyState !== WebSocket.OPEN) break;
        const payload = JSON.stringify({
          type: "ball",
          seq: b.seq,
          matchId,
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
