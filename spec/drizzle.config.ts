import "dotenv/config";
import { defineConfig } from "drizzle-kit";

// Migrations should use Neon's DIRECT (unpooled) connection string.
const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

export default defineConfig({
  schema: "./src/server/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  ...(url ? { dbCredentials: { url } } : {}),
});
