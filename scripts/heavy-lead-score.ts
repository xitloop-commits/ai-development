/**
 * Score the silent heavyweights lead test over every recorded day.
 *   npx tsx scripts/heavy-lead-score.ts [--lots 5]
 */
import { readdirSync, readFileSync } from "fs";
import path from "path";
import { HORIZONS_S, PRIMARY, RULES, WINDOWS_S, leadCorrelation, outcomes, summarise, type Snap } from "../server/heavyLead/score";

const DIR = path.resolve("data/heavy_lead");
/** The five counted days start here (Partha 2026-12-21); anything earlier is only a feed check. */
const FIRST_DAY = "2026-12-22";
const li = process.argv.indexOf("--lots");
const lots = li > 0 ? Number(process.argv[li + 1]) : 5;
if (!(lots > 0)) throw new Error("--lots needs a number above 0");

const days = readdirSync(DIR).filter((f) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f) && f.slice(0, 10) >= FIRST_DAY).sort().map((f) => {
  const snaps: Snap[] = [];
  for (const line of readFileSync(path.join(DIR, f), "utf8").split("\n")) {
    if (!line) continue;
    try { snaps.push(JSON.parse(line)); } catch { /* half-written last line */ }
  }
  return { day: f.slice(0, 10), snaps };
});
const n = (v: number | null, d = 1) => (v == null ? "-" : v.toFixed(d));

console.log("Coverage (a full day is about 22,500 seconds)");
for (const { day, snaps } of days) {
  const full = snaps.filter((s) => s.f && s.s.every(Boolean) && s.k && s.o[`${s.k}CE`] && s.o[`${s.k}PE`]).length;
  console.log(`  ${day}: ${snaps.length} seconds, ${full} with every price`);
}

console.log("\nHead start: do the stocks move first? (correlation by seconds later)");
for (const { day, snaps } of days) {
  for (const target of ["n", "f"] as const) {
    console.log(`  ${day} ${target === "n" ? "Nifty " : "Future"}: ` + [0, 1, 2, 3, 5, 10].map((l) => `${l}s ${n(leadCorrelation(snaps, target, l), 2)}`).join("  "));
  }
}

console.log(`\nAll rules (${lots} lots, after bid/ask and charges)`);
for (const rule of RULES) for (const w of WINDOWS_S) for (const h of HORIZONS_S) {
  const s = summarise(days.flatMap((d) => outcomes(d.snaps, rule, w, h, lots)));
  const star = rule === PRIMARY.rule && w === PRIMARY.window && h === PRIMARY.horizon ? "  <== decides" : "";
  console.log(`  ${rule.padEnd(9)} look-back ${String(w).padStart(2)}s hold ${String(h).padStart(3)}s: ${String(s.signals).padStart(4)} signals, right ${n(s.rightPct, 0)}%, ${n(s.avgPoints)} pts, Rs ${n(s.avgNet, 0)} each${star}`);
}

const per = days.map((d) => ({ day: d.day, s: summarise(outcomes(d.snaps, PRIMARY.rule, PRIMARY.window, PRIMARY.horizon, lots)) }));
const main = summarise(days.flatMap((d) => outcomes(d.snaps, PRIMARY.rule, PRIMARY.window, PRIMARY.horizon, lots)));
const control = summarise(days.flatMap((d) => outcomes(d.snaps, "niftyOnly", PRIMARY.window, PRIMARY.horizon, lots)));
console.log("\nDeciding rule, day by day");
for (const { day, s } of per) console.log(`  ${day}: ${s.signals} signals, right ${n(s.rightPct, 0)}%, Rs ${n(s.totalNet, 0)}`);
const goodDays = per.filter((p) => p.s.totalNet > 0).length;
const verdict = days.length < 5 ? `TOO EARLY (${days.length} of 5 days)`
  : main.priced < 30 ? `NOT ENOUGH SIGNALS (${main.priced}, need 30)`
  : (main.avgNet ?? 0) > 0 && goodDays > days.length / 2 && (main.avgNet ?? 0) > (control.avgNet ?? 0) ? "PASS" : "FAIL";
console.log(`\nVERDICT: ${verdict}`);
