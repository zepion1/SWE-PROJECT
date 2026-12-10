import { Router, type Request } from "express";
import { z } from "zod";
import { ok, param, parse } from "../../core/http";
import type { AppContext } from "../../context";

const email = z.string().trim().max(254).pipe(z.email());
const credentials = z.object({ email, password: z.string().min(12).max(128) });
const verification = z.object({ email, code: z.string().trim().regex(/^(?:[A-Za-z0-9_-]{43}|[0-9]{6})$/) });
const subscribeBody = z.object({ storeProductId: z.string().min(1) });

function token(req: Request): string {
  return req.get("X-Customer-Session") ?? "";
}

export function customersRouter(ctx: AppContext): Router {
  const r = Router();
  const me = (req: Request) => ctx.customers.session(token(req));

  r.post("/customers/register", async (req, res) => {
    ok(req, res, await ctx.customers.registerCustomer(parse(credentials, req.body)), 201);
  });

  r.post("/customers/verify", (req, res) => {
    const { email, code } = parse(verification, req.body);
    ok(req, res, ctx.customers.verify(email, code));
  });

  r.post("/customers/login", (req, res) => {
    const { email, password } = parse(credentials, req.body);
    res.set("Cache-Control", "no-store");
    ok(req, res, ctx.customers.signIn(email, password));
  });

  r.get("/customers/me", (req, res) => {
    res.set("Cache-Control", "no-store");
    ok(req, res, me(req));
  });

  r.post("/customers/logout", (req, res) => {
    ctx.customers.signOut(token(req));
    ok(req, res, {});
  });

  r.get("/public/products/:productId/notice-pharmacies", (req, res) => {
    ok(req, res, ctx.customers.options(param(req, "productId")));
  });

  r.get("/subscriptions", (req, res) => {
    res.set("Cache-Control", "no-store");
    ok(req, res, ctx.customers.list(me(req).id));
  });

  r.post("/subscriptions", (req, res) => {
    const customer = me(req);
    const { storeProductId } = parse(subscribeBody, req.body);
    ok(req, res, ctx.customers.subscribe(customer.id, storeProductId), 201);
  });

  r.delete("/subscriptions/:id", (req, res) => {
    ok(req, res, ctx.customers.unsubscribe(me(req).id, param(req, "id")));
  });

  return r;
}
