import type { RequestContext } from "./request-context";

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      /** Set by the API access gate on protected routes (Design §3.2). */
      context?: RequestContext;
      /** Raw JSON body, kept for signature verification (M14 POS events). */
      rawBody?: string;
    }
  }
}

export {};
