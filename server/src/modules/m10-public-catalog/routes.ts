import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../core/errors";
import { ok, parse } from "../../core/http";
import type { AppContext } from "../../context";

/** Bound search inputs and requests per client. */
const searchQuery = z.object({
  q: z.string().trim().min(1, "Enter a medication name or NDC").max(100),
  storeId: z.string().optional(),
});

export function publicCatalogRouter(ctx: AppContext): Router {
  const r = Router();
  const windowMs = 60_000;
  const requests = new Map<string, number>();
  let resetAt = 0;

  // Public: no account required (F2).
  r.get("/public/search", (req, res) => {
    const now = ctx.clock.now().getTime();
    if (now >= resetAt) {
      requests.clear();
      resetAt = now + windowMs;
    }
    const ip = req.ip ?? "unknown";
    const count = requests.get(ip) ?? 0;
    if (count >= 120 || (count === 0 && requests.size >= 10_000)) {
      res.set("Retry-After", String(Math.ceil((resetAt - now) / 1000)));
      throw new AppError("RATE_LIMITED", "Too many searches. Try again in a minute.");
    }
    requests.set(ip, count + 1);
    ok(req, res, ctx.publicCatalog.searchProducts(parse(searchQuery, req.query)));
  });

  return r;
}
