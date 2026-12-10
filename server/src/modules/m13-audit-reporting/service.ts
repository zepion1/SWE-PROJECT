/**
 * M13 Reporting and Audit (F3, F25; Test Plan T13, D16)
 * Subparts: AuditWriter (implements the Audit Port), ReportQueries, ExportSerializer
 *
 * Command modules call `record` through the injected AuditPort INSIDE their own
 * db.transaction(...). If the audit insert throws, the command's transaction rolls
 * back and nothing is committed (fail closed, D16).
 */
import type { AuditEventView } from "@pharma/shared";
import type { AuditEntry, AuditPort } from "../../core/audit-port";
import { errors } from "../../core/errors";
import { newId } from "../../core/ids";
import { contextPharmacy, type RequestContext } from "../../core/request-context";
import { reportRows } from "./reports";
import type { Infra } from "../../context";

export const REPORT_TYPES = ["INVENTORY_VALUE", "STOCK_MOVEMENT", "EXPIRATION_LOSS", "FORECAST_ACCURACY"] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export interface AuditQuery {
  storeId?: string;
  entityType?: string;
  entityId?: string;
  /** Inclusive start date (YYYY-MM-DD, UTC). */
  from?: string;
  /** Inclusive end date (YYYY-MM-DD, UTC). */
  to?: string;
  limit: number;
}

interface AuditRow {
  id: string;
  actor_type: "USER" | "SERVICE";
  actor_id: string;
  store_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  before_json: string | null;
  after_json: string | null;
  at: string;
}

/** Keys that must never reach the audit trail, whatever the caller passes. */
const SENSITIVE_KEY = /password|secret|token|otp|code_?hash/i;

/** Defensive redaction: drop sensitive keys at any depth before serializing. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !SENSITIVE_KEY.test(key))
        .map(([key, v]) => [key, redact(v)]),
    );
  }
  return value;
}

export class AuditService implements AuditPort {
  constructor(private readonly infra: Infra) {}

  /** Design M13: AuditPort.record(event) -> void. Append-only (triggers reject UPDATE and DELETE). */
  record(entry: AuditEntry): void {
    const { context } = entry;
    this.infra.db
      .prepare(
        `INSERT INTO audit_events
           (id, actor_type, actor_id, store_id, action, entity_type, entity_id, before_json, after_json, request_id, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newId(),
        context.actorType,
        context.actorId,
        entry.storeId === undefined ? context.pharmacyId : entry.storeId,
        entry.action,
        entry.entityType,
        entry.entityId,
        entry.before === undefined ? null : JSON.stringify(redact(entry.before)),
        entry.after === undefined ? null : JSON.stringify(redact(entry.after)),
        context.correlationId,
        this.infra.clock.now().toISOString(),
      );
  }

  /** The System Administrator reviews audit logs (SRS Table 2.1.1). Newest first. */
  list(_context: RequestContext, query: AuditQuery): AuditEventView[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.storeId) {
      where.push("store_id = ?");
      params.push(query.storeId);
    }
    if (query.entityType) {
      where.push("entity_type = ?");
      params.push(query.entityType);
    }
    if (query.entityId) {
      where.push("entity_id = ?");
      params.push(query.entityId);
    }
    if (query.from) {
      where.push("at >= ?");
      params.push(`${query.from}T00:00:00.000Z`);
    }
    if (query.to) {
      where.push("at <= ?");
      params.push(`${query.to}T23:59:59.999Z`);
    }

    const rows = this.infra.db
      .prepare(
        `SELECT id, actor_type, actor_id, store_id, action, entity_type, entity_id, before_json, after_json, at
         FROM audit_events
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(...params, query.limit) as AuditRow[];

    return rows.map((r) => ({
      id: r.id,
      actorType: r.actor_type,
      actorId: r.actor_id,
      storeId: r.store_id,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      before: r.before_json === null ? null : JSON.parse(r.before_json),
      after: r.after_json === null ? null : JSON.parse(r.after_json),
      at: r.at,
    }));
  }

  /** Design M13: exportReport(context, type, period) -> File. CSV for the context's pharmacy (T13). */
  exportReport(context: RequestContext, input: { type: ReportType; from: string; to: string }): string {
    if (input.from > input.to) throw errors.validation("The start date must not be after the end date");
    const rows = reportRows(this.infra, contextPharmacy(context), input.type, input.from, input.to);
    return rows.map(row => row.map(escapeCsvCell).join(",")).join("\r\n") + "\r\n";
  }
}

/**
 * Neutralize spreadsheet formula injection: prefix cells that start with
 * = + - @ (or tab / carriage return) with a single quote, and quote as needed (T13 C5).
 */
export function escapeCsvCell(value: unknown): string {
  let cell = String(value ?? "");
  if (typeof value === "string" && /^(?:[\t\r\n]|\s*[=+@-])/.test(cell)) cell = "'" + cell;
  return /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
}
