import { Router } from "express";
import { z } from "zod";
import { ok, parse } from "../../core/http";
import type { AppContext } from "../../context";
import { createAccessGate, requestContext } from "../m01-identity/access-gate";

/** Design §8: POST /assistant/questions. Pharmacy scope comes from the session, never the body. */
const questionBody = z.object({
  question: z.string().trim().min(1).max(1000),
});

export function chatRouter(ctx: AppContext): Router {
  const r = Router();
  const gate = createAccessGate(ctx.identity);

  r.post("/assistant/questions", gate("USE_ASSISTANT"), async (req, res) => {
    ok(req, res, await ctx.chat.answer(requestContext(req), parse(questionBody, req.body)));
  });

  return r;
}
