import "dotenv/config";
import { spawnSync } from "node:child_process";
import pg from "pg";

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to reset database when NODE_ENV=production.");
  process.exit(1);
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}

// Prisma only resets the default schema from DATABASE_URL (public),
// leaving custom schemas like `gateway` intact. Drop it first so
// migrations creating objects in `gateway` succeed on re-apply.
const client = new pg.Client({ connectionString });
try {
  await client.connect();
  await client.query("DROP SCHEMA IF EXISTS gateway CASCADE");
} finally {
  await client.end().catch(() => {});
}

const args = ["exec", "prisma", "migrate", "reset", ...process.argv.slice(2)];
const result = spawnSync("pnpm", args, {
  stdio: "inherit",
  env: process.env,
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 1);
