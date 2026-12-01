// Neon PostgreSQL persistence adapter for Dhaoa (users, aliases, friendships, messages).
// Reads DATABASE_URL from process.env (Render) or local .env (gitignored).
// Falls back cleanly to local JSON files when DATABASE_URL is unset or `pg` is unavailable.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadLocalEnv() {
  if (process.env.DATABASE_URL) return;
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (!m || m[1].startsWith('#')) continue;
      let val = m[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[m[1]]) process.env[m[1]] = val;
    }
  } catch {}
}

export async function createDb(log = console.log) {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER);
  if (!isProd) loadLocalEnv();
  const url = process.env.DATABASE_URL;
  if (!url) {
    if (isProd) {
      throw new Error('DATABASE_URL is missing in production (NODE_ENV=production or RENDER).');
    }
    log('DB: DATABASE_URL not set, using local JSON fallback');
    return null;
  }
  let pg;
  try {
    pg = await import('pg');
  } catch (e) {
    if (isProd) {
      throw new Error(`pg package could not be loaded in production: ${e.message}`);
    }
    log('DB: pg package not installed, using local JSON fallback');
    return null;
  }
  const Pool = pg.default?.Pool || pg.Pool;
  const pool = new Pool({
    connectionString: url,
    ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
    max: 5,
  });

  try {
    await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      invisible BOOLEAN NOT NULL DEFAULT FALSE,
      last_seen BIGINT NOT NULL,
      reports JSONB NOT NULL DEFAULT '[]'::jsonb,
      google_sub TEXT UNIQUE
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT UNIQUE;
    CREATE TABLE IF NOT EXISTS aliases (
      old_id TEXT PRIMARY KEY,
      new_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS friendships (
      user_a TEXT NOT NULL,
      user_b TEXT NOT NULL,
      status TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      accepted_at BIGINT,
      PRIMARY KEY (user_a, user_b)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      from_id TEXT NOT NULL,
      to_id TEXT NOT NULL,
      body TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'text',
      room_code TEXT,
      created_at BIGINT NOT NULL,
      delivered_at BIGINT,
      read_at BIGINT,
      deleted BOOLEAN NOT NULL DEFAULT FALSE
    );
    CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages (from_id, to_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_messages_unread ON messages (to_id, read_at) WHERE NOT deleted;
  `);
  } catch (e) {
    await pool.end().catch(() => {});
    if (isProd) {
      throw new Error(`PostgreSQL connection/schema initialization failed: ${e.message}`);
    }
    log(`DB: PostgreSQL connection failed (${e.message}), using local JSON fallback`);
    return null;
  }

  return pool;
}
