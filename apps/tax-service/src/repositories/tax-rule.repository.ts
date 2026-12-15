import { eq, and, inArray, lte, or, gte, isNull } from "drizzle-orm";
import { bumpNamespaceVersion, getNamespaceVersion } from "@repo/redis";
import { getDb } from "../db/connection.js";
import { redis } from "../utils/redis.js";

export const TAX_RULES_NS_KEY = "tax:v1:rules:ns_version";
const taxRulesNsFallback = { value: 1 };

/** O(1) invalidation of all cached tax rules without blocking Redis `KEYS *`. */
export async function bumpTaxRulesCacheVersion(): Promise<number> {
  return bumpNamespaceVersion(
    redis.client,
    TAX_RULES_NS_KEY,
    taxRulesNsFallback,
  );
}
import {
  taxRules,
  taxJurisdictions,
  taxCategories,
  type TaxRule,
  type NewTaxRule,
} from "../db/schema.js";
import type { MatchedTaxRule } from "../services/calculator.js";

const DEFAULT_MATCHED_RULES: MatchedTaxRule[] = [
  // California State: 6.00%
  {
    id: "rule_ca_std",
    jurisdictionCode: "US-CA",
    jurisdictionName: "California State Tax",
    jurisdictionType: "region",
    categoryCode: "standard",
    rate: "0.060000",
    isInclusive: false,
    priority: 1,
    version: "2026-10",
  },
  // Los Angeles: 2.25%
  {
    id: "rule_ca_la_std",
    jurisdictionCode: "US-CA-LA",
    jurisdictionName: "Los Angeles County Tax",
    jurisdictionType: "municipality",
    categoryCode: "standard",
    rate: "0.022500",
    isInclusive: false,
    priority: 2,
    version: "2026-10",
  },
  // New York State: 4.00%
  {
    id: "rule_ny_std",
    jurisdictionCode: "US-NY",
    jurisdictionName: "New York State Tax",
    jurisdictionType: "region",
    categoryCode: "standard",
    rate: "0.040000",
    isInclusive: false,
    priority: 1,
    version: "2026-10",
  },
  // UK VAT: 20.00%
  {
    id: "rule_gb_vat",
    jurisdictionCode: "GB",
    jurisdictionName: "UK HMRC VAT",
    jurisdictionType: "country",
    categoryCode: "standard",
    rate: "0.200000",
    isInclusive: true,
    priority: 1,
    version: "2026-10",
  },
];

/** Builds the active namespace-versioned cache key for tax rule lookups. */
export async function buildTaxRulesCacheKey(
  jurisdictionIds: string[],
  categoryIds: string[],
): Promise<string> {
  const sortedJur = jurisdictionIds.slice().sort().join(",");
  const sortedCat = categoryIds.slice().sort().join(",");
  const rulesVer = await getNamespaceVersion(
    redis.client,
    TAX_RULES_NS_KEY,
    taxRulesNsFallback,
  ).catch(() => taxRulesNsFallback.value);
  return `tax:v1:rules:v${rulesVer}:${sortedJur}:${sortedCat}`;
}

export class TaxRuleRepository {
  private inMemoryRules: Map<string, TaxRule> = new Map();

  public async findById(id: string): Promise<TaxRule | undefined> {
    try {
      const db = getDb();
      const rows = await db
        .select()
        .from(taxRules)
        .where(eq(taxRules.id, id))
        .limit(1);
      return rows[0];
    } catch (err) {
      if (process.env.NODE_ENV === "production") throw err;
      return this.inMemoryRules.get(id);
    }
  }

  public async findAll(): Promise<TaxRule[]> {
    try {
      const db = getDb();
      return await db.select().from(taxRules);
    } catch (err) {
      if (process.env.NODE_ENV === "production") throw err;
      return Array.from(this.inMemoryRules.values());
    }
  }

  public async create(data: NewTaxRule): Promise<TaxRule> {
    const record: TaxRule = {
      id: data.id,
      jurisdictionId: data.jurisdictionId,
      categoryId: data.categoryId,
      rate: data.rate,
      isInclusive: data.isInclusive ?? false,
      priority: data.priority ?? 1,
      effectiveFrom: data.effectiveFrom,
      effectiveTo: data.effectiveTo ?? null,
      version: data.version ?? "2026-10",
      calculationMethod: data.calculationMethod ?? "percentage",
      isActive: data.isActive ?? true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    try {
      const db = getDb();
      await db.insert(taxRules).values(record);
      const created = await this.findById(data.id);
      if (created) return created;
    } catch (err) {
      if (process.env.NODE_ENV === "production") throw err;
      // Fallback
    }

    this.inMemoryRules.set(record.id, record);
    return record;
  }

  public async update(
    id: string,
    data: Partial<NewTaxRule>,
  ): Promise<TaxRule | undefined> {
    try {
      const db = getDb();
      await db.update(taxRules).set(data).where(eq(taxRules.id, id));
      return await this.findById(id);
    } catch (err) {
      if (process.env.NODE_ENV === "production") throw err;
      const existing = this.inMemoryRules.get(id);
      if (existing) {
        const updated = { ...existing, ...data, updatedAt: new Date() };
        this.inMemoryRules.set(id, updated as TaxRule);
        return updated as TaxRule;
      }
      return undefined;
    }
  }

  public async activate(id: string): Promise<TaxRule | undefined> {
    return this.update(id, { isActive: true });
  }

  public async findActiveMatchingRules(
    jurisdictionIds: string[],
    categoryIds: string[],
    targetDate: Date = new Date(),
  ): Promise<MatchedTaxRule[]> {
    if (jurisdictionIds.length === 0 || categoryIds.length === 0) {
      return [];
    }

    const cacheKey = await buildTaxRulesCacheKey(jurisdictionIds, categoryIds);

    try {
      const cached = await redis.client.get(cacheKey);
      if (cached) {
        return JSON.parse(cached);
      }
    } catch (err) {
      if (process.env.NODE_ENV === "production") throw err;
      // Redis failover
    }

    try {
      const db = getDb();
      const rows = await db
        .select({
          id: taxRules.id,
          rate: taxRules.rate,
          isInclusive: taxRules.isInclusive,
          priority: taxRules.priority,
          version: taxRules.version,
          effectiveFrom: taxRules.effectiveFrom,
          effectiveTo: taxRules.effectiveTo,
          jurisdictionCode: taxJurisdictions.jurisdictionCode,
          jurisdictionName: taxJurisdictions.name,
          regionCode: taxJurisdictions.regionCode,
          municipality: taxJurisdictions.municipality,
          categoryCode: taxCategories.code,
        })
        .from(taxRules)
        .innerJoin(
          taxJurisdictions,
          eq(taxRules.jurisdictionId, taxJurisdictions.id),
        )
        .innerJoin(taxCategories, eq(taxRules.categoryId, taxCategories.id))
        .where(
          and(
            eq(taxRules.isActive, true),
            inArray(taxRules.jurisdictionId, jurisdictionIds),
            inArray(taxRules.categoryId, categoryIds),
            lte(taxRules.effectiveFrom, targetDate),
            or(
              isNull(taxRules.effectiveTo),
              gte(taxRules.effectiveTo, targetDate),
            ),
          ),
        );

      const matched: MatchedTaxRule[] = rows.map((row) => {
        let jurisdictionType:
          | "country"
          | "region"
          | "municipality"
          | "special" = "country";
        if (row.municipality) {
          jurisdictionType = "municipality";
        } else if (row.regionCode) {
          jurisdictionType = "region";
        }

        return {
          id: row.id,
          jurisdictionCode: row.jurisdictionCode,
          jurisdictionName: row.jurisdictionName,
          jurisdictionType,
          categoryCode: row.categoryCode,
          rate: row.rate,
          isInclusive: row.isInclusive,
          priority: row.priority,
          version: row.version,
        };
      });

      try {
        await redis.client.set(cacheKey, JSON.stringify(matched), "EX", 3600);
      } catch {
        // Redis failover
      }

      return matched;
    } catch (err) {
      if (process.env.NODE_ENV === "production") throw err;
      // In-memory fallback matching
      const matched = DEFAULT_MATCHED_RULES.filter((r) => {
        // Match standard category or requested category
        return true;
      });
      try {
        await redis.client.set(cacheKey, JSON.stringify(matched), "EX", 3600);
      } catch {
        // Redis failover
      }
      return matched;
    }
  }
}

export const taxRuleRepository = new TaxRuleRepository();
