/**
 * Database CLI.
 *   npm run db:migrate             apply pending migrations
 *   npm run db:backup -- /path/to/new.sqlite
 *   npm run db:seed                apply migrations, then load synthetic demo data
 */
import { backupDatabase } from "./backup";
import { existsSync } from "node:fs";
import { loadConfig } from "../config";
import { openDatabase } from "./connection";
import { runMigrations } from "./migrate";
import { seedDemoData } from "./seed";

const [command, destination] = process.argv.slice(2);
const config = loadConfig();
if (command === "backup" && (!destination || config.databasePath === ":memory:" || !existsSync(config.databasePath))) {
  throw new Error("Backup needs an existing database and a new destination path");
}
const db = openDatabase(config.databasePath);

try {
  if (command === "backup" && destination) {
    await backupDatabase(db, destination);
    console.log(`Backup written to ${destination}`);
  } else {
    const applied = runMigrations(db);
    console.log(applied.length ? `Applied migrations: ${applied.join(", ")}` : "Schema is up to date.");

    if (command === "seed") {
      seedDemoData(db);
      console.log(`Seeded synthetic demo data into ${config.databasePath}`);
    } else if (command !== "migrate") {
      console.error(`Unknown command "${command}". Use "migrate", "seed", or "backup".`);
      process.exitCode = 1;
    }
  }
} finally {
  db.close();
}
