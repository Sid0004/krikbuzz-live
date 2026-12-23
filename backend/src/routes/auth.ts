import { Router } from "express";
import bcrypt from "bcryptjs";
import { pool } from "../db/pool.js";
import { requireAuth, signToken, type AuthRequest, type UserRole } from "../middleware/auth.js";

export const authRouter = Router();

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  role: UserRole;
}

authRouter.post("/auth/signup", async (req, res) => {
  try {
    const emailRaw = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";

    if (!emailRaw || !emailRaw.includes("@") || password.length < 6 || !name) {
      res.status(400).json({
        error: "Valid email, name, and password (min 6 chars) are required",
      });
      return;
    }

    const passwordHash = await bcrypt.hash(password, 10);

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
    const emailRaw = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!emailRaw || !password) {
      res.status(400).json({ error: "Email and password are required" });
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

authRouter.get("/auth/me", requireAuth, (req: AuthRequest, res) => {
  res.json({ user: req.user });
});
