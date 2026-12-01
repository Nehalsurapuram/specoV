import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";
import * as schema from "./schema";

export type Schema = typeof schema;
/** A Drizzle handle: either the root db or a transaction (PgTransaction extends PgDatabase). */
export type Db = PgDatabase<PgQueryResultHKT, Schema>;
export type Tx = PgTransaction<PgQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;

type Holder = { db?: Promise<Db>; override?: Db };
const g = globalThis as typeof globalThis & { __webintentos_db?: Holder };
const holder: Holder = (g.__webintentos_db ??= {});

/**
 * Neon (WebSocket Pool, supports interactive transactions) when DATABASE_URL is set,
 * otherwise an embedded PGlite database stored in ./.data/pglite.
 */
async function createDb(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const [{ Pool, neonConfig }, { drizzle }, ws] = await Promise.all([
      import("@neondatabase/serverless"),
      import("drizzle-orm/neon-serverless"),
      import("ws"),
    ]);
    neonConfig.webSocketConstructor = ws.default;
    const pool = new Pool({ connectionString: url });
    return drizzle({ client: pool, schema }) as unknown as Db;
  }
  const [{ PGlite }, { drizzle }] = await Promise.all([
    import("@electric-sql/pglite"),
    import("drizzle-orm/pglite"),
  ]);
  const dir = process.env.PGLITE_DIR ?? "./.data/pglite";
  const client = new PGlite(dir);
  return drizzle({ client, schema }) as unknown as Db;
}

export async function getDb(): Promise<Db> {
  if (holder.override) return holder.override;
  holder.db ??= createDb();
  return holder.db;
}

/** Tests inject an in-memory database. */
export function setDbForTesting(db: Db | undefined): void {
  holder.override = db;
}
