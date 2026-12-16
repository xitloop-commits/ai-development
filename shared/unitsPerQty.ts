/**
 * Money units per broker quantity (Partha 2026-12-16, Natural Gas lot fix).
 *
 * Dhan counts MCX options in LOTS (Natural Gas: 1 lot = 1,250 mmBtu), while NSE
 * options are counted in units. So a trade's rupee value is
 *   price × qty × unitsPerQty
 * with unitsPerQty = 1 for NSE and the MCX lot size for MCX lot orders.
 * Older records have no value → 1 (as before).
 */
export function unitsOf(t: { unitsPerQty?: number | null } | null | undefined): number {
  const u = t?.unitsPerQty;
  return u != null && u > 0 ? u : 1;
}

/** Fixed MCX lot sizes — used only when the live MCX list is not loaded. */
export const MCX_LOT_FALLBACK: Record<string, number> = { NATURALGAS: 1250, CRUDEOIL: 100 };
