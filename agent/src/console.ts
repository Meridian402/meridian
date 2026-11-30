// The public console: visitors type commands at the site's terminal and get
// answers computed from the same live state the agent trades on. Deliberately
// deterministic (this is a trading desk, not a chatbot) and read-only — every
// command is safe to expose to the open internet, nothing here mutates state
// or leaks secrets. LLM-backed "ask" can layer on later via the gateway.
import { config } from "./config.js";
import { decisionLog } from "./state.js";
import { getAgentAddress, getPublicClient } from "./venues/signer.js";
import { readStockBalances } from "./venues/positionAccounting.js";
import { poolPricesUsd } from "./venues/stockPools.js";
import { fetchEthUsd } from "./venues/uniswapV4.js";
import { lpPositionsWithValue } from "./venues/lpPositions.js";
import { marketMakingProof } from "./marketMakingPnl.js";
import { readRecentExecutions } from "./executionsLog.js";
import { parseAbiItem } from "viem";
import { RECORD_CLOSED } from "./recordClosed.js";
import { latestHyperliquid } from "./research/hyperliquidFeed.js";
import { elysiumBrief, elysiumLines, perpLines, hypeLines } from "./research/hypeDesk.js";

const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as const;
const EXPLORER = "https://robinhoodchain.blockscout.com";
const BOOTED_AT = Date.now();

// The console became HYPE native on 2026-11-30, at the operator's call. Its market commands
// (elysium, perps, hype) read the same two measured sources the research desk narrates
// (research/hypeDesk.ts). The commands that read or sold the previous chain's market (basis, lp,
// scan, universe, integrate, pricing, deploy) answer with REBUILDING instead of that data: the
// API behind them is unchanged, but the public desk no longer presents it.
const helpLines = (): string[] => [
  "meridian console, you're talking to Merd's research desk. commands:",
  "",
  "  the HYPE ecosystem, measured",
  "    elysium    the Elysium pools on the hourly record, and what each paid a seat",
  "    perps      Hyperliquid's busiest perp markets, with funding",
  "    hype       HYPE on Elysium and on Hyperliquid",
  "    why        the desk's latest read + reasoning",
  "",
  `  the record${RECORD_CLOSED ? " (the first desk, closed)" : ""}`,
  "    status     what the desk is doing right now",
  "    proof      fees minus impermanent loss, vs holding",
  "    pnl        what the wallet holds, marked to market",
  "    trades     its on-chain fills, with tx links",
  "",
  "  new here? type 'start'.",
];

const WELCOME = [
  "welcome, this is Merd, Meridian's own trading agent.",
  "it is building on Elysium, in the HYPE ecosystem: recording Elysium's pools every hour and watching Hyperliquid's perps, on paper, before it puts capital to work there.",
  "",
  "  · see what it measures:  try  elysium  ·  perps  ·  hype",
  "  · see its reasoning:     try  why",
  "  · see the record:        try  pnl  ·  trades",
  "",
  "every number here is measured, not estimated. type 'help' for the full menu.",
];

const REBUILDING = [
  "that one read the desk's previous market, and it is retired from this console.",
  "its HYPE ecosystem version is being built. meanwhile, try  elysium  ·  perps  ·  hype",
];

// Map friendly / natural inputs to canonical commands so a newcomer exploring
// the terminal never hits a dead "unknown command" wall.
const ALIASES: Record<string, string> = {
  "": "help", "?": "help", h: "help", commands: "help", menu: "help", options: "help",
  hi: "start", hello: "start", hey: "start", gm: "start", begin: "start", new: "start", "get started": "start", getstarted: "start",
  quickstart: "integrate", docs: "integrate", connect: "integrate", api: "integrate", sdk: "integrate", integrate: "integrate",
  launch: "deploy", agent: "deploy", deploy: "deploy",
  pricing: "tools", price: "tools", prices: "tools", cost: "tools", buy: "tools",
  position: "pnl", portfolio: "pnl", balance: "pnl", holdings: "pnl",
  pools: "elysium", pool: "elysium", perp: "perps", hyperliquid: "perps", funding: "perps",
};

function resolveCommand(input: string): string {
  if (input in ALIASES) return ALIASES[input];
  const has = (w: string) => input.includes(w);
  // "hyperliquid" contains "hype", so the perp words are asked first and HYPE is matched as a word
  if (has("perp") || has("hyperliquid") || has("funding")) return "perps";
  if (/\bhype\b/.test(input)) return "hype";
  if (has("elysium") || has("pool")) return "elysium";
  if (has("integrat") || has("connect") || has("how do i use") || has("get data") || has("your api") || has("sdk")) return "integrate";
  if (has("deploy") || has("launch") || has("my own") || has("own agent")) return "deploy";
  if (has("price") || has("cost") || has("how much") || has("pay")) return "tools";
  if (has("start") || has("begin") || has("hello") || has("get started") || has("new here")) return "start";
  if (has("trade") || has("fill")) return "trades";
  if (has("wallet") || has("address")) return "wallet";
  if (has("help") || has("command")) return "help";
  return input;
}

export async function runConsoleCommand(raw: string): Promise<string[]> {
  const input = raw.trim().toLowerCase().slice(0, 80);
  const cmd = resolveCommand(input);
  try {
    switch (cmd) {
      case "help":
        return helpLines();

      case "start":
        return WELCOME;

      case "elysium":
        return elysiumLines(elysiumBrief());

      case "perps":
        return perpLines(latestHyperliquid());

      case "hype":
        return hypeLines(elysiumBrief(), latestHyperliquid());

      case "integrate":
      case "deploy":
      case "tools":
      case "basis":
      case "lp":
      case "scan":
      case "universe":
        return REBUILDING;

      case "status": {
        const uptimeH = (Date.now() - BOOTED_AT) / 3_600_000;
        const latest = decisionLog.recent(1)[0];
        return [
          `live trading: ${config.liveTradingEnabled ? "ARMED" : "paused (observe mode)"}`,
          `think cadence: every ${config.agentThinkIntervalMs / 1000}s · process up ${uptimeH.toFixed(1)}h`,
          `risk caps: $${config.maxTradeUsd}/trade · $${config.maxDailyUsd}/day · one trade per ${config.rotationCooldownHours}h`,
          latest ? `latest decision: ${latest.action.toUpperCase()}, ${latest.reason}` : "no decisions yet this session",
        ];
      }

      case "pnl":
      case "position": {
        const address = getAgentAddress();
        if (!address) return ["no wallet configured"];
        const client = getPublicClient();
        const [balances, pool, ethUsd, ethRaw, usdgRaw, lpPositions] = await Promise.all([
          readStockBalances(address).catch(() => ({}) as Record<string, number>),
          poolPricesUsd().catch(() => ({}) as Record<string, number>),
          fetchEthUsd().catch(() => 0),
          client.getBalance({ address }),
          client.readContract({
            address: USDG,
            abi: [parseAbiItem("function balanceOf(address) view returns (uint256)")],
            functionName: "balanceOf",
            args: [address],
          }),
          lpPositionsWithValue().catch(() => []),
        ]);
        const lines: string[] = [];
        let total = 0;
        for (const p of lpPositions) {
          total += p.valueUsd;
          lines.push(`LP ${p.symbol}/USDG ±${p.rangePct.toFixed(1)}% = $${p.valueUsd.toFixed(2)} (${p.inRange ? "in range" : "out of range"})`);
        }
        for (const [sym, qty] of Object.entries(balances)) {
          const px = pool[sym];
          if (!qty || qty < 1e-6 || !px) continue;
          const v = qty * px;
          total += v;
          lines.push(`${sym.padEnd(6)} ${qty.toFixed(6)} @ $${px.toFixed(2)} = $${v.toFixed(2)}`);
        }
        const usdg = Number(usdgRaw) / 1e6;
        const eth = Number(ethRaw) / 1e18;
        total += usdg + eth * ethUsd;
        lines.push(`USDG   ${usdg.toFixed(2)}`);
        lines.push(`ETH    ${eth.toFixed(4)} (~$${(eth * ethUsd).toFixed(2)}, gas reserve)`);
        lines.push(`total ≈ $${total.toFixed(2)} · verify: ${EXPLORER}/address/${address}`);
        return lines;
      }

      case "proof": {
        const p = await marketMakingProof();
        // "nothing to measure" and "we hold positions we can't measure" are very
        // different states — never let the second read as the first.
        const unmeasuredLines = p.unmeasured.map((u) => `  ${u.symbol}/USDG #${u.tokenId} · not measured: ${u.reason}`);
        if (p.positions.length === 0) {
          return p.unmeasured.length
            ? ["holding positions we cannot measure against cost right now:", "", ...unmeasuredLines]
            : ["no open market-making position to measure right now"];
        }
        const lines = [
          "market-making proof: fees minus impermanent loss minus gas, vs simply holding:",
          "",
        ];
        for (const pos of p.positions) {
          lines.push(`  ${pos.symbol}/USDG · ${pos.daysLive.toFixed(1)} days · $${pos.depositUsd.toFixed(2)} deposited`);
          lines.push(`    fees earned:      +$${pos.feesTotalUsd.toFixed(2)}  ($${pos.feesCollectedUsd.toFixed(2)} collected, $${pos.feesUncollectedUsd.toFixed(2)} accruing)`);
          lines.push(`    impermanent loss:  $${pos.impermanentLossUsd.toFixed(2)}`);
          lines.push(`    NET vs holding:    $${pos.netVsHoldUsd.toFixed(2)}  ${pos.profitable ? "→ profitable" : "→ underwater"}`);
        }
        if (unmeasuredLines.length) {
          lines.push("");
          lines.push("excluded from the totals above:");
          lines.push(...unmeasuredLines);
        }
        lines.push("");
        lines.push(`lifetime fees collected: $${p.lifetimeFeesCollectedUsd.toFixed(2)} · every figure reproducible on-chain.`);
        lines.push("(early data. proof is the trend over weeks, not any one reading. watch it live.)");
        return lines;
      }

      case "why": {
        const latest = decisionLog.recent(1)[0];
        if (!latest) return ["no decisions yet this session"];
        return [`[${new Date(latest.timestamp).toISOString()}] ${latest.action.toUpperCase()}, ${latest.reason}`, ...latest.thoughts.map((t) => `  ${t}`)];
      }

      case "trades": {
        const recent = readRecentExecutions(8);
        if (recent.length === 0) return ["no executions recorded yet"];
        return recent.map((e) => {
          const route = e.fromSymbol ? `${e.fromSymbol}->${e.toSymbol}` : (e.toSymbol ?? "");
          const link = e.txHash ? ` ${EXPLORER}/tx/${e.txHash}` : "";
          return `${new Date(e.ts).toISOString().slice(0, 16)} ${e.kind.padEnd(11)} ${route.padEnd(14)} $${e.amountUsd.toFixed(2)} ${e.success ? "ok" : `FAILED: ${e.error?.slice(0, 40)}`}${link}`;
        });
      }

      case "wallet": {
        const address = getAgentAddress();
        return address
          ? [`agent wallet: ${address}`, `every decision, fill, and payment: ${EXPLORER}/address/${address}`]
          : ["no wallet configured"];
      }

      default:
        return [
          `"${input.slice(0, 40)}" isn't a command yet.`,
          "type 'help' for the menu, or 'start' if you're new here.",
        ];
    }
  } catch (err) {
    return [`command failed: ${err instanceof Error ? err.message.slice(0, 120) : "unknown error"}`];
  }
}
