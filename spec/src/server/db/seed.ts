import "dotenv/config";
import { getDb } from "./client";
import { DEMO_PASSWORD, SEED_USERS, seed, seedInjectionRequest } from "./seed-data";

async function main() {
  const db = await getDb();
  await seed(db);
  await seedInjectionRequest(db);
  console.log("Seeded users (password: %s):", DEMO_PASSWORD);
  for (const u of SEED_USERS) console.log(`  ${u.role.padEnd(8)} ${u.email}`);
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
