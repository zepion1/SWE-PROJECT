/**
 * RequestContext (Design §3.2, §4.1): the immutable identity of the caller for one
 * request. The API access gate builds it for staff after validating the session and
 * route permission. Background jobs and authenticated integrations use a named
 * service context. Modules receive a context and never call M01 themselves.
 */
import type { Role } from "@pharma/shared";
import { errors } from "./errors";

/** AUTH records sign-in attempts made before anyone is authenticated. */
export type ServiceName = "WORKER" | "POS_ADAPTER" | "AUTH";

export type RequestContext = Readonly<
  | {
      actorType: "USER";
      actorId: string;
      role: Role;
      /** The session's pharmacy; null only for a System Administrator. */
      pharmacyId: string | null;
      correlationId: string;
    }
  | {
      actorType: "SERVICE";
      actorId: ServiceName;
      role: null;
      pharmacyId: string | null;
      correlationId: string;
    }
>;

export function userContext(input: {
  userId: string;
  role: Role;
  pharmacyId: string | null;
  correlationId: string;
}): RequestContext {
  return Object.freeze({
    actorType: "USER",
    actorId: input.userId,
    role: input.role,
    pharmacyId: input.pharmacyId,
    correlationId: input.correlationId,
  });
}

export function serviceContext(name: ServiceName, correlationId: string, pharmacyId: string | null = null): RequestContext {
  return Object.freeze({ actorType: "SERVICE", actorId: name, role: null, pharmacyId, correlationId });
}

/**
 * The pharmacy a pharmacy-owned query must be filtered by. Modules never trust a
 * pharmacy ID from the request body or query string; they use this instead.
 */
export function contextPharmacy(context: RequestContext): string {
  if (context.pharmacyId === null) throw errors.forbidden("This operation needs a pharmacy-scoped session");
  return context.pharmacyId;
}
