// Read-only sampler for Hyperliquid's perp markets, the exchange the HYPE ecosystem is built
// around (2026-11-30, on the operator's word that Meridian becomes native to HYPE and Elysium).
//
// One keyless POST to the exchange's public info API every few minutes. The latest reading is
// kept in memory for the research desk's narration and the public console; nothing is written
// to disk and nothing here can sign, pay or trade. It replaces the perp sampler of the desk's
// previous chain as the narrator's source, which keeps running only if its own flag is set.
//
// A reading older than HL_MAX_AGE_MS is not served: a feed that stopped is not a reading.

const API = process.env.HYPERLIQUID_API_BASE ?? "https://api.hyperliquid.xyz";
const SAMPLE_MS = Number(process.env.HYPERLIQUID_SAMPLE_MS ?? 5 * 60 * 1000);
export const HL_MAX_AGE_MS = 20 * 60 * 1000;

export interface HlMarket {
  name: string;
  markPx: number;
  /** dollars traded over the last 24 hours */
  dayNtlUsd: number;
  /** the current funding rate, as a fraction per hour (0.0000125 is 0.00125% an hour) */
  fundingHr: number;
  /** open interest in dollars */
  oiUsd: number;
  /** mark price against the previous day's, percent; NaN when there is no previous price */
  dayChangePct: number;
}

export interface HlSnapshot {
  ts: number;
  /** listed, tradable perp markets */
  markets: number;
  totalNtlUsd: number;
  /** the busiest markets by 24h dollar volume, busiest first */
  top: HlMarket[];
  hype: HlMarket | null;
}

/** PURE: the exchange's metaAndAssetCtxs answer as a snapshot, or null if it is not one. */
export function parseMetaAndAssetCtxs(json: unknown, ts: number): HlSnapshot | null {
  if (!Array.isArray(json) || json.length < 2) return null;
  const universe = (json[0] as { universe?: unknown } | null)?.universe;
  const ctxs = json[1];
  if (!Array.isArray(universe) || !Array.isArray(ctxs)) return null;
  const all: HlMarket[] = [];
  for (let i = 0; i < Math.min(universe.length, ctxs.length); i++) {
    const u = universe[i] as { name?: unknown; isDelisted?: unknown } | null;
    const c = ctxs[i] as Record<string, unknown> | null;
    if (!u || !c || u.isDelisted) continue;
    const markPx = Number(c.markPx);
    if (!(markPx > 0) || typeof u.name !== "string" || !u.name) continue;
    const prev = Number(c.prevDayPx);
    all.push({
      name: u.name,
      markPx,
      dayNtlUsd: Number(c.dayNtlVlm) || 0,
      fundingHr: Number(c.funding) || 0,
      oiUsd: (Number(c.openInterest) || 0) * markPx,
      dayChangePct: prev > 0 ? (markPx / prev - 1) * 100 : NaN,
    });
  }
  if (!all.length) return null;
  all.sort((a, b) => b.dayNtlUsd - a.dayNtlUsd);
  return { ts, markets: all.length, totalNtlUsd: all.reduce((s, m) => s + m.dayNtlUsd, 0), top: all.slice(0, 8), hype: all.find((m) => m.name === "HYPE") ?? null };
}

let last: HlSnapshot | null = null;

/** The latest reading, or null when there is none or it is too old to act on. */
export function latestHyperliquid(now = Date.now(), maxAgeMs = HL_MAX_AGE_MS): HlSnapshot | null {
  return last && now - last.ts <= maxAgeMs ? last : null;
}

async function sample(): Promise<void> {
  try {
    const res = await fetch(`${API}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "metaAndAssetCtxs" }), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const snap = parseMetaAndAssetCtxs(await res.json(), Date.now());
    if (!snap) throw new Error("answer was not a market list");
    const first = !last;
    last = snap;
    if (first) console.error(`[hyperliquidFeed] first reading: ${snap.markets} perp markets`);
  } catch (err) {
    // the last reading stands until it ages out
    console.error(`[hyperliquidFeed] sample failed: ${String(err instanceof Error ? err.message : err).replace(/https?:\/\/\S+/g, "<url>").slice(0, 120)}`);
  }
}

/** Start the sampler in-process. Read-only; on unless MERIDIAN_HYPERLIQUID_FEED=off (see index.ts). */
export function startHyperliquidFeed(): NodeJS.Timeout {
  console.log(`[hyperliquidFeed] polling Hyperliquid's public market data every ${SAMPLE_MS / 60000}min (read-only, kept in memory)`);
  const timer = setInterval(() => void sample(), SAMPLE_MS);
  timer.unref?.();
  void sample();
  return timer;
}
