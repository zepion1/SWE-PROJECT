import { Router } from "express";
import { z } from "zod";
import { ROLES } from "@pharma/shared";
import { ok, param, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { bearerToken, createAccessGate, requestContext } from "./access-gate";

/** UC-02 step 1. Every field is required; a missing one is VALIDATION_ERROR. */
const loginBody = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(200),
});

/** UC-02 step 3. */
const verifyBody = z.object({
  challengeId: z.string().min(1).max(64),
  code: z.string().regex(/^\d{6}$/, "The one-time code is 6 digits"),
});

/** UC-03: name, unique username, email, role and pharmacy. */
const createUserBody = z.object({
  username: z.string().trim().min(1).max(32),
  email: z.string().trim().email(),
  displayName: z.string().trim().min(1).max(100),
  password: z.string().min(12, "Password must be at least 12 characters").max(200),
  role: z.enum(ROLES),
  pharmacyId: z.string().min(1).nullable(),
});

export function identityRouter(ctx: AppContext): Router {
  const r = Router();
  const gate = createAccessGate(ctx.identity);

  r.post("/auth/login", async (req, res) => {
    ok(req, res, await ctx.identity.beginSignIn(parse(loginBody, req.body), req.requestId));
  });

  r.post("/auth/verify", (req, res) => {
    ok(req, res, ctx.identity.verifyCode(parse(verifyBody, req.body), req.requestId));
  });

  r.post("/auth/logout", gate("SIGNED_IN"), (req, res) => {
    ctx.identity.logout(requestContext(req), bearerToken(req) ?? "");
    ok(req, res, { loggedOut: true });
  });

  r.get("/auth/me", gate("SIGNED_IN"), (req, res) => {
    ok(req, res, ctx.identity.me(requestContext(req)));
  });

  r.get("/stores", gate("SIGNED_IN"), (req, res) => {
    ok(req, res, ctx.identity.listStores(requestContext(req)));
  });

  r.get("/admin/users", gate("MANAGE_USERS"), (req, res) => {
    ok(req, res, ctx.identity.listStaffUsers(requestContext(req)));
  });

  r.post("/admin/users", gate("MANAGE_USERS"), (req, res) => {
    ok(req, res, ctx.identity.createStaffUser(requestContext(req), parse(createUserBody, req.body)), 201);
  });

  r.post("/admin/users/:id/unlock", gate("MANAGE_USERS"), (req, res) => {
    ok(req, res, ctx.identity.unlockUser(requestContext(req), param(req, "id")));
  });

  return r;
}
