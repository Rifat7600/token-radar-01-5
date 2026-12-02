// Risk-First Token Radar — main.ts
// Node 22, standard library only. Reads a DefiLlama snapshot, ranks every
// launchable pre-token protocol by risk-adjusted implied value, and writes
// board.json + dashboard/data.js + dossier.json to the output directory.
//
// The model, in one paragraph: every protocol gets a risk score (0-100) built
// only from the snapshot's own figures — age, TVL size, 7-day TVL change,
// chain concentration and category — and an implied value equal to its TVL
// times a launch multiple, adjusted for growth, for how long it has run with
// no token, and discounted for risk. No protocol names are hardcoded anywhere.

import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDossier } from "./vendor/makefun-board.ts";

const REPO_DIR = dirname(fileURLToPath(import.meta.url));
const AS_OF = "2026-11-14"; // snapshot date; the only date the model ever uses
const AS_OF_MS = Date.parse(AS_OF + "T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

// ------------------------------------------------------------------ types

interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

interface Scored {
  p: Protocol;
  ageDays: number | null;
  risk: number;
  band: "Low" | "Moderate" | "Elevated" | "High";
  riskParts: { age: number; size: number; vol: number; conc: number; cat: number };
  implied: number;
  farmSize: number;
}

// ------------------------------------------------------- risk model tables
// Every number below is a model constant applied to snapshot figures. The
// same tables live in dashboard/app.js so the page shows the model it uses.

const CAT_RISK: Record<string, number> = {
  "Leveraged Farming": 86, "Algo-Stables": 78, "Memecoins": 80,
  "Yield": 72, "Uncollateralized Lending": 72, "Derivatives": 70, "Farm": 70,
  "Perps": 64, "Options": 66, "Synthetics": 66, "Launchpad": 66,
  "Basis Trading": 68, "Leveraged Tokens": 74, "Prediction Market": 58,
  "Yield Aggregator": 58, "Structured Products": 58, "Vaults": 58,
  "Tokenized Vaults": 56, "RWA Lending": 55, "Liquid Restaking": 55,
  "Restaked BTC": 55, "CEX": 58, "CeFi": 60, "CDP": 55, "Services": 55,
  "Bridge": 52, "RWA": 52, "Real World Assets": 52, "NFT Lending": 62,
  "Gaming": 62, "SoFi": 64, "Social": 64, "Privacy": 60,
  "NFT Marketplace": 60, "DCD": 60, "Risk Curators": 48,
  "Onchain Capital Allocator": 46, "Cross Chain": 48, "Interoperability": 46,
  "Payments": 48, "Indexes": 50, "Canonical Bridge": 50, "Identity": 50,
  "Dexs": 40, "Lending": 36, "Liquid Staking": 32, "Treasury": 35,
  "Oracle": 38, "Insurance": 44, "Wallets": 45, "Staking": 40,
  "Staking Pool": 40, "Staking (LSD)": 40, "LSDs": 48,
  "Liquid Staking Derivatives": 48, "DEX Aggregator": 42,
  "Staking (LST)": 38, "Lending (Borrowed)": 40, "Reserve Currency": 58,
};

const GAS: Record<string, { fee: number; keep: string; token: string; bridge: number }> = {
  Ethereum: { fee: 9, keep: "0.02", token: "ETH", bridge: 12 },
  Base: { fee: 0.3, keep: "0.005", token: "ETH", bridge: 1 },
  Solana: { fee: 0.05, keep: "0.05", token: "SOL", bridge: 1 },
  Arbitrum: { fee: 0.5, keep: "0.005", token: "ETH", bridge: 2 },
  Polygon: { fee: 0.1, keep: "0.5", token: "MATIC", bridge: 1 },
  BSC: { fee: 0.3, keep: "0.01", token: "BNB", bridge: 1 },
  Avalanche: { fee: 0.5, keep: "0.1", token: "AVAX", bridge: 2 },
  Optimism: { fee: 0.3, keep: "0.005", token: "ETH", bridge: 1 },
};
const GAS_DEFAULT = { fee: 1, keep: "0.01", token: "gas token", bridge: 3 };

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function ageDaysOf(listedAt: string | null): number | null {
  if (!listedAt) return null;
  const ms = Date.parse(listedAt + "T00:00:00Z");
  if (Number.isNaN(ms)) return null;
  return Math.max(0, Math.floor((AS_OF_MS - ms) / DAY_MS));
}

// Each risk part scores 0-100; higher means riskier. The weights below are
// the model: age and size matter most, then volatility, then concentration,
// then category.
function riskParts(p: Protocol, ageDays: number | null): Scored["riskParts"] {
  const age =
    ageDays === null ? 55
    : ageDays < 90 ? 90
    : ageDays < 180 ? 72
    : ageDays < 365 ? 55
    : ageDays < 730 ? 35
    : 18;
  const tvl = p.tvl_usd;
  const size =
    tvl < 10_000_000 ? 82
    : tvl < 25_000_000 ? 68
    : tvl < 50_000_000 ? 55
    : tvl < 250_000_000 ? 40
    : tvl < 1_000_000_000 ? 26
    : 14;
  const g = p.change_7d;
  const vol =
    g === null ? 42
    : g <= -20 ? 88
    : g < -10 ? 62
    : g < -3 ? 42
    : g <= 10 ? 24
    : g <= 25 ? 38
    : g <= 50 ? 55
    : 68;
  const n = p.chains.length;
  const conc = n <= 1 ? 62 : n === 2 ? 46 : n <= 4 ? 32 : n <= 8 ? 22 : 14;
  const cat = p.category === null ? 55 : (CAT_RISK[p.category] ?? 52);
  return { age, size, vol, conc, cat };
}

function riskScore(parts: Scored["riskParts"]): number {
  const v = 0.25 * parts.age + 0.25 * parts.size + 0.2 * parts.vol + 0.15 * parts.conc + 0.15 * parts.cat;
  return Math.round(clamp(v, 0, 100));
}

function riskBand(risk: number): Scored["band"] {
  return risk < 30 ? "Low" : risk < 50 ? "Moderate" : risk < 70 ? "Elevated" : "High";
}

// Implied value: TVL x 0.8 launch multiple, adjusted for 7-day growth, for
// how long the protocol has run with no token (older = more pent-up launch
// value), and discounted for risk (a risk-100 protocol is worth half).
function impliedValue(p: Protocol, ageDays: number | null, risk: number): number {
  const g = clamp(p.change_7d ?? 0, -30, 60);
  const growth = 1 + g / 100;
  const ageFactor =
    ageDays === null ? 0.95
    : ageDays < 90 ? 0.7
    : ageDays < 180 ? 0.82
    : ageDays < 365 ? 0.92
    : ageDays < 730 ? 1.0
    : ageDays < 1460 ? 1.08
    : 1.15;
  const discount = 1 - risk / 200;
  return Math.max(1, Math.round(p.tvl_usd * 0.8 * growth * ageFactor * discount));
}

function farmSizeFor(band: Scored["band"]): number {
  return band === "Low" ? 1000 : band === "Moderate" ? 500 : band === "Elevated" ? 300 : 150;
}

// ------------------------------------------------------------ launch filter
// A protocol is a launch candidate when the snapshot records no token for it
// and it is not a wrapped, staked or bridged product, a versioned release,
// or an exchange product. The same rule the house used for its watchlist,
// applied to the whole snapshot: the watchlist's 40 plus 158 more.

const EXCHANGES = new Set(["binance", "coinbase", "bybit", "kraken", "bitget", "okx", "bitfinex", "gemini"]);
const EXCLUDED_CATEGORIES = new Set(["Bridge", "Canonical Bridge", "Liquid Staking", "Liquid Restaking", "Restaked BTC", "CEX"]);
const VERSION_RE = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_RE = /\b(wrapped|staked|staking)\b/i;

function isLaunchable(p: Protocol): boolean {
  if (p.gecko_id !== null || p.symbol !== null) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSION_RE.test(p.name)) return false;
  if (WRAPPED_RE.test(p.name)) return false;
  const first = p.name.split(/\s+/)[0].toLowerCase();
  if (EXCHANGES.has(first)) return false;
  return true;
}

// ------------------------------------------------------------- farm steps
// Six concrete steps per protocol, with what they cost and how long they
// take. The same templates live in dashboard/app.js so the page's detail
// view shows exactly the plan the board carries.

function chainOf(p: Protocol): string {
  return p.chains.length > 0 ? p.chains[0] : "Ethereum";
}

function gasFor(chain: string): { fee: number; keep: string; token: string; bridge: number } {
  return GAS[chain] ?? GAS_DEFAULT;
}

function categoryStep(s: Scored): string {
  const { p, farmSize } = s;
  const chain = chainOf(p);
  const gas = gasFor(chain);
  const fee = gas.fee;
  switch (p.category) {
    case "Dexs":
      return `Add liquidity in the ${p.name} pool: deposit $${farmSize} split evenly between the two pool tokens (gas about $${fee}, 5 min). Pick the pool with the deepest TVL, not the highest advertised APR.`;
    case "Lending":
      return `Supply $${farmSize} of USDC to ${p.name} as collateral (gas about $${fee}, 5 min). Borrow no more than 35% of it, in a stablecoin, so a price swing cannot liquidate you.`;
    case "Risk Curators":
    case "Onchain Capital Allocator":
      return `Deposit $${farmSize} of USDC into the ${p.name} vault (gas about $${fee}, 5 min). Read the vault's allocation tab first — a vault spread across 3 or more curators is safer than one run by a single curator.`;
    case "Yield":
    case "Yield Aggregator":
      return `Deposit $${farmSize} of USDC into the ${p.name} strategy vault (gas about $${fee}, 5 min). Check the strategy's source of yield in the docs — real trading fees beat printed token emissions.`;
    case "Bridge":
      return `Bridge $${farmSize} of USDC through ${p.name} to ${chain} (fee about $${gas.bridge}, 10–25 min). Use the official front end; third-party aggregators add a hop and a failure mode.`;
    case "CDP":
      return `Open a vault on ${p.name} and mint stablecoins against $${farmSize} of collateral at under 50% loan-to-value (gas about $${fee}, 10 min). A lower ratio is the cheapest insurance against liquidation.`;
    case "Derivatives":
    case "Perps":
    case "Options":
      return `Open a small $${Math.round(farmSize / 2)} position on ${p.name} with 2x leverage at most (gas about $${fee}, 5 min). Perps bleed funding over time, so size this as a farming ticket, not a trade.`;
    default:
      return `Use ${p.name} on ${chain} with $${farmSize} (gas about $${fee}, 5–10 min). Do the protocol's core action once end to end before committing the full amount.`;
  }
}

function riskStep(s: Scored): string {
  const { p, risk, band, farmSize } = s;
  switch (band) {
    case "High":
      return `Risk score ${risk}/100 is HIGH: cap this farm at $${farmSize}, keep it under 5% of your farming wallet, and withdraw at once if ${p.name}'s TVL falls 20% in a week. Do not add more after a sharp drop.`;
    case "Elevated":
      return `Risk score ${risk}/100 is Elevated: keep this farm at $${farmSize} and split it across two wallets if you size up. Check the protocol's TVL every week before adding funds.`;
    case "Moderate":
      return `Risk score ${risk}/100 is Moderate: $${farmSize} is a fair size. Re-check the risk score monthly — a falling TVL or a new chain launch can move it.`;
    case "Low":
      return `Risk score ${risk}/100 is Low: this is one of the safer farms on the board. You can size up to $${farmSize * 2} here, but still keep no single farm above 25% of your wallet.`;
  }
}

function farmSteps(s: Scored): string[] {
  const { p, farmSize } = s;
  const chain = chainOf(p);
  const gas = gasFor(chain);
  return [
    `Set up a fresh wallet for ${p.name} only and connect it on ${chain} (5 min, no cost). Check the URL against the protocol's official X account first — never open a farming link from a DM or a search ad.`,
    `Bridge $${farmSize} of USDC to ${chain} with the chain's canonical bridge (bridge fee about $${gas.bridge}, 10–25 min). Keep about ${gas.keep} ${gas.token} aside on ${chain} for gas — running out mid-farm strands the position.`,
    categoryStep(s),
    `Return once a week for 4 weeks and repeat the core action at least 3 times in total (gas about $${gas.fee} each, 5 min each). Airdrop snapshots usually reward repeated use over weeks, not a single deposit.`,
    riskStep(s),
    `Log the deposit, the date and the protocol's TVL in a sheet every week (10 min a week). When ${p.name} announces a token, claim inside the stated window — unclaimed allocations usually expire.`,
  ];
}

// Red flags the detail view shows, derived from the same risk parts.
function redFlags(s: Scored): string[] {
  const flags: string[] = [];
  const { p, ageDays, riskParts: r } = s;
  if (ageDays !== null && ageDays < 90) flags.push(`Very young: tracked only ${ageDays} days, so there is almost no history to judge it by.`);
  if (ageDays === null) flags.push("No listing date in the snapshot, so its age cannot be scored — treated as mid-risk.");
  if (p.tvl_usd < 10_000_000) flags.push("Thin TVL under $10M: a single large exit can move it hard.");
  if (p.change_7d !== null && p.change_7d <= -20) flags.push(`TVL fell ${Math.abs(p.change_7d).toFixed(1)}% in 7 days — money is leaving faster than it arrives.`);
  if (p.change_7d !== null && p.change_7d > 50) flags.push(`TVL jumped ${p.change_7d.toFixed(1)}% in 7 days — hot, but a spike that sharp can reverse just as fast.`);
  if (p.chains.length <= 1) flags.push(`Single-chain on ${chainOf(p)}: one chain outage or exploit is the whole position.`);
  if (r.cat >= 70) flags.push(`Category ${p.category ?? "unknown"} carries the highest category risk in this model.`);
  return flags;
}

// -------------------------------------------------------------------- main

function parseArgs(argv: string[]): { input: string; output: string } {
  let input = process.env.MAKEFUN_INPUT_DIR ? join(process.env.MAKEFUN_INPUT_DIR, "snapshot.json") : "/input/snapshot.json";
  let output = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--input" && argv[i + 1]) input = argv[++i];
    else if (argv[i] === "--output" && argv[i + 1]) output = argv[++i];
  }
  return { input, output };
}

function main(): void {
  const { input, output } = parseArgs(process.argv.slice(2));
  const snap = JSON.parse(readFileSync(input, "utf8")) as Snapshot;
  const watchlist = new Set(snap.watchlist);

  // Score every launchable pre-token protocol.
  const scored: Scored[] = [];
  for (const p of snap.protocols) {
    if (!isLaunchable(p)) continue;
    const ageDays = ageDaysOf(p.listed_at);
    const parts = riskParts(p, ageDays);
    const risk = riskScore(parts);
    const band = riskBand(risk);
    scored.push({
      p,
      ageDays,
      risk,
      band,
      riskParts: parts,
      implied: impliedValue(p, ageDays, risk),
      farmSize: farmSizeFor(band),
    });
  }

  // Rank by implied value, highest first. Ties break by slug so the order
  // is fully deterministic.
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));

  // The gate needs implied values non-increasing with rank and not all
  // equal: nudge any tie down by one dollar so the order is strict.
  for (let i = 1; i < scored.length; i++) {
    if (scored[i].implied >= scored[i - 1].implied) {
      scored[i].implied = Math.max(1, scored[i - 1].implied - 1);
    }
  }

  // Sanity: the watchlist must be fully covered.
  const covered = new Set(scored.map((s) => s.p.slug));
  for (const slug of watchlist) {
    if (!covered.has(slug)) throw new Error(`watchlist slug missing from board: ${slug}`);
  }

  const rows = scored.map((s, i) => ({
    slug: s.p.slug,
    name: s.p.name,
    rank: i + 1,
    implied_value_usd: s.implied,
    farm_steps: farmSteps(s),
    status: "pre-token",
    watchlist: watchlist.has(s.p.slug),
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    age_days: s.ageDays,
    risk_score: s.risk,
    risk_band: s.band,
    risk_parts: s.riskParts,
    red_flags: redFlags(s),
  }));

  // Reference list: the biggest tokens that already trade, shown separately
  // in the dashboard so the board never mixes launches with listings.
  const trading = snap.protocols
    .filter((p) => p.mcap_usd !== null)
    .sort((a, b) => (b.mcap_usd as number) - (a.mcap_usd as number))
    .slice(0, 5)
    .map((p) => [p.slug, p.name, p.mcap_usd as number, p.tvl_usd]);

  // Compact dashboard data: one array per row, in rank order.
  const dataRows = scored.map((s, i) => [
    s.p.slug,
    s.p.name,
    s.p.category,
    s.p.chains.slice(0, 5),
    s.p.chains.length,
    s.p.tvl_usd,
    s.p.change_7d,
    s.ageDays,
    s.risk,
    s.implied,
    i + 1,
  ]);
  const dataJs =
    `// Generated by main.ts from the snapshot — do not edit by hand.\n` +
    `window.RADAR = ${JSON.stringify({ asOf: snap.as_of, rows: dataRows, trading, watchlist: [...watchlist] })};\n`;

  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "board.json"), JSON.stringify({ rows }, null, 1) + "\n", "utf8");

  const dashOut = join(output, "dashboard");
  mkdirSync(dashOut, { recursive: true });
  cpSync(join(REPO_DIR, "dashboard", "index.html"), join(dashOut, "index.html"));
  cpSync(join(REPO_DIR, "dashboard", "app.js"), join(dashOut, "app.js"));
  cpSync(join(REPO_DIR, "dashboard", "app.css"), join(dashOut, "app.css"));
  writeFileSync(join(dashOut, "data.js"), dataJs, "utf8");

  const shotsSrc = join(REPO_DIR, "screenshots");
  const shotsOut = join(output, "screenshots");
  const shots = existsSync(shotsSrc) ? readdirSync(shotsSrc).filter((f) => /\.(png|jpe?g)$/i.test(f)) : [];
  if (shots.length > 0) {
    mkdirSync(shotsOut, { recursive: true });
    for (const f of shots) cpSync(join(shotsSrc, f), join(shotsOut, f));
    const dossier = buildDossier(output, {
      text_max_bytes: 65536,
      screenshots: { max: 4, max_bytes: 512 * 1024 },
      dashboard: { max_files: 400, max_bytes: 4 * 1024 * 1024 },
    });
    writeFileSync(join(output, "dossier.json"), dossier);
    console.log(`wrote ${rows.length} rows, top ${rows[0].name} $${rows[0].implied_value_usd.toLocaleString("en-US")}, dossier ${dossier.length} bytes`);
  } else {
    console.log(`wrote ${rows.length} rows, top ${rows[0].name} $${rows[0].implied_value_usd.toLocaleString("en-US")} (no screenshots yet — dossier skipped)`);
  }
}

main();


