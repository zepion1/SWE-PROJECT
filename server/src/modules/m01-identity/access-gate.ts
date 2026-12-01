/**
 * API access gate (Design §3.2, §8; Test Plan D18). Every protected route goes
 * through it before its module is called:
 *   1. validate the session token                    -> 401 UNAUTHENTICATED
 *   2. check the role permits the route's permission -> 403 FORBIDDEN
 *   3. check the route's pharmacy is the session's   -> 403 FORBIDDEN
 *   4. attach the immutable RequestContext to the request
 * A failed check means the module is never called.
 */
import type { Request, RequestHandler } from "express";
import { errors } from "../../core/errors";
import type { RequestContext } from "../../core/request-context";
import { authorize, type Permission } from "./rbac";
import type { IdentityService } from "./service";

export interface GateOptions {
  /** Name of the route parameter that holds a pharmacy ID, e.g. "storeId". */
  pharmacyParam?: string;
}

export function bearerToken(req: Request): string | null {
  const header = req.header("authorization");
  return header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : null;
}

/** Build the gate for a router: `const gate = createAccessGate(ctx.identity)`. */
export function createAccessGate(identity: IdentityService) {
  /**
   * @param permission a Design §9.1 permission, or "SIGNED_IN" for routes any staff
   *                   member may call about themselves (e.g. /auth/me).
   */
  return function gate(permission: Permission | "SIGNED_IN", options: GateOptions = {}): RequestHandler {
    return (req, _res, next) => {
      const token = bearerToken(req);
      const context = token ? identity.validateSession(token, req.requestId) : null;
      if (!context) return next(errors.unauthenticated());

      if (permission !== "SIGNED_IN") {
        const raw = options.pharmacyParam ? req.params[options.pharmacyParam] : undefined;
        const routePharmacy = typeof raw === "string" ? raw : null;
        if (!authorize(context, permission, routePharmacy).allowed) return next(errors.forbidden());
      }

      req.context = context;
      next();
    };
  };
}

/** The verified context of a gated route. */
export function requestContext(req: Request): RequestContext {
  if (!req.context) throw new Error("requestContext() used on a route without the access gate");
  return req.context;
}
