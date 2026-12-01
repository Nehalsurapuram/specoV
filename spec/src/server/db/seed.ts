import "dotenv/config";
import { getDb } from "./client";
import { DEMO_PASSWORD, SEED_USERS, seed } from "./seed-data";

async function main() {
  const db = await getDb();
  await seed(db);
  console.log("Seeded. Password for every user: %s", DEMO_PASSWORD);
  for (const u of SEED_USERS) console.log(`  ${u.role.padEnd(16)} ${u.email}`);
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
