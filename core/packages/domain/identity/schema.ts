import type { DatabaseSync } from "node:sqlite";

import { DEFAULT_DOMAIN_ID } from "../scope.ts";

export const DOMAIN_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS astronexus_session_domain (
  session_id TEXT PRIMARY KEY,
  domain_id TEXT NOT NULL,
  source TEXT NOT NULL,
  parent_session_id TEXT,
  schedule_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS astronexus_session_domain_domain
  ON astronexus_session_domain(domain_id);

CREATE TABLE IF NOT EXISTS astronexus_schedule_domain (
  schedule_id TEXT PRIMARY KEY,
  domain_id TEXT NOT NULL,
  actor_session_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS astronexus_schedule_domain_domain
  ON astronexus_schedule_domain(domain_id);

CREATE TABLE IF NOT EXISTS astronexus_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS astronexus_identity_domain (
  domain_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  description TEXT NOT NULL,
  tools_json TEXT NOT NULL,
  auto_memory INTEGER NOT NULL,
  archived INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

/** `astronexus_meta` key set once the domain layer first enabled itself. */
export const DOMAIN_ENABLED_AT_META_KEY = "domain_enabled_at";

/** Column inspection used by every store's guarded migration. */
export function tableColumns(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[];
  return new Set(rows.map((row) => String(row.name)));
}

/**
 * Add `domain_id TEXT NOT NULL DEFAULT 'default'` once, with a one-time backfill when the
 * deployment's configured default domain is not the built-in `default`.
 *
 * Existing rows are legacy data, so they belong to the configured default domain. The backfill
 * runs only on the exact first column add: after the column exists, a later config change never
 * moves rows again. The column default remains `default` for SQL-level compatibility; stores
 * always insert an explicit value.
 * @returns true when the column was added now.
 */
export function ensureDomainColumn(
  db: DatabaseSync,
  table: string,
  defaultDomainId: string = DEFAULT_DOMAIN_ID,
): boolean {
  if (tableColumns(db, table).has("domain_id")) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN domain_id TEXT NOT NULL DEFAULT 'default'`);
  if (defaultDomainId !== DEFAULT_DOMAIN_ID) {
    db.prepare(`UPDATE ${table} SET domain_id = ? WHERE domain_id = ?`).run(
      defaultDomainId,
      DEFAULT_DOMAIN_ID,
    );
  }
  return true;
}
