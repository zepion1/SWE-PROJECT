import { Agent, get } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { createApp } from "../src/app";
import { createContext } from "../src/context";
import { openDatabase } from "../src/db/connection";
import { runMigrations } from "../src/db/migrate";

const db = openDatabase(":memory:");
runMigrations(db);
db.exec(`
  WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<100)
  INSERT INTO stores (id, name, address, postal_code, timezone)
  SELECT 'PH-' || x, 'Pharmacy ' || x, 'Fixture address', '07043', 'America/New_York' FROM n;
  WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<20000)
  INSERT INTO products (id, ndc, brand_name, generic_name, strength, dosage_form, category)
  SELECT 'P-' || x, printf('%011d',x), printf('Brand-%05d',x), printf('Generic-%05d',x), '10 mg', 'Tablet', 'Fixture' FROM n;
  INSERT INTO store_products (id, store_id, product_id, cash_price_cents)
  SELECT s.id || ':' || p.id, s.id, p.id, 1250 FROM stores s CROSS JOIN products p;
`);

const app = createApp(createContext({ db }));
// Only this loopback-only harness trusts its simulated clients' IPs.
app.set("trust proxy", "loopback");
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address !== "string");
const agent = new Agent({ keepAlive: true, maxSockets: 64 });
const endpoint = `http://127.0.0.1:${address.port}/api/v1/public/search`;

async function search(index: number, visitor: number): Promise<number> {
  const id = index % 20_000 + 1;
  const padded = String(id).padStart(5, "0");
  const q = [`Brand-${padded}`, `Generic-${padded}`, String(id).padStart(11, "0")][index % 3]!;
  const began = performance.now();
  const data = await new Promise<{ productId: string; availability: string }[]>((resolve, reject) => {
    const req = get(`${endpoint}?q=${q}`, {
      agent,
      headers: { "X-Forwarded-For": `198.18.${Math.floor(visitor / 256)}.${visitor % 256}` },
    }, response => {
      response.setEncoding("utf8");
      let body = "";
      response.on("data", chunk => { body += chunk; });
      response.on("error", reject);
      response.on("end", () => {
        try {
          assert.equal(response.statusCode, 200);
          resolve(JSON.parse(body).data);
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on("error", reject);
    req.setTimeout(60_000, () => req.destroy(new Error("Timed out waiting for search")));
  });
  assert.deepEqual(data.map(item => [item.productId, item.availability]), [[`P-${id}`, "Out of Stock"]]);
  return performance.now() - began;
}

try {
  let maxSearchMs = 0;
  for (let i = 0; i < 100; i++) maxSearchMs = Math.max(maxSearchMs, await search(i * 199, 0));
  console.log(`100 searches, max ${maxSearchMs.toFixed(1)} ms`);
  assert(maxSearchMs < 2000, "Every representative search must finish within 2 seconds");
  const begin = performance.now();
  let requests = 0;
  let errors = 0;
  let maxConcurrentMs = 0;
  for (let round = 0; performance.now() - begin < 300_000; round++) {
    const started = performance.now();
    const results = await Promise.allSettled(Array.from({ length: 1000 }, (_, index) => search(round * 1000 + index, index + 1)));
    requests += results.length;
    for (const result of results) {
      if (result.status === "rejected") {
        if (errors === 0) console.error(result.reason);
        errors++;
      } else {
        maxConcurrentMs = Math.max(maxConcurrentMs, result.value);
      }
    }
    console.log(`Round ${round + 1}: ${requests} requests, ${errors} errors, max ${maxConcurrentMs.toFixed(1)} ms`);
    await delay(Math.max(0, 30_000 - (performance.now() - started)));
  }
  console.log(JSON.stringify({ pharmacies: 100, productsPerPharmacy: 20_000, sessions: 1000,
    durationMs: Math.round(performance.now() - begin), requests, errors, maxSearchMs, maxConcurrentMs }));
  assert.equal(errors, 0);
} finally {
  agent.destroy();
  server.close();
  db.close();
}
