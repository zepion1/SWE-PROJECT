import type { RequestContext } from "./request-context";

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      /** Set by the API access gate on protected routes (Design §3.2). */
      context?: RequestContext;
    }
  }
}

export {};
