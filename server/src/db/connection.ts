import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export type Db = Database.Database;

/** True when a statement failed on a UNIQUE or PRIMARY KEY constraint (map to CONFLICT). */
export function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT_PRIMARYKEY";
}

/**
 * Run `fn` in a write transaction: BEGIN IMMEDIATE at top level, so competing writers
 * are serialized before they read; a savepoint when already inside a transaction
 * (e.g. M04 joining M05's approval).
 */
export function writeTransaction<T>(db: Db, fn: () => T): T {
  return db.inTransaction ? db.transaction(fn)() : db.transaction(fn).immediate();
}

/**
 * Open the SQLite database with the pragmas the design relies on:
 * - foreign_keys: enforce relationships (off by default in SQLite)
 * - WAL: readers don't block the single writer (file databases only)
 * - busy_timeout: wait briefly instead of failing on a locked database
 */
export function openDatabase(databasePath: string): Db {
  if (databasePath !== ":memory:") {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  }
  const db = new Database(databasePath);
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  if (databasePath !== ":memory:") db.pragma("journal_mode = WAL");
  return db;
}
