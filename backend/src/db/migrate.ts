import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { pool } from "./pool.js";
import { saveCompletedMatchHistory } from "../services/ballEngine.js";
import { computeMatchScorecard, type BallRecord } from "../services/scorecard.js";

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

    // Backfill recent completed cycles already present in balls so Recent Matches isn't empty on deploy
    const demoRes = await client.query<{
      title: string;
      team_a: string;
      team_b: string;
      cycle: number;
    }>(`SELECT title, team_a, team_b, cycle FROM matches WHERE id = 'demo'`);
    const demoRow = demoRes.rows[0];
    if (demoRow && demoRow.cycle > 1) {
      const prevCyclesRes = await client.query<{ cycle: number }>(
        `SELECT DISTINCT b.cycle
         FROM balls b
         WHERE b.match_id = 'demo' AND b.cycle < $1
           AND NOT EXISTS (
             SELECT 1 FROM match_history h WHERE h.match_id = 'demo' AND h.cycle = b.cycle
           )
         ORDER BY b.cycle DESC
         LIMIT 5`,
        [demoRow.cycle]
      );
      for (const { cycle } of prevCyclesRes.rows) {
        const ballsRes = await client.query<BallRecord>(
          `SELECT * FROM balls WHERE match_id = 'demo' AND cycle = $1 ORDER BY seq ASC`,
          [cycle]
        );
        const hasInn1 = ballsRes.rows.some((b) => b.innings === 1);
        const hasInn2 = ballsRes.rows.some((b) => b.innings === 2);
        if (hasInn1 && hasInn2) {
          const scorecard = computeMatchScorecard(ballsRes.rows, 2);
          await saveCompletedMatchHistory(client, {
            matchId: "demo",
            cycle,
            title: demoRow.title,
            teamA: demoRow.team_a,
            teamB: demoRow.team_b,
            scorecard,
          });
        }
      }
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
