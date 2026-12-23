import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { pool } from "./pool.js";

export async function runMigrations(): Promise<void> {
  const schemaPath = path.resolve(__dirname, "schema.sql");
  const sql = fs.readFileSync(schemaPath, "utf8");
  await pool.query(sql);

  await pool.query(
    `INSERT INTO matches (id, title, team_a, team_b, status, current_innings, total_overs, next_seq, cycle)
     VALUES ('demo', 'India vs Australia — T20 Live Demo', 'IND', 'AUS', 'live', 1, 5, 0, 1)
     ON CONFLICT (id) DO NOTHING`
  );

  const adminHash = await bcrypt.hash("admin123", 10);
  await pool.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ('admin@krikbuzz.live', $1, 'Match Admin', 'admin')
     ON CONFLICT (email) DO NOTHING`,
    [adminHash]
  );

  const fanHash = await bcrypt.hash("fan123", 10);
  await pool.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ('fan@krikbuzz.live', $1, 'Demo Fan', 'fan')
     ON CONFLICT (email) DO NOTHING`,
    [fanHash]
  );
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
