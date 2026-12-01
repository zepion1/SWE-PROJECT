/**
 * M16 AI Chat Interface (F18; UC-15)
 * Subparts: IntentRouter, ReadOnlyToolGateway, Guardrail
 * Test Plan T16 · optional extension (E2), planned for Iteration 6
 *
 * GUARDRAILS:
 * - Read-only: may only call read methods of M08/M09, filtered to the context pharmacy.
 * - A request to change data ("order 20 units") is refused. It creates no order,
 *   no review request and no other change (Design M16, T16 C4).
 * - Medical or dosing questions are refused (SRS §1.2 out of scope).
 * - Answers cite the internal facts they used; missing data is stated, not invented.
 */
import { notImplemented } from "../../core/errors";
import type { RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";
import type { ReorderService } from "../m08-reorder/service";
import type { ForecastingService } from "../m09-forecasting/service";

export interface ChatAnswer {
  answer: string;
  citations: { type: "forecast" | "recommendation" | "inventory"; id: string }[];
  refused: boolean;
  disclaimer: string;
}

export class ChatService {
  constructor(
    private readonly infra: Infra,
    private readonly forecasting: ForecastingService,
    private readonly reorder: ReorderService,
  ) {}

  /** DDS: answer(question, context) -> Answer. */
  async answer(context: RequestContext, input: { question: string }): Promise<ChatAnswer> {
    throw notImplemented("M16 AI chat");
  }
}
