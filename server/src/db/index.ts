import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.js';
import { SCHEMA_SQL } from './schema.js';

let dbInstance: DatabaseSync | null = null;

export function getDb(customPath?: string): DatabaseSync {
  if (dbInstance && !customPath) {
    return dbInstance;
  }

  const targetPath = customPath ?? config.databasePath;
  if (targetPath !== ':memory:') {
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new DatabaseSync(targetPath);
  db.exec(SCHEMA_SQL);
  applyMigrations(db);

  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

function applyMigrations(db: DatabaseSync): void {
  const cols = db.prepare('PRAGMA table_info(alert_deliveries)').all() as Array<{ name: string }>;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('provider')) {
    db.exec(`ALTER TABLE alert_deliveries ADD COLUMN provider TEXT NOT NULL DEFAULT 'local-queue'`);
  }
  if (!names.has('external_message_id')) {
    db.exec(`ALTER TABLE alert_deliveries ADD COLUMN external_message_id TEXT`);
  }
  if (!names.has('attempts')) {
    db.exec(`ALTER TABLE alert_deliveries ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`);
  }
  if (!names.has('read_at')) {
    db.exec(`ALTER TABLE alert_deliveries ADD COLUMN read_at TEXT`);
  }
  const sosCols = db.prepare('PRAGMA table_info(sos_alerts)').all() as Array<{ name: string }>;
  if (!sosCols.some((c) => c.name === 'voice_transcript')) {
    db.exec(`ALTER TABLE sos_alerts ADD COLUMN voice_transcript TEXT DEFAULT ''`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_deliveries_external ON alert_deliveries(external_message_id)`);
}

export function resetDbForTesting(db: DatabaseSync): void {
  dbInstance = db;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

export function runInTransaction<T>(fn: () => T, db: DatabaseSync = getDb()): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
