import { Router, type Request } from "express";
import bcrypt from "bcryptjs";
import { pool } from "../db/pool.js";
import { redis } from "../redis/client.js";
import { requireAuth, signToken, type AuthRequest, type UserRole } from "../middleware/auth.js";

export const authRouter = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const AUTH_WINDOW_MS = 60_000;
const AUTH_MAX_ATTEMPTS = 30;
const localAuthBuckets = new Map<string, number[]>();

function checkLocalAuthLimit(ip: string): boolean {
  const now = Date.now();
  const cutoff = now - AUTH_WINDOW_MS;
  const recent = (localAuthBuckets.get(ip) ?? []).filter((t) => t > cutoff);
  if (recent.length >= AUTH_MAX_ATTEMPTS) {
    localAuthBuckets.set(ip, recent);
    return false;
  }
  recent.push(now);
  localAuthBuckets.set(ip, recent);
  if (localAuthBuckets.size > 5000) {
    for (const [k, v] of localAuthBuckets) {
      if (v.length === 0 || v[v.length - 1]! <= cutoff) localAuthBuckets.delete(k);
    }
  }
  return true;
}

async function checkAuthRateLimit(req: Request): Promise<boolean> {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  if (redis.status !== "ready") {
    return checkLocalAuthLimit(ip);
  }
  try {
    const key = `ratelimit:auth:${ip}`;
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, 60);
    }
    return count <= AUTH_MAX_ATTEMPTS;
  } catch {
    return checkLocalAuthLimit(ip);
  }
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  role: UserRole;
}

authRouter.post("/auth/signup", async (req, res) => {
  try {
    if (!(await checkAuthRateLimit(req))) {
      res.status(429).json({ error: "Too many auth attempts, please try again shortly" });
      return;
    }
    const emailRaw = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";

    if (!EMAIL_RE.test(emailRaw) || emailRaw.length > 254) {
      res.status(400).json({ error: "Please enter a valid email address" });
      return;
    }
    if (name.length < 1 || name.length > 60) {
      res.status(400).json({ error: "Name must be between 1 and 60 characters" });
      return;
    }
    if (password.length < 6 || password.length > 128) {
      res.status(400).json({ error: "Password must be between 6 and 128 characters" });
      return;
    }

    const passwordHash = await bcrypt.hash(password, 10);

    // Role is always forced to 'fan' on public signup
    const result = await pool.query<UserRow>(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ($1, $2, $3, 'fan')
       RETURNING id, email, name, role`,
      [emailRaw, passwordHash, name]
    );

    const user = result.rows[0];
    if (!user) {
      res.status(500).json({ error: "Failed to create user" });
      return;
    }

    const token = signToken(user);
    res.status(201).json({ token, user });
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      res.status(409).json({ error: "Email already registered" });
      return;
    }
    console.error("[auth/signup] error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

authRouter.post("/auth/login", async (req, res) => {
  try {
    if (!(await checkAuthRateLimit(req))) {
      res.status(429).json({ error: "Too many auth attempts, please try again shortly" });
      return;
    }
    const emailRaw = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!EMAIL_RE.test(emailRaw) || !password) {
      res.status(400).json({ error: "Valid email and password are required" });
      return;
    }

    const result = await pool.query<UserRow>(
      `SELECT id, email, password_hash, name, role FROM users WHERE email = $1`,
      [emailRaw]
    );

    const row = result.rows[0];
    if (!row) {
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }

    const ok = await bcrypt.compare(password, row.password_hash);
    if (!ok) {
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }

    const user = {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
    };
    const token = signToken(user);
    res.json({ token, user });
  } catch (err) {
    console.error("[auth/login] error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

authRouter.get("/auth/me", requireAuth, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query<{ id: string; email: string; name: string; role: UserRole }>(
      `SELECT id, email, name, role FROM users WHERE id = $1`,
      [req.user!.id]
    );
    const user = result.rows[0];
    if (!user) {
      res.status(401).json({ error: "User no longer exists" });
      return;
    }
    res.json({ user });
  } catch (err) {
    console.error("[auth/me] error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});
