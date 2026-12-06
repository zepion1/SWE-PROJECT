/**
 * M02 Product Catalog (F4, F19, F22)
 * Subparts: ProductValidator, ProductRepository
 * Test Plan T02 · Iteration 1
 *
 * Rules: NDC is a non-empty unique STRING (leading zeros preserved, T02 C1);
 * duplicate NDC -> CONFLICT, missing dosage form -> VALIDATION_ERROR (T02 C2–C4);
 * schedule class is validated on save, never inferred from free text (DDS §5.2);
 * deactivation hides the product from normal listings (and from public search, M10).
 * Every write is audited in the same transaction (fail closed).
 */
import type { Page, ProductView, ScheduleClass } from "@pharma/shared";
import { errors } from "../../core/errors";
import { newId } from "../../core/ids";
import type { AuditPort } from "../../core/audit-port";
import { contextPharmacy, type RequestContext } from "../../core/request-context";
import type { Infra } from "../../context";
import { isUniqueViolation, writeTransaction } from "../../db/connection";
import { decodeCursor, encodeCursor, productSearchClause } from "../../core/pagination";

export interface ProductInput {
  ndc: string;
  brandName: string | null;
  genericName: string;
  strength: string;
  dosageForm: string;
  category: string;
  scheduleClass: ScheduleClass;
}

export type ProductPatch = Partial<ProductInput> & { active?: boolean };

export interface ProductQuery {
  q?: string;
  includeInactive: boolean;
  limit: number;
  cursor?: string;
}

interface ProductRow {
  id: string;
  ndc: string;
  brand_name: string | null;
  generic_name: string;
  strength: string;
  dosage_form: string;
  category: string;
  schedule_class: ScheduleClass;
  active: 0 | 1;
}

/** Patchable fields -> column names (a whitelist: nothing else can be updated). */
const PATCH_COLUMNS: Record<keyof ProductPatch, keyof ProductRow> = {
  ndc: "ndc",
  brandName: "brand_name",
  genericName: "generic_name",
  strength: "strength",
  dosageForm: "dosage_form",
  category: "category",
  scheduleClass: "schedule_class",
  active: "active",
};

export class CatalogService {
  constructor(
    private readonly infra: Infra,
    private readonly audit: AuditPort,
  ) {}

  /** Design M02: createProduct(dto) -> Product. The access gate has already checked MANAGE_PRODUCTS. */
  createProduct(context: RequestContext, input: ProductInput & { cashPriceCents?: number }): ProductView {
    const storeId = contextPharmacy(context);
    const { db, clock } = this.infra;
    const cashPriceCents = input.cashPriceCents ?? 0;
    if (!Number.isSafeInteger(cashPriceCents) || cashPriceCents < 0) throw errors.validation("Enter a nonnegative cash price");

    return writeTransaction(db, () => {
      const existing = db.prepare("SELECT * FROM products WHERE ndc = ?").get(input.ndc) as ProductRow | undefined;
      if (existing) {
        const product = toView(existing);
        const alreadyListed = db.prepare("SELECT 1 FROM store_products WHERE store_id = ? AND product_id = ?")
          .get(storeId, product.id);
        if (alreadyListed || !product.active || product.brandName !== input.brandName || product.genericName !== input.genericName
          || product.strength !== input.strength || product.dosageForm !== input.dosageForm
          || product.category !== input.category || product.scheduleClass !== input.scheduleClass) {
          throw errors.conflict(`A product with NDC ${input.ndc} already exists`);
        }
      }
      const id = existing?.id ?? newId();
      if (!existing) {
        const now = clock.now().toISOString();
        db.prepare(
          `INSERT INTO products
             (id, ndc, brand_name, generic_name, strength, dosage_form, category, schedule_class, active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        ).run(id, input.ndc, input.brandName, input.genericName, input.strength, input.dosageForm,
          input.category, input.scheduleClass, now, now);
      }
      db.prepare("INSERT INTO store_products (id, store_id, product_id, cash_price_cents) VALUES (?, ?, ?, ?)")
        .run(newId(), storeId, id, cashPriceCents);
      const product = this.getForPharmacy(context, id);
      this.audit.record({ context, action: existing ? "PRODUCT_LISTED" : "PRODUCT_CREATED", entityType: "product",
        entityId: id, after: { ...product, cashPriceCents } });
      return product;
    });
  }

  getForPharmacy(context: RequestContext, productId: string): ProductView {
    const row = this.infra.db.prepare(
      `SELECT p.*, p.active AND sp.active AS pharmacy_active
       FROM products p JOIN store_products sp ON sp.product_id = p.id
       WHERE sp.store_id = ? AND p.id = ?`,
    ).get(contextPharmacy(context), productId) as (ProductRow & { pharmacy_active: 0 | 1 }) | undefined;
    if (!row) throw errors.notFound("Product at this pharmacy");
    return toView({ ...row, active: row.pharmacy_active });
  }

  setPharmacyActive(context: RequestContext, productId: string, active: boolean): ProductView {
    const storeId = contextPharmacy(context);
    const { db } = this.infra;
    return writeTransaction(db, () => {
      const before = this.getForPharmacy(context, productId);
      if (active && !this.get(productId).active) throw errors.conflict("This product is inactive in the catalog");
      db.prepare("UPDATE store_products SET active = ? WHERE store_id = ? AND product_id = ?").run(active ? 1 : 0, storeId, productId);
      const after = this.getForPharmacy(context, productId);
      this.audit.record({ context, action: active ? "PHARMACY_PRODUCT_REACTIVATED" : "PHARMACY_PRODUCT_DEACTIVATED",
        entityType: "product", entityId: productId, before, after });
      return after;
    });
  }

  /** DDS: updateProduct(id, patch) -> Product. `active: false` deactivates, `active: true` reactivates. */
  updateProduct(context: RequestContext, productId: string, patch: ProductPatch): ProductView {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined) as [keyof ProductPatch, unknown][];
    if (entries.length === 0) throw errors.validation("Nothing to update");

    const { db, clock } = this.infra;
    const before = this.get(productId);
    const sets = entries.map(([key]) => `${PATCH_COLUMNS[key]} = ?`);
    const values = entries.map(([key, v]) => (key === "active" ? (v ? 1 : 0) : v)) as (string | number | null)[];

    let action = "PRODUCT_UPDATED";
    if (patch.active === false && before.active) action = "PRODUCT_DEACTIVATED";
    if (patch.active === true && !before.active) action = "PRODUCT_REACTIVATED";

    try {
      db.transaction(() => {
        db.prepare(`UPDATE products SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(
          ...values,
          clock.now().toISOString(),
          productId,
        );
        this.audit.record({
          context,
          storeId: null,
          action,
          entityType: "product",
          entityId: productId,
          before,
          after: this.get(productId),
        });
      })();
    } catch (err) {
      if (isUniqueViolation(err)) throw errors.conflict(`A product with NDC ${patch.ndc} already exists`);
      throw err;
    }
    return this.get(productId);
  }

  /** DDS: lookup(query) -> Products. Matches brand, generic or NDC (with or without hyphens). */
  lookup(query: ProductQuery): Page<ProductView> {
    const where: string[] = [];
    const params: string[] = [];
    if (!query.includeInactive) where.push("active = 1");

    const q = query.q?.trim();
    if (q) {
      const search = productSearchClause("products", q);
      where.push(search.clause);
      params.push(...search.params);
    }

    const offset = decodeCursor(query.cursor);
    const rows = this.infra.db
      .prepare(
        `SELECT * FROM products
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY generic_name COLLATE NOCASE, strength, brand_name IS NOT NULL, brand_name, id
         LIMIT ? OFFSET ?`,
      )
      .all(...params, query.limit + 1, offset) as ProductRow[];

    const hasMore = rows.length > query.limit;
    return {
      items: rows.slice(0, query.limit).map(toView),
      nextCursor: hasMore ? encodeCursor(offset + query.limit) : null,
    };
  }

  /** Product by id, including inactive ones. */
  get(productId: string): ProductView {
    const row = this.infra.db.prepare("SELECT * FROM products WHERE id = ?").get(productId) as ProductRow | undefined;
    if (!row) throw errors.notFound("Product");
    return toView(row);
  }
}

function toView(row: ProductRow): ProductView {
  return {
    id: row.id,
    ndc: row.ndc,
    brandName: row.brand_name,
    genericName: row.generic_name,
    strength: row.strength,
    dosageForm: row.dosage_form,
    category: row.category,
    scheduleClass: row.schedule_class,
    active: row.active === 1,
  };
}

