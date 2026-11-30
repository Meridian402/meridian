// THE HYPE DESK'S READINGS (2026-11-30, on the operator's word: "we will become native to
// hype / elysium ecosystem").
//
// What the research desk narrates and what the public console prints, from two measured sources:
//   - the Elysium hourly record the paper desk writes (elysium-track.jsonl): what each watched
//     pool's LPs kept after the price moved against them, and what a $1,000 seat's share came to;
//   - Hyperliquid's own perp markets (research/hyperliquidFeed.ts).
// It replaced the previous chain's sources (a perp venue there, stock-token basis, the tokenized
// asset census) as what the desk talks about.
//
// Every sentence is built from a number one of those two sources recorded. A source that is
// missing or stale yields no sentence, never a remembered one. Pure builders below take their
// inputs as arguments; the two small readers at the bottom are the only I/O.
import { readFileSync, statSync } from "node:fs";
import { dataPath } from "../dataDir.js";
import { readHourLedger, type LedgerHour } from "../signals/poolWatch.js";
import { WATCHED, rankRow, type RankRow } from "../signals/chainTrack.js";
import type { HlSnapshot } from "./hyperliquidFeed.js";

/** The record is written once an hour; a record whose latest hour ended longer ago than this is not narrated. */
export const ELYSIUM_MAX_AGE_MS = 3 * 3_600_000;

export interface ElysiumBrief {
  /** one row per watched pool with hours on record, best seat estimate first; empty when stale */
  rows: RankRow[];
  /** the most hours any watched pool has on record */
  hoursOnRecord: number;
  /** HYPE in dollars, as the recorder last read it from the chain's USDC pool */
  hypeUsd: number | null;
  /** unix seconds: when the latest recorded hour ended */
  asOf: number | null;
}

/** PURE: the watch list's shorthand as a visitor should read it ("KNTQ/WHYPE ram" is a Ramses pool). */
export const venueLabel = (label: string): string => label.replace(/ ram$/, " (Ramses)");

/** PURE: dollars, short. $6.39B, $553.4M, $12.3k, $950. */
export function usdShort(n: number): string {
  const a = Math.abs(n), sign = n < 0 ? "-" : "";
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${sign}$${(a / 1e3).toFixed(0)}k`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(1)}k`;
  return `${sign}$${a.toFixed(0)}`;
}

const pct = (n: number, digits = 1) => `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
/** PURE: what a $1,000 seat's share came to over the hours in the row's window. The ranking keeps
 *  this scaled to a day; said out loud it is un-scaled again, because seven hours of a new pool
 *  multiplied up to a day is a forecast, and nothing here is one. */
export const seatWindowUsd = (r: Pick<RankRow, "seatPerDayUsd" | "hours">): number => (r.seatPerDayUsd * r.hours) / 24;
/** A seat this large a part of the liquidity in range would move what it is measuring. */
const BIG_SHARE_PCT = 10;
/** PURE: an hourly funding fraction as the percent a visitor reads, and what it compounds to in a year. */
export const fundingText = (fundingHr: number): string => `${(fundingHr * 100).toFixed(4)}% an hour (about ${(fundingHr * 24 * 365 * 100).toFixed(0)}% a year)`;

// ---- what the desk says ------------------------------------------------------------------------

/** PURE: the Elysium pool that paid a seat best over the window, or that none did. */
export function elysiumTopObs(b: ElysiumBrief): string | null {
  const best = b.rows[0];
  if (!best) return null;
  if (!(best.seatPerDayUsd > 0)) {
    return `Elysium record, last ${best.hours}h: none of the ${b.rows.length} watched pools paid a $1,000 seat more than the price took back. Staying on paper.`;
  }
  const big = best.seatSharePct >= BIG_SHARE_PCT ? ` That seat would be ${best.seatSharePct.toFixed(0)}% of the liquidity in range, so a real one would earn less.` : "";
  return `Elysium record, last ${best.hours}h: ${best.label} paid best. A $1,000 seat's share of what its LPs kept came to about $${seatWindowUsd(best).toFixed(2)} over those hours, on ${usdShort(best.volumeUsd)} of volume, price ${pct(best.movePct)}.${big}`;
}

/** PURE: how many of the watched pools paid their LPs at all. */
export function elysiumBreadthObs(b: ElysiumBrief): string | null {
  if (b.rows.length < 2) return null;
  const paid = b.rows.filter((r) => r.lpNetUsd > 0).length;
  const net = b.rows.reduce((s, r) => s + r.lpNetUsd, 0);
  const hours = Math.max(...b.rows.map((r) => r.hours));
  return `Scanned ${b.rows.length} Elysium pools on the hourly record: ${paid} paid their LPs after price moves over the last ${hours}h, ${b.rows.length - paid} did not. Across all of them LPs netted ${usdShort(net)}.`;
}

/** PURE: the pool whose price swung widest, when the swing is large enough to matter to a seat. */
export function elysiumRiskObs(b: ElysiumBrief, minRangePct = 20): string | null {
  const widest = [...b.rows].sort((x, y) => y.rangePct - x.rangePct)[0];
  if (!widest || !(widest.rangePct >= minRangePct)) return null;
  return `Risk watch: ${widest.label} swung ${widest.rangePct.toFixed(0)}% from low to high in ${widest.hours}h. A seat there ends up holding the token on the way down, so its fees are not the whole read.`;
}

/** PURE: HYPE itself, on Elysium and on Hyperliquid. */
export function hypeObs(b: ElysiumBrief, hl: HlSnapshot | null): string | null {
  const parts: string[] = [];
  if (b.hypeUsd != null && b.hypeUsd > 0) parts.push(`$${b.hypeUsd.toFixed(2)} in Elysium's USDC pool`);
  if (hl?.hype) parts.push(`$${hl.hype.markPx.toFixed(2)} on Hyperliquid's perp, funding ${fundingText(hl.hype.fundingHr)}, ${usdShort(hl.hype.dayNtlUsd)} traded in 24h`);
  return parts.length ? `HYPE check: ${parts.join("; ")}.` : null;
}

/** PURE: Hyperliquid's perp markets at a glance. */
export function perpObs(hl: HlSnapshot | null): string | null {
  if (!hl || !hl.top.length) return null;
  const busiest = hl.top[0];
  const hype = hl.hype && hl.hype.name !== busiest.name ? ` HYPE's own book: ${usdShort(hl.hype.dayNtlUsd)}, ${usdShort(hl.hype.oiUsd)} open.` : "";
  return `Polled Hyperliquid: ${hl.markets} perp markets, about ${usdShort(hl.totalNtlUsd)} in 24h flow. Busiest book ${busiest.name} at ${usdShort(busiest.dayNtlUsd)}.${hype}`;
}

/** What the desk says about its own book while nothing is deployed. */
export const FLAT_BOOK = "Book: flat, no capital deployed. Measuring Elysium on paper first: a seat opens only where the record shows one would have kept money.";

// ---- what the console prints -------------------------------------------------------------------

/** PURE: `elysium` at the console. */
export function elysiumLines(b: ElysiumBrief): string[] {
  if (!b.rows.length) return ["the Elysium record has no fresh hours to show right now. it is written once an hour; try again shortly."];
  const window = Math.max(...b.rows.map((r) => r.hours));
  const lines = [
    `Elysium pools on the hourly record (${b.hoursOnRecord}h recorded so far), over the last ${window}h. paper measurement: no capital is deployed.`,
    "LP net is what the pool's LPs kept after the price moved against them. seat is a $1,000 seat's share of that over the same hours,",
    "and share is how much of the liquidity in range that seat would be: a large share means a real seat would earn less than shown.",
    "",
    `  ${"pool".padEnd(26)} ${"volume".padStart(9)} ${"LP net".padStart(9)} ${"seat".padStart(9)} ${"share".padStart(6)} ${"price".padStart(8)} ${"range".padStart(6)}`,
  ];
  for (const r of b.rows) {
    lines.push(`  ${r.label.slice(0, 26).padEnd(26)} ${usdShort(r.volumeUsd).padStart(9)} ${usdShort(r.lpNetUsd).padStart(9)} ${("$" + seatWindowUsd(r).toFixed(2)).padStart(9)} ${(r.seatSharePct.toFixed(0) + "%").padStart(6)} ${pct(r.movePct).padStart(8)} ${(r.rangePct.toFixed(0) + "%").padStart(6)}`);
  }
  lines.push("");
  lines.push("none of this counts the token a seat is left holding when a price trends: the Paper desk tab does.");
  return lines;
}

/** PURE: `perps` at the console. */
export function perpLines(hl: HlSnapshot | null): string[] {
  if (!hl) return ["no fresh reading from Hyperliquid right now. the desk polls it every few minutes; try again shortly."];
  const lines = [`Hyperliquid perps: ${hl.markets} markets, ${usdShort(hl.totalNtlUsd)} traded in 24h. busiest first:`, "", `  ${"market".padEnd(8)} ${"price".padStart(12)} ${"24h volume".padStart(11)} ${"open".padStart(9)} ${"24h".padStart(8)}  funding`];
  for (const m of hl.top) {
    lines.push(`  ${m.name.slice(0, 8).padEnd(8)} ${("$" + (m.markPx >= 100 ? m.markPx.toFixed(0) : m.markPx.toPrecision(4))).padStart(12)} ${usdShort(m.dayNtlUsd).padStart(11)} ${usdShort(m.oiUsd).padStart(9)} ${(Number.isFinite(m.dayChangePct) ? pct(m.dayChangePct) : "").padStart(8)}  ${(m.fundingHr * 100).toFixed(4)}%/h`);
  }
  return lines;
}

/** PURE: `hype` at the console. */
export function hypeLines(b: ElysiumBrief, hl: HlSnapshot | null): string[] {
  const lines: string[] = [];
  if (b.hypeUsd != null && b.hypeUsd > 0) lines.push(`HYPE on Elysium:     $${b.hypeUsd.toFixed(2)} (the chain's USDC pool, as last recorded)`);
  if (hl?.hype) {
    lines.push(`HYPE on Hyperliquid: $${hl.hype.markPx.toFixed(2)} perp mark${Number.isFinite(hl.hype.dayChangePct) ? `, ${pct(hl.hype.dayChangePct)} on the day` : ""}`);
    lines.push(`  funding ${fundingText(hl.hype.fundingHr)} · ${usdShort(hl.hype.dayNtlUsd)} traded in 24h · ${usdShort(hl.hype.oiUsd)} open interest`);
  }
  return lines.length ? lines : ["no fresh HYPE reading right now. try again shortly."];
}

// ---- the readers -------------------------------------------------------------------------------

const LEDGER = "elysium-track.jsonl";
const STATE = "elysium-track-state.json";
const EMPTY: ElysiumBrief = { rows: [], hoursOnRecord: 0, hypeUsd: null, asOf: null };

/** PURE: the brief from a ledger already read. Stale or empty records give no rows. */
export function briefFrom(ledger: ReadonlyMap<string, readonly LedgerHour[]>, hypeUsd: number | null, nowMs: number, maxAgeMs = ELYSIUM_MAX_AGE_MS): ElysiumBrief {
  const rows: RankRow[] = [];
  let hoursOnRecord = 0, asOf = 0;
  for (const p of WATCHED.elysium) {
    const hrs = ledger.get(p.address.toLowerCase()) ?? [];
    if (!hrs.length) continue;
    hoursOnRecord = Math.max(hoursOnRecord, hrs.length);
    asOf = Math.max(asOf, hrs[hrs.length - 1].hourStart + 3600);
    const row = rankRow("elysium", venueLabel(p.label), hrs, 24);
    if (row) rows.push(row);
  }
  if (!rows.length) return { ...EMPTY, hypeUsd };
  const fresh = nowMs - asOf * 1000 <= maxAgeMs;
  rows.sort((a, b) => b.seatPerDayUsd - a.seatPerDayUsd);
  return { rows: fresh ? rows : [], hoursOnRecord, hypeUsd: fresh ? hypeUsd : null, asOf };
}

let cache: { mtimeMs: number; size: number; at: number; value: ElysiumBrief } | null = null;

/** The Elysium brief from the data folder. The file is re-read only when it changed; freshness is
 *  re-judged at least every five minutes so a recorder that stopped goes quiet here too. */
export function elysiumBrief(nowMs = Date.now()): ElysiumBrief {
  let st: { mtimeMs: number; size: number };
  try {
    st = statSync(dataPath(LEDGER));
  } catch {
    return EMPTY;
  }
  if (cache && cache.mtimeMs === st.mtimeMs && cache.size === st.size && nowMs - cache.at < 5 * 60_000) return cache.value;
  let hypeUsd: number | null = null;
  try {
    const n = Number((JSON.parse(readFileSync(dataPath(STATE), "utf8")) as { nativeUsd?: unknown }).nativeUsd);
    if (n > 0 && Number.isFinite(n)) hypeUsd = n;
  } catch {
    /* no state yet: the price line is simply left out */
  }
  const value = briefFrom(readHourLedger(LEDGER), hypeUsd, nowMs);
  cache = { mtimeMs: st.mtimeMs, size: st.size, at: nowMs, value };
  return value;
}
