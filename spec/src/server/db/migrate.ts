/**
 * Applies ./drizzle migrations.
 * - Neon: uses DATABASE_URL_UNPOOLED (direct connection) if present, else DATABASE_URL.
 * - Local: embedded PGlite at PGLITE_DIR (default ./.data/pglite).
 */
import "dotenv/config";
import { mkdirSync } from "node:fs";

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
  if (url) {
    const [{ Pool, neonConfig }, { drizzle }, { migrate }, ws] = await Promise.all([
      import("@neondatabase/serverless"),
      import("drizzle-orm/neon-serverless"),
      import("drizzle-orm/neon-serverless/migrator"),
      import("ws"),
    ]);
    neonConfig.webSocketConstructor = ws.default;
    const pool = new Pool({ connectionString: url });
    await migrate(drizzle({ client: pool }), { migrationsFolder: "./drizzle" });
    await pool.end();
  } else {
    const dir = process.env.PGLITE_DIR ?? "./.data/pglite";
    mkdirSync(dir, { recursive: true });
    const [{ PGlite }, { drizzle }, { migrate }] = await Promise.all([
      import("@electric-sql/pglite"),
      import("drizzle-orm/pglite"),
      import("drizzle-orm/pglite/migrator"),
    ]);
    const client = new PGlite(dir);
    await migrate(drizzle({ client }), { migrationsFolder: "./drizzle" });
    await client.close();
  }
  console.log("migrations applied");
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
