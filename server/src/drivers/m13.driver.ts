// M13 Reporting and Audit: driver for AuditPort.record(event) -> void
import type { AuditEntry } from "../core/audit-port";
import { defineDriver, fixtures } from "./harness";

const sampleInput: AuditEntry = {
  context: fixtures.manager,
  action: "PRODUCT_UPDATED",
  entityType: "product",
  entityId: "prod-amox",
  before: { active: true },
  after: { active: false },
};

export default defineDriver("M13 Reporting and Audit", sampleInput, (ctx, input) => ctx.audit.record(input));
