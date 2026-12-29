import type { DatabaseSync } from "node:sqlite";
import { SCHEMA_SQL } from "./schema.js";

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  { version: 1, name: "initial_schema", sql: SCHEMA_SQL },
  {
    version: 2,
    name: "sqlite_vec_dish_index",
    sql: `
      CREATE TABLE IF NOT EXISTS dish_embedding_manifest (
        embedding_id INTEGER PRIMARY KEY AUTOINCREMENT,
        dish_id TEXT NOT NULL UNIQUE,
        content_hash TEXT NOT NULL,
        model TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (dish_id) REFERENCES dishes(id) ON DELETE CASCADE
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS dish_embedding_vectors
      USING vec0(embedding float[768] distance_metric=cosine);
    `,
  },
  {
    version: 3,
    name: "remove_legacy_dish_vectors",
    sql: `
      DROP TABLE IF EXISTS dish_embedding_vectors;
      DROP TABLE IF EXISTS dish_embedding_manifest;
    `,
  },
];

export function migrateDatabase(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);

  const current = db
    .prepare("SELECT MAX(version) AS version FROM schema_migrations")
    .get() as { version: number | null };
  const currentVersion = current.version ?? 0;
  const latestVersion = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

  if (currentVersion > latestVersion) {
    throw new Error(
      `Database schema version ${currentVersion} is newer than this server supports (latest ${latestVersion}).`
    );
  }

  for (const migration of MIGRATIONS) {
    if (migration.version <= currentVersion) continue;

    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(migration.sql);
      db.prepare(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)"
      ).run(migration.version, migration.name, new Date().toISOString());
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}
