import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { API_PREFIX } from "@pharma/shared";
import { createAdapters } from "./adapters/stubs";
import { createApp } from "./app";
import { loadConfig } from "./config";
import { createContext } from "./context";
import { openDatabase } from "./db/connection";
import { runMigrations } from "./db/migrate";

const config = loadConfig();
const clientDirectory = process.argv.includes("--serve-client")
  ? fileURLToPath(new URL("../../client/dist/", import.meta.url))
  : undefined;
if (clientDirectory && !existsSync(new URL("../../client/dist/index.html", import.meta.url))) {
  throw new Error("Build the frontend with npm run build before running npm start");
}
const db = openDatabase(config.databasePath);
const applied = runMigrations(db);
if (applied.length) console.log(`Applied migrations: ${applied.join(", ")}`);

const context = createContext({ db, adapters: createAdapters(config) });
const app = createApp(context, clientDirectory);

const lastAlertDate = new Map<string, string>();
function publishDailyAlerts() {
  const stores = db.prepare("SELECT id FROM stores WHERE active = 1").all() as { id: string }[];
  for (const { id } of stores) {
    try {
      const date = context.expiration.todayForStore(id);
      if (lastAlertDate.get(id) === date) continue;
      try {
        context.reorder.evaluateStore(id);
      } catch (error) {
        console.error(`Reorder evaluation failed for ${id}`, error);
      }
      context.dashboard.runDailyAlerts(id, date);
      lastAlertDate.set(id, date);
    } catch (error) {
      console.error(`Daily alert job failed for ${id}`, error);
    }
  }
}

publishDailyAlerts();
const alertTimer = setInterval(publishDailyAlerts, 60_000);
alertTimer.unref();
let noticeRun: Promise<unknown> | undefined;
function sendStockNotices() {
  noticeRun ??= context.customers.sendBackInStock()
    .catch(error => console.error("Stock notice job failed", error))
    .finally(() => { noticeRun = undefined; });
}
sendStockNotices();
const noticeTimer = setInterval(sendStockNotices, 30_000);
noticeTimer.unref();
const server = app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}${API_PREFIX} (${config.nodeEnv}, MFA: ${config.mfaMode})`);
  console.log(`Database: ${config.databasePath}`);
});

function shutdown() {
  clearInterval(alertTimer);
  clearInterval(noticeTimer);
  server.close(async () => {
    await noticeRun;
    db.close();
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
