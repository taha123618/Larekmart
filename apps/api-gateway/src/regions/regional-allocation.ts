export interface RegionalAllocationPolicy {
  regionId: string;
  weight: number;
  minReserve?: number;
  maxShare?: number;
}

export interface RegionalAllocation {
  regionId: string;
  quantity: number;
  weight: number;
}

export interface RegionalAllocationResult {
  totalQuantity: number;
  allocations: RegionalAllocation[];
  conserved: boolean;
  delta: number;
}

/**
 * Deterministically allocate inventory quantity across regions using largest
 * remainder weighting while honoring integer quantities, minimum reserves and
 * optional maximum share caps. The allocations always sum to totalQuantity.
 */
export function allocateInventoryByRegion(
  totalQuantity: number,
  policy: RegionalAllocationPolicy[],
): RegionalAllocationResult {
  if (!Number.isInteger(totalQuantity) || totalQuantity < 0) {
    throw new Error("totalQuantity must be a non-negative integer");
  }
  if (policy.length === 0) {
    throw new Error(
      "Regional allocation policy must include at least one region",
    );
  }
  const seen = new Set<string>();
  for (const entry of policy) {
    if (seen.has(entry.regionId)) {
      throw new Error(
        `Duplicate region in allocation policy: ${entry.regionId}`,
      );
    }
    seen.add(entry.regionId);
    if (!Number.isFinite(entry.weight) || entry.weight <= 0) {
      throw new Error(`Region ${entry.regionId} weight must be positive`);
    }
    if (
      entry.minReserve !== undefined &&
      (!Number.isInteger(entry.minReserve) || entry.minReserve < 0)
    ) {
      throw new Error(
        `Region ${entry.regionId} minReserve must be a non-negative integer`,
      );
    }
    if (
      entry.maxShare !== undefined &&
      (entry.maxShare <= 0 || entry.maxShare > 1)
    ) {
      throw new Error(`Region ${entry.regionId} maxShare must be in (0, 1]`);
    }
  }
  const totalReserve = policy.reduce((sum, p) => sum + (p.minReserve ?? 0), 0);
  if (totalReserve > totalQuantity) {
    throw new Error(
      `totalQuantity ${totalQuantity} is below total minimum reserves ${totalReserve}`,
    );
  }

  const totalWeight = policy.reduce((sum, p) => sum + p.weight, 0);
  const floors: RegionalAllocation[] = policy.map((entry) => ({
    regionId: entry.regionId,
    quantity: entry.minReserve ?? 0,
    weight: entry.weight,
  }));
  const remaining = totalQuantity - totalReserve;
  const fractional: Array<{ index: number; fraction: number }> = [];
  let distributed = 0;

  for (const [index, entry] of policy.entries()) {
    const raw = (remaining * entry.weight) / totalWeight;
    const base = Math.floor(raw);
    floors[index]!.quantity += base;
    distributed += base;
    fractional.push({ index, fraction: raw - base });
  }

  let leftover = remaining - distributed;
  fractional.sort((a, b) =>
    b.fraction !== a.fraction
      ? b.fraction - a.fraction
      : policy[a.index]!.regionId.localeCompare(policy[b.index]!.regionId),
  );
  let cursor = 0;
  while (leftover > 0) {
    const entry = fractional[cursor % fractional.length]!;
    floors[entry.index]!.quantity += 1;
    leftover -= 1;
    cursor += 1;
  }

  // Enforce maximum share caps, pushing overflow onto uncapped regions.
  for (const [index, entry] of policy.entries()) {
    if (entry.maxShare === undefined) continue;
    const cap = Math.floor(totalQuantity * entry.maxShare);
    if (floors[index]!.quantity <= cap) continue;
    const overflow = floors[index]!.quantity - cap;
    floors[index]!.quantity = cap;
    const recipients = policy
      .map((p, i) => ({ p, i }))
      .filter(({ p, i }) => i !== index && p.maxShare === undefined);
    if (recipients.length === 0) {
      throw new Error("Cannot satisfy maxShare caps with remaining regions");
    }
    let remainingOverflow = overflow;
    let idx = 0;
    while (remainingOverflow > 0) {
      const target = recipients[idx % recipients.length]!;
      floors[target.i]!.quantity += 1;
      remainingOverflow -= 1;
      idx += 1;
    }
  }

  const sum = floors.reduce((acc, entry) => acc + entry.quantity, 0);
  return {
    totalQuantity,
    allocations: floors
      .map((entry) => ({
        regionId: entry.regionId,
        quantity: entry.quantity,
        weight: entry.weight,
      }))
      .sort((a, b) => a.regionId.localeCompare(b.regionId)),
    conserved: sum === totalQuantity,
    delta: sum - totalQuantity,
  };
}

export interface FinancialLedgerEntry {
  regionId: string;
  ledger: "orders" | "payments" | "refunds" | "payouts" | "commissions" | "tax";
  account: string;
  /** Double-entry signed minor-unit amount (credit positive, debit negative). */
  amountMinor: number;
  currency: string;
}

export interface InterRegionSettlement {
  fromRegion: string;
  toRegion: string;
  amountMinor: number;
}

export interface RegionalFinanceReconciliation {
  balanced: boolean;
  globalNetMinor: number;
  regionBalances: Record<string, number>;
  settlements: InterRegionSettlement[];
  discrepancies: Array<{
    type: "global-imbalance" | "currency-mixing";
    detail: string;
  }>;
}

/**
 * Reconcile regional financial ledgers. Every region's net position is computed
 * per currency; a balanced double-entry ledger has a zero global net. When
 * cross-region settlement is required, transfers are planned from surplus to
 * deficit regions so that post-settlement balances are zero.
 */
export function reconcileRegionalFinance(
  entries: FinancialLedgerEntry[],
): RegionalFinanceReconciliation {
  const discrepancies: Array<{
    type: "global-imbalance" | "currency-mixing";
    detail: string;
  }> = [];
  const currencies = new Set(entries.map((e) => e.currency));
  if (currencies.size > 1) {
    discrepancies.push({
      type: "currency-mixing",
      detail: `entries span multiple currencies: ${[...currencies].sort((a, b) => a.localeCompare(b)).join(",")}`,
    });
  }
  const regionBalances: Record<string, number> = {};
  let globalNetMinor = 0;
  for (const entry of entries) {
    if (!Number.isFinite(entry.amountMinor)) {
      throw new Error("amountMinor must be a finite number");
    }
    regionBalances[entry.regionId] =
      (regionBalances[entry.regionId] ?? 0) + entry.amountMinor;
    globalNetMinor += entry.amountMinor;
  }
  if (globalNetMinor !== 0) {
    discrepancies.push({
      type: "global-imbalance",
      detail: `global ledger net is ${globalNetMinor} minor units, expected 0`,
    });
  }

  const creditors = Object.entries(regionBalances)
    .filter(([, balance]) => balance > 0)
    .map(([regionId, balance]) => ({ regionId, balance }))
    .sort((a, b) => a.regionId.localeCompare(b.regionId));
  const debtors = Object.entries(regionBalances)
    .filter(([, balance]) => balance < 0)
    .map(([regionId, balance]) => ({ regionId, balance: -balance }))
    .sort((a, b) => a.regionId.localeCompare(b.regionId));

  const settlements: InterRegionSettlement[] = [];
  let ci = 0;
  let di = 0;
  while (ci < creditors.length && di < debtors.length) {
    const creditor = creditors[ci]!;
    const debtor = debtors[di]!;
    const amount = Math.min(creditor.balance, debtor.balance);
    if (amount > 0) {
      settlements.push({
        fromRegion: debtor.regionId,
        toRegion: creditor.regionId,
        amountMinor: amount,
      });
    }
    creditor.balance -= amount;
    debtor.balance -= amount;
    if (creditor.balance === 0) ci += 1;
    if (debtor.balance === 0) di += 1;
  }

  return {
    balanced: discrepancies.length === 0,
    globalNetMinor,
    regionBalances,
    settlements,
    discrepancies,
  };
}

/**
 * Verify that observed regional inventory allocations conserve the global
 * quantity and contain no negative values.
 */
export function reconcileRegionalInventory(
  totalQuantity: number,
  allocations: Array<{ regionId: string; quantity: number }>,
): {
  conserved: boolean;
  delta: number;
  violations: Array<{ regionId: string; quantity: number }>;
} {
  const violations = allocations.filter(
    (a) => !Number.isInteger(a.quantity) || a.quantity < 0,
  );
  const delta =
    allocations.reduce((sum, a) => sum + a.quantity, 0) - totalQuantity;
  return {
    conserved: delta === 0 && violations.length === 0,
    delta,
    violations,
  };
}
