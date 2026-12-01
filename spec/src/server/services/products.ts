import { and, asc, eq, ilike, inArray } from "drizzle-orm";
import { products } from "../db/schema";
import { assertCan } from "../rbac";
import { DomainError, type ServiceContext } from "./context";

export interface ProductView {
  id: string;
  name: string;
  category: string;
  price: number;
  rating: number;
  specs: Record<string, string | number>;
}

export async function listProducts(ctx: ServiceContext, filters: { category?: string | null; q?: string | null } = {}) {
  assertCan(ctx.actor, "product:view");
  const conds = [];
  if (filters.category) conds.push(eq(products.category, filters.category));
  if (filters.q) conds.push(ilike(products.name, `%${filters.q.replace(/[%_]/g, "")}%`));
  return ctx.db
    .select()
    .from(products)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(asc(products.id)) as Promise<ProductView[]>;
}

export interface CompareMatrix {
  products: Array<Pick<ProductView, "id" | "name" | "category" | "price" | "rating">>;
  rows: Array<{ spec: string; values: Array<string | number | null>; best: number | null }>;
}

const LOWER_IS_BETTER = new Set(["price", "weight_kg", "weight_g"]);

/** Normalised spec matrix: union of spec keys, aligned per product, best value flagged. */
export async function compareProducts(ctx: ServiceContext, ids: string[]): Promise<CompareMatrix> {
  assertCan(ctx.actor, "product:view");
  if (ids.length < 2 || ids.length > 4) throw new DomainError("validation", "Compare 2 to 4 products.");
  const rows = (await ctx.db.select().from(products).where(inArray(products.id, ids))) as ProductView[];
  if (rows.length !== ids.length) {
    const missing = ids.filter((id) => !rows.some((r) => r.id === id));
    throw new DomainError("not_found", `Unknown product(s): ${missing.join(", ")}`);
  }
  const ordered = ids.map((id) => rows.find((r) => r.id === id)!);
  const keys = ["price", "rating", ...new Set(ordered.flatMap((p) => Object.keys(p.specs)))];
  return {
    products: ordered.map(({ id, name, category, price, rating }) => ({ id, name, category, price, rating })),
    rows: keys.map((spec) => {
      const values = ordered.map((p) => (spec === "price" ? p.price : spec === "rating" ? p.rating : (p.specs[spec] ?? null)));
      const nums = values.map((v) => (typeof v === "number" ? v : null));
      let best: number | null = null;
      if (nums.filter((n) => n !== null).length > 1 && new Set(nums).size > 1) {
        const target = LOWER_IS_BETTER.has(spec)
          ? Math.min(...nums.filter((n): n is number => n !== null))
          : Math.max(...nums.filter((n): n is number => n !== null));
        best = nums.indexOf(target);
      }
      return { spec, values, best };
    }),
  };
}
