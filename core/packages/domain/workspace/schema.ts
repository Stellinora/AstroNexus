/**
 * Shared-SQLite schema for immutable big-workspace bindings.
 *
 * The tables live beside the identity-domain binding tables in `memory.db`; the
 * whole database is the backup unit. The definition files under the workspace
 * trust root remain the source of truth for roots and policy.
 */
export const WORKSPACE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS astronexus_session_workspace (
  session_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  source TEXT NOT NULL,
  parent_session_id TEXT,
  schedule_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS astronexus_session_workspace_ws
  ON astronexus_session_workspace(workspace_id);

CREATE TABLE IF NOT EXISTS astronexus_schedule_workspace (
  schedule_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  actor_session_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS astronexus_schedule_workspace_ws
  ON astronexus_schedule_workspace(workspace_id);

CREATE TABLE IF NOT EXISTS astronexus_workspace_legacy_map (
  domain_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS astronexus_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;
