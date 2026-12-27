import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { pool } from "../db/pool.js";

export type UserRole = "fan" | "admin";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

export function signToken(user: AuthUser): string {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    },
    env.jwtSecret,
    { algorithm: "HS256", expiresIn: "7d" }
  );
}

export function verifyToken(token: string): AuthUser {
  const decoded = jwt.verify(token, env.jwtSecret, { algorithms: ["HS256"] }) as jwt.JwtPayload;
  if (!decoded || typeof decoded.sub !== "string" || typeof decoded.email !== "string") {
    throw new Error("Invalid token payload");
  }
  const role: UserRole = decoded.role === "admin" ? "admin" : "fan";
  return {
    id: decoded.sub,
    email: decoded.email,
    name: typeof decoded.name === "string" ? decoded.name : "Fan",
    role,
  };
}

export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing or invalid Authorization header" });
    return;
  }
  const token = header.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: "Missing bearer token" });
    return;
  }
  try {
    req.user = verifyToken(token);
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
  }
}

export function requireRole(role: UserRole) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (req.user.role !== role) {
      res.status(403).json({ error: `Forbidden: requires ${role} role` });
      return;
    }
    try {
      // Verify current role in DB so demoted or deleted accounts cannot use stale tokens
      const dbRes = await pool.query<{ role: UserRole }>(
        `SELECT role FROM users WHERE id = $1`,
        [req.user.id]
      );
      const dbUser = dbRes.rows[0];
      if (!dbUser) {
        res.status(401).json({ error: "User account no longer exists" });
        return;
      }
      if (dbUser.role !== role) {
        res.status(403).json({ error: `Forbidden: requires ${role} role` });
        return;
      }
      req.user.role = dbUser.role;
      next();
    } catch (err) {
      console.error("[auth] role check error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  };
}

