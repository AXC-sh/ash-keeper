import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from './schema.js';
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

// cwd-relative, not import.meta.url: after `astro build` this module runs from dist/server/chunks.
const migrationsFolder = resolve('src/db/migrations');

export function makeDb(dbPath: string) {
  mkdirSync(resolve(dbPath, '..'), { recursive: true });
  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder });
  return db;
}

export type AppDb = ReturnType<typeof makeDb>;

export const db = makeDb(resolve(process.env.DATABASE_PATH ?? './data/ashkeeper.sqlite'));
