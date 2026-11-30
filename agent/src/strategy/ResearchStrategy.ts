import type { AgentDecision, RwaAsset } from "../types.js";
import type { Strategy } from "./Strategy.js";
import { lpPositionsWithValue } from "../venues/lpPositions.js";
import { latestHyperliquid } from "../research/hyperliquidFeed.js";
import { elysiumBrief, elysiumTopObs, elysiumBreadthObs, elysiumRiskObs, hypeObs, perpObs, FLAT_BOOK } from "../research/hypeDesk.js";

/**
 * The live-desk narrator. Its job is to SHOW what Merd is measuring: every cycle
 * it surfaces real research from two sources, then closes with the desk's
 * posture. It rotates which reading LEADS each cycle so the terminal reads as a
 * desk actively working, not a static readout. Every number here was recorded
 * by a sampler, never invented. Narrate-only: always returns `hold`, so it
 * never triggers execution.
 *
 * The sources changed on 2026-11-30, when Meridian became native to the HYPE
 * ecosystem at the operator's call: Hyperliquid's perp markets and the Elysium
 * pools on the paper desk's hourly record (research/hypeDesk.ts) replaced the
 * previous chain's perp venue, stock-token basis, yield readings and tokenized
 * asset census. Those samplers still run if their own flags are set; nothing
 * here reads them any more.
 */
const LEADS: Array<() => string | null> = [
  () => perpObs(latestHyperliquid()),
  () => elysiumTopObs(elysiumBrief()),
  () => hypeObs(elysiumBrief(), latestHyperliquid()),
  () => elysiumBreadthObs(elysiumBrief()),
  () => elysiumRiskObs(elysiumBrief()),
];

export class ResearchStrategy implements Strategy {
  readonly name = "research-desk";

  async evaluate(_assets: RwaAsset[]): Promise<AgentDecision> {
    const timestamp = Date.now();
    const thoughts: string[] = [];

    // Rotate which research source leads, so consecutive cycles vary and the
    // desk reads as continuously working through the landscape.
    const cycle = Math.floor(timestamp / 30000);
    const built = LEADS.map((fn) => fn());
    const available = built.map((v, i) => ({ v, i })).filter((x) => x.v);
    if (available.length) {
      const lead = available[cycle % available.length];
      thoughts.push(lead.v as string);
      // add one more observation (the next available source) for texture
      const next = available[(cycle + 1) % available.length];
      if (next && next.i !== lead.i) thoughts.push(next.v as string);
    } else {
      thoughts.push("Warming up the research feed: the first readings from Hyperliquid and the Elysium record are on their way.");
    }

    // Always close with the market-making posture, so the desk stays honest
    // about what it would actually do with what it just learned.
    try {
      const positions = await lpPositionsWithValue();
      if (positions.length === 0) {
        thoughts.push(FLAT_BOOK);
      } else {
        for (const p of positions) {
          // Positions in venues the pricer does not know (the ETH-quoted meme
          // family) come back with an address-shaped symbol and raw liquidity
          // units where a dollar value should be. Narrating that printed
          // "0x0000.../USDG with $2.3e15 working" on the public desk. Name
          // them honestly and skip the number we cannot price.
          if (!/^[A-Z0-9]{1,12}$/.test(p.symbol)) {
            thoughts.push(
              `Book: making markets in a 24/7 ETH-quoted venue (position #${p.tokenId}), ${p.inRange ? "in range and earning the fee" : "out of range, watching whether to re-ladder"}. Fees accrue on-chain; full pricing lands when the desk's pricer covers this venue.`,
            );
            continue;
          }
          thoughts.push(
            `Book: making markets in ${p.symbol}/USDG, a +/-${p.rangePct.toFixed(1)}% band with ~$${p.valueUsd.toFixed(0)} working, ${p.inRange ? "in range and earning the fee" : "out of range, watching whether to re-center"}.`,
          );
        }
      }
    } catch {
      thoughts.push("Book: reading current position state from chain.");
    }

    return { timestamp, action: "hold", reason: "scanning the market for opportunities", thoughts };
  }
}
