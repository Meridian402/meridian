import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LedgerHour } from "../src/signals/poolWatch.js";

/**
 * THE HYPE DESK'S READINGS (research/hypeDesk.ts, research/hyperliquidFeed.ts).
 *
 * These build what the public desk SAYS: the console's narration and the
 * typed commands. The promise on the page is that every number was measured,
 * so the ways that could quietly stop being true are pinned here: a stale or
 * missing source narrated as if it were current, a malformed exchange answer
 * read as a market list, a pool that paid nothing described as paying, and
 * any sentence naming the chain the desk left.
 */

const dir = mkdtempSync(join(tmpdir(), "hype-desk-"));
process.env.MERIDIAN_DATA_DIR = dir;
const D = await import("../src/research/hypeDesk.js");
const F = await import("../src/research/hyperliquidFeed.js");
const { WATCHED } = await import("../src/signals/chainTrack.js");
const { ResearchStrategy } = await import("../src/strategy/ResearchStrategy.js");

const H = 3600;
const T0 = 1_800_000_000 - (1_800_000_000 % H);
const hour = (i: number, id: string, o: Partial<LedgerHour> = {}): LedgerHour => ({
  ts: (T0 + (i + 1) * H) * 1000, kind: "hour", id, symbol: "T", quote: "HYPE", feePct: 1, enterable: true, hour: "", hourStart: T0 + i * H,
  swaps: 40, traders: 12, volumeUsd: 50_000, feesUsd: 500, markoutUsd: 100, lpNetUsd: 400, pxOpen: 1, pxClose: 1, pxHigh: 1.02, pxLow: 0.98, sqrtPClose: 1, liquidity: 1e18, depth2pctUsd: 4000, seatSharePct: 2, seatNetUsd: 8, ...o,
});
const A = WATCHED.elysium[0].address.toLowerCase(), B = WATCHED.elysium[1].address.toLowerCase();
const ledger = (rowsA: LedgerHour[], rowsB: LedgerHour[] = []) => new Map<string, LedgerHour[]>([[A, rowsA], [B, rowsB]]);
const justAfter = (n: number) => (T0 + n * H) * 1000 + 60_000;

// the exchange's answer, shaped as it arrives: [meta, contexts]
const HL = [
  { universe: [{ name: "BTC" }, { name: "HYPE" }, { name: "OLD", isDelisted: true }, { name: "ETH" }] },
  [
    { markPx: "58850", prevDayPx: "58000", dayNtlVlm: "4255540360", funding: "0.0000125", openInterest: "37750" },
    { markPx: "64.92", prevDayPx: "66.0", dayNtlVlm: "553378759", funding: "0.0000125", openInterest: "18717462" },
    { markPx: "1", prevDayPx: "1", dayNtlVlm: "999999999999", funding: "0", openInterest: "1" },
    { markPx: "1640.1", prevDayPx: "1600", dayNtlVlm: "723468587", funding: "-0.00002", openInterest: "673800" },
  ],
];

test("the exchange's answer becomes a snapshot: busiest first, delisted markets out, HYPE found, funding kept as a fraction", () => {
  const s = F.parseMetaAndAssetCtxs(HL, 1234)!;
  assert.equal(s.ts, 1234);
  assert.equal(s.markets, 3, "the delisted market is not counted, however large its number");
  assert.deepEqual(s.top.map((m) => m.name), ["BTC", "ETH", "HYPE"]);
  assert.ok(Math.abs(s.totalNtlUsd - (4255540360 + 553378759 + 723468587)) < 1);
  assert.equal(s.hype!.markPx, 64.92);
  assert.equal(s.hype!.fundingHr, 0.0000125);
  assert.ok(Math.abs(s.hype!.oiUsd - 18717462 * 64.92) < 1, "open interest is in dollars");
  assert.ok(Math.abs(s.hype!.dayChangePct - (64.92 / 66 - 1) * 100) < 1e-9);
});

test("anything that is not a market list is refused, not half-read", () => {
  for (const bad of [null, {}, [], [{}], [{ universe: "x" }, []], [{ universe: [] }, []], [{ universe: [{ name: "BTC" }] }, [{ markPx: "0" }]], "error"]) {
    assert.equal(F.parseMetaAndAssetCtxs(bad, 1), null, JSON.stringify(bad));
  }
});

test("a reading is served only while it is fresh", () => {
  assert.equal(F.latestHyperliquid(), null, "nothing has been sampled in a test process");
  assert.ok(F.HL_MAX_AGE_MS <= 30 * 60_000, "a perp reading older than half an hour is not a reading");
});

test("funding reads as a visitor would say it", () => {
  assert.equal(D.fundingText(0.0000125), "0.0013% an hour (about 11% a year)");
  assert.equal(D.usdShort(6_390_000_000), "$6.39B");
  assert.equal(D.usdShort(553_378_759), "$553.4M");
  assert.equal(D.usdShort(12_300), "$12k");
  assert.equal(D.usdShort(1_500), "$1.5k");
  assert.equal(D.usdShort(-950), "-$950");
  assert.equal(D.venueLabel("KNTQ/WHYPE ram"), "KNTQ/WHYPE (Ramses)");
});

test("the brief ranks the watched pools by what a seat kept, and a stale or empty record says nothing", () => {
  const good = Array.from({ length: 30 }, (_, i) => hour(i, A));
  const poor = Array.from({ length: 30 }, (_, i) => hour(i, B, { lpNetUsd: -50, seatNetUsd: -1, pxHigh: 1.4, pxLow: 0.9 }));
  const b = D.briefFrom(ledger(good, poor), 64.98, justAfter(30));
  assert.equal(b.rows.length, 2);
  assert.equal(b.rows[0].label, D.venueLabel(WATCHED.elysium[0].label), "best seat estimate first");
  assert.equal(b.hoursOnRecord, 30);
  assert.equal(b.asOf, T0 + 30 * H);
  assert.equal(b.hypeUsd, 64.98);
  assert.equal(b.rows[0].hours, 24, "the window is the last day");
  const stale = D.briefFrom(ledger(good, poor), 64.98, justAfter(30) + 4 * 3_600_000);
  assert.equal(stale.rows.length, 0, "a recorder that stopped four hours ago is not narrated");
  assert.equal(stale.hypeUsd, null, "and neither is the price it last read");
  assert.equal(stale.hoursOnRecord, 30);
  assert.deepEqual(D.briefFrom(new Map(), null, Date.now()).rows, []);
});

test("each sentence is built from the record, and a source with nothing to say yields no sentence", () => {
  const good = Array.from({ length: 30 }, (_, i) => hour(i, A));
  const poor = Array.from({ length: 30 }, (_, i) => hour(i, B, { lpNetUsd: -50, seatNetUsd: -1, pxHigh: 1.4, pxLow: 0.9 }));
  const b = D.briefFrom(ledger(good, poor), 64.98, justAfter(30));
  const hl = F.parseMetaAndAssetCtxs(HL, 1)!;

  const top = D.elysiumTopObs(b)!;
  assert.match(top, /paid best/);
  assert.match(top, /\$192\.00 over those hours/, "8 an hour for the 24 hours in the window, as recorded and not scaled");
  assert.ok(!/a day/.test(top), "no per-day figure is quoted");
  assert.ok(!/would earn less/.test(top), "a 2% share needs no warning");
  assert.match(top, /\$1\.2M of volume/);
  assert.match(D.elysiumBreadthObs(b)!, /Scanned 2 Elysium pools.*1 paid their LPs.*1 did not.*\$8\.4k/);
  assert.match(D.elysiumRiskObs(b)!, /swung 56% from low to high/, "the pool that ranged from 0.9 to 1.4");
  assert.match(D.hypeObs(b, hl)!, /\$64\.98 in Elysium's USDC pool; \$64\.92 on Hyperliquid's perp, funding 0\.0013% an hour/);
  assert.match(D.perpObs(hl)!, /Polled Hyperliquid: 3 perp markets, about \$5\.53B in 24h flow\. Busiest book BTC at \$4\.26B\. HYPE's own book: \$553\.4M/);

  const empty = D.briefFrom(new Map(), null, Date.now());
  assert.equal(D.elysiumTopObs(empty), null);
  assert.equal(D.elysiumBreadthObs(empty), null);
  assert.equal(D.elysiumRiskObs(empty), null);
  assert.equal(D.hypeObs(empty, null), null);
  assert.equal(D.perpObs(null), null);
  assert.equal(D.elysiumRiskObs(D.briefFrom(ledger(good), null, justAfter(30))), null, "a 4% range is not a risk line");
});

test("when no pool paid, the desk says so instead of naming a best one", () => {
  const poorA = Array.from({ length: 30 }, (_, i) => hour(i, A, { lpNetUsd: -10, seatNetUsd: -0.2 }));
  const poorB = Array.from({ length: 30 }, (_, i) => hour(i, B, { lpNetUsd: -50, seatNetUsd: -1 }));
  const obs = D.elysiumTopObs(D.briefFrom(ledger(poorA, poorB), null, justAfter(30)))!;
  assert.match(obs, /none of the 2 watched pools paid/);
  assert.ok(!/paid best/.test(obs));
});

test("the console tables print the record, and say so plainly when there is none", () => {
  const good = Array.from({ length: 30 }, (_, i) => hour(i, A));
  const b = D.briefFrom(ledger(good), 64.98, justAfter(30));
  const table = D.elysiumLines(b).join("\n");
  assert.match(table, /paper measurement: no capital is deployed/);
  assert.match(table, /\(Ramses\)/);
  assert.match(table, /\$192\.00/);
  assert.match(D.elysiumLines(D.briefFrom(new Map(), null, Date.now())).join("\n"), /no fresh hours/);
  const hl = F.parseMetaAndAssetCtxs(HL, 1)!;
  const perps = D.perpLines(hl).join("\n");
  assert.match(perps, /Hyperliquid perps: 3 markets/);
  assert.ok(perps.indexOf("BTC") < perps.indexOf("ETH") && perps.indexOf("ETH") < perps.indexOf("HYPE"), "busiest first");
  assert.match(D.perpLines(null).join("\n"), /no fresh reading/);
  assert.match(D.hypeLines(b, hl).join("\n"), /HYPE on Elysium:\s+\$64\.98[\s\S]*HYPE on Hyperliquid: \$64\.92 perp mark, -1\.6% on the day/);
  assert.match(D.hypeLines(D.briefFrom(new Map(), null, Date.now()), null).join("\n"), /no fresh HYPE reading/);
});

test("the brief is read from the data folder, and re-read when the record grows", () => {
  const file = join(dir, "elysium-track.jsonl");
  const now = Math.floor(Date.now() / 1000 / H) * H;
  const recent = (i: number): LedgerHour => ({ ...hour(0, A), hourStart: now - (30 - i) * H, ts: (now - (29 - i) * H) * 1000 });
  writeFileSync(file, Array.from({ length: 30 }, (_, i) => JSON.stringify(recent(i))).join("\n") + "\n");
  writeFileSync(join(dir, "elysium-track-state.json"), JSON.stringify({ nativeUsd: 64.98 }));
  const b = D.elysiumBrief();
  assert.equal(b.rows.length, 1);
  assert.equal(b.hypeUsd, 64.98);
  assert.equal(b.hoursOnRecord, 30);
});

test("THE NARRATOR: it only ever holds, closes on the flat-book line, and never names the chain the desk left", async () => {
  const d = await new ResearchStrategy().evaluate([]);
  assert.equal(d.action, "hold", "narrate-only: this is the one thing standing between the loop and a trade");
  assert.ok(d.thoughts.length >= 2);
  assert.match(d.thoughts[0], /Elysium|HYPE/, "with a record on disk it leads with a measured reading");
  assert.equal(d.thoughts[d.thoughts.length - 1], D.FLAT_BOOK, "a keyless box holds nothing");
  for (const t of d.thoughts) assert.ok(!/robinhood|usdg|\$INDEX|market hours/i.test(t), t);
  assert.match(D.FLAT_BOOK, /no capital deployed/);
  assert.match(D.FLAT_BOOK, /on paper/);
});

test("a few hours of a new pool are quoted as a few hours, and a seat that would be much of the pool says so", () => {
  // seven hours on record, a seat that would be a quarter of the liquidity in range
  const young = Array.from({ length: 7 }, (_, i) => hour(i, A, { seatNetUsd: 50, seatSharePct: 26.58 }));
  const b = D.briefFrom(ledger(young), null, justAfter(7));
  assert.equal(b.rows[0].hours, 7);
  assert.ok(Math.abs(b.rows[0].seatPerDayUsd - 1200) < 1e-6, "the ranking's own figure is scaled to a day");
  assert.ok(Math.abs(D.seatWindowUsd(b.rows[0]) - 350) < 1e-6, "seven hours at $50 is $350, which is what is said");
  const top = D.elysiumTopObs(b)!;
  assert.match(top, /last 7h/);
  assert.match(top, /\$350\.00 over those hours/);
  assert.ok(!/1200|a day/.test(top), "the scaled figure is never spoken");
  assert.match(top, /would be 27% of the liquidity in range, so a real one would earn less/);
  const table = D.elysiumLines(b).join("\n");
  assert.match(table, /over the last 7h/);
  assert.match(table, /\$350\.00\s+27%/);
  assert.ok(!/1200/.test(table));
});
