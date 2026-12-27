import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { pool } from "./pool.js";

const MIGRATION_LOCK_KEY = 884210;

function resolveSchemaPath(): string {
  const localPath = path.resolve(__dirname, "schema.sql");
  if (fs.existsSync(localPath)) return localPath;
  return path.resolve(process.cwd(), "src/db/schema.sql");
}

export async function runMigrations(): Promise<void> {
  const client = await pool.connect();
  try {
    // Serialize migrations across concurrent multi-instance startups
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    const sql = fs.readFileSync(resolveSchemaPath(), "utf8");
    await client.query(sql);

    await client.query(
      `INSERT INTO matches (id, title, team_a, team_b, status, current_innings, total_overs, next_seq, cycle)
       VALUES ('demo', 'India vs Australia — T20 Live Demo', 'IND', 'AUS', 'live', 1, 5, 0, 1)
       ON CONFLICT (id) DO NOTHING`
    );

    const adminEmail = (process.env.ADMIN_SEED_EMAIL ?? "admin@krikbuzz.live").trim().toLowerCase();
    const explicitAdminPass = process.env.ADMIN_SEED_PASSWORD;

    if (explicitAdminPass && explicitAdminPass.length >= 6) {
      const adminHash = await bcrypt.hash(explicitAdminPass, 10);
      await client.query(
        `INSERT INTO users (email, password_hash, name, role)
         VALUES ($1, $2, 'Match Admin', 'admin')
         ON CONFLICT (email) DO UPDATE
           SET password_hash = EXCLUDED.password_hash, role = 'admin'`,
        [adminEmail, adminHash]
      );
    } else if (process.env.NODE_ENV !== "production") {
      const adminHash = await bcrypt.hash("admin123", 10);
      await client.query(
        `INSERT INTO users (email, password_hash, name, role)
         VALUES ($1, $2, 'Match Admin', 'admin')
         ON CONFLICT (email) DO NOTHING`,
        [adminEmail, adminHash]
      );
    } else {
      console.warn(
        "[db] ADMIN_SEED_PASSWORD not set in production; set ADMIN_SEED_PASSWORD (>= 6 chars) to provision/rotate admin login."
      );
    }

    if (process.env.NODE_ENV !== "production") {
      const fanPassword = process.env.FAN_SEED_PASSWORD ?? "fan123";
      const fanHash = await bcrypt.hash(fanPassword, 10);
      await client.query(
        `INSERT INTO users (email, password_hash, name, role)
         VALUES ('fan@krikbuzz.live', $1, 'Demo Fan', 'fan')
         ON CONFLICT (email) DO NOTHING`,
        [fanHash]
      );
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => {});
    client.release();
  }
}

if (require.main === module) {
  runMigrations()
    .then(() => {
      console.log("[db] Migrations & seed complete.");
      process.exit(0);
    })
    .catch((err) => {
      console.error("[db] Migration failed:", err);
      process.exit(1);
    });
}
