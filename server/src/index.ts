import { API_PREFIX } from "@pharma/shared";
import { createAdapters } from "./adapters/stubs";
import { createApp } from "./app";
import { loadConfig } from "./config";
import { createContext } from "./context";
import { openDatabase } from "./db/connection";
import { runMigrations } from "./db/migrate";

const config = loadConfig();
const db = openDatabase(config.databasePath);
const applied = runMigrations(db);
if (applied.length) console.log(`Applied migrations: ${applied.join(", ")}`);

const context = createContext({ db, adapters: createAdapters(config) });
const app = createApp(context);

const lastAlertDate = new Map<string, string>();
function publishExpirationAlerts() {
  const stores = db.prepare("SELECT id FROM stores WHERE active = 1").all() as { id: string }[];
  for (const { id } of stores) {
    try {
      const date = context.expiration.todayForStore(id);
      if (lastAlertDate.get(id) === date) continue;
      context.expiration.runDailyAlerts(id, date);
      lastAlertDate.set(id, date);
    } catch (error) {
      console.error(`Expiration alert job failed for ${id}`, error);
    }
  }
}

publishExpirationAlerts();
const alertTimer = setInterval(publishExpirationAlerts, 60_000);
alertTimer.unref();
const server = app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}${API_PREFIX} (${config.nodeEnv}, MFA: ${config.mfaMode})`);
  console.log(`Database: ${config.databasePath}`);
});

function shutdown() {
  clearInterval(alertTimer);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
