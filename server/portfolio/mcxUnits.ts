/**
 * unitsPerQty for a NEW trade (Natural Gas lot fix, 2026-12-16).
 *
 * Only an MCX order sent in LOTS (lotSize 1, as Dhan expects for MCX) gets the
 * MCX lot size; anything already counted in units (lotSize > 1) stays 1 so it is
 * never multiplied twice.
 */
import { getScripBySecurityId } from "../broker/adapters/dhan/scripMaster";
import { getMcxLot } from "../broker/adapters/dhan/mcxLots";
import { MCX_LOT_FALLBACK } from "../../shared/unitsPerQty";

export function mcxSymbolOf(instrument: string, contractSecurityId?: string | null): string | null {
  const scrip = contractSecurityId ? getScripBySecurityId(String(contractSecurityId)) : undefined;
  const isMcx = scrip ? scrip.exchange === "MCX" : /CRUDE|NATURAL/i.test(instrument);
  if (!isMcx) return null;
  if (scrip?.underlyingSymbol) return scrip.underlyingSymbol.toUpperCase();
  return /NATURAL/i.test(instrument) ? "NATURALGAS" : "CRUDEOIL";
}

export function unitsPerQtyFor(instrument: string, contractSecurityId: string | null | undefined, lotSize: number | null | undefined): number {
  const sym = mcxSymbolOf(instrument, contractSecurityId);
  if (!sym) return 1;
  if (lotSize != null && lotSize > 1) return 1; // qty already in units
  return getMcxLot(sym) ?? MCX_LOT_FALLBACK[sym] ?? 1;
}
