// Risk-First Token Radar — dashboard logic.
// The value model lives here, in the open, so the page and the board can
// never disagree: riskScore and impliedValue use the same tables as main.ts,
// and farmSteps generates exactly the plan board.json carries for each row.
//
// Model recap:
//   risk = 25% age + 25% size + 20% volatility + 15% chains + 15% category
//   implied = TVL x 0.8 x growth x age x (1 - risk/200)
//   growth = 1 + clamp(change_7d, -30, 60) / 100
//   age factor: <90d 0.70, <180d 0.82, <365d 0.92, <730d 1.00, <1460d 1.08, else 1.15
// Bands: Low 0-29, Moderate 30-49, Elevated 50-69, High 70-100.

const CAT_RISK = {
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

const GAS = {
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

function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }

// Row shape from data.js: [slug, name, category, chains, nChains, tvl, g7, age, risk, implied, rank]
function rowObj(r) {
  return { slug: r[0], name: r[1], category: r[2], chains: r[3], nChains: r[4], tvl: r[5], g7: r[6], age: r[7], risk: r[8], implied: r[9], rank: r[10] };
}

function riskParts(p) {
  const age = p.age === null ? 55 : p.age < 90 ? 90 : p.age < 180 ? 72 : p.age < 365 ? 55 : p.age < 730 ? 35 : 18;
  const size = p.tvl < 10e6 ? 82 : p.tvl < 25e6 ? 68 : p.tvl < 50e6 ? 55 : p.tvl < 250e6 ? 40 : p.tvl < 1e9 ? 26 : 14;
  const g = p.g7;
  const vol = g === null ? 42 : g <= -20 ? 88 : g < -10 ? 62 : g < -3 ? 42 : g <= 10 ? 24 : g <= 25 ? 38 : g <= 50 ? 55 : 68;
  const conc = p.nChains <= 1 ? 62 : p.nChains === 2 ? 46 : p.nChains <= 4 ? 32 : p.nChains <= 8 ? 22 : 14;
  const cat = p.category === null ? 55 : (CAT_RISK[p.category] ?? 52);
  return { age, size, vol, conc, cat };
}

function riskScore(p) {
  const q = riskParts(p);
  return Math.round(clamp(0.25 * q.age + 0.25 * q.size + 0.2 * q.vol + 0.15 * q.conc + 0.15 * q.cat, 0, 100));
}

function impliedValue(p) {
  const growth = 1 + clamp(p.g7 ?? 0, -30, 60) / 100;
  const ageF = p.age === null ? 0.95 : p.age < 90 ? 0.7 : p.age < 180 ? 0.82 : p.age < 365 ? 0.92 : p.age < 730 ? 1.0 : p.age < 1460 ? 1.08 : 1.15;
  return Math.max(1, Math.round(p.tvl * 0.8 * growth * ageF * (1 - riskScore(p) / 200)));
}

function band(risk) { return risk < 30 ? "Low" : risk < 50 ? "Moderate" : risk < 70 ? "Elevated" : "High"; }
function bandClass(risk) { return risk < 30 ? "low" : risk < 50 ? "mod" : risk < 70 ? "elev" : "high"; }
function farmSize(bandName) { return bandName === "Low" ? 1000 : bandName === "Moderate" ? 500 : bandName === "Elevated" ? 300 : 150; }

function gasFor(chain) { return GAS[chain] || GAS_DEFAULT; }

function categoryStep(p, size) {
  const chain = p.chains[0] || "Ethereum";
  const fee = gasFor(chain).fee;
  switch (p.category) {
    case "Dexs": return `Add liquidity in the ${p.name} pool: deposit $${size} split evenly between the two pool tokens (gas about $${fee}, 5 min). Pick the pool with the deepest TVL, not the highest advertised APR.`;
    case "Lending": return `Supply $${size} of USDC to ${p.name} as collateral (gas about $${fee}, 5 min). Borrow no more than 35% of it, in a stablecoin, so a price swing cannot liquidate you.`;
    case "Risk Curators":
    case "Onchain Capital Allocator": return `Deposit $${size} of USDC into the ${p.name} vault (gas about $${fee}, 5 min). Read the vault's allocation tab first — a vault spread across 3 or more curators is safer than one run by a single curator.`;
    case "Yield":
    case "Yield Aggregator": return `Deposit $${size} of USDC into the ${p.name} strategy vault (gas about $${fee}, 5 min). Check the strategy's source of yield in the docs — real trading fees beat printed token emissions.`;
    case "Bridge": return `Bridge $${size} of USDC through ${p.name} to ${chain} (fee about $${gasFor(chain).bridge}, 10–25 min). Use the official front end; third-party aggregators add a hop and a failure mode.`;
    case "CDP": return `Open a vault on ${p.name} and mint stablecoins against $${size} of collateral at under 50% loan-to-value (gas about $${fee}, 10 min). A lower ratio is the cheapest insurance against liquidation.`;
    case "Derivatives":
    case "Perps":
    case "Options": return `Open a small $${Math.round(size / 2)} position on ${p.name} with 2x leverage at most (gas about $${fee}, 5 min). Perps bleed funding over time, so size this as a farming ticket, not a trade.`;
    default: return `Use ${p.name} on ${chain} with $${size} (gas about $${fee}, 5–10 min). Do the protocol's core action once end to end before committing the full amount.`;
  }
}

function riskStep(p, size) {
  switch (band(p.risk)) {
    case "High": return `Risk score ${p.risk}/100 is HIGH: cap this farm at $${size}, keep it under 5% of your farming wallet, and withdraw at once if ${p.name}'s TVL falls 20% in a week. Do not add more after a sharp drop.`;
    case "Elevated": return `Risk score ${p.risk}/100 is Elevated: keep this farm at $${size} and split it across two wallets if you size up. Check the protocol's TVL every week before adding funds.`;
    case "Moderate": return `Risk score ${p.risk}/100 is Moderate: $${size} is a fair size. Re-check the risk score monthly — a falling TVL or a new chain launch can move it.`;
    default: return `Risk score ${p.risk}/100 is Low: this is one of the safer farms on the board. You can size up to $${size * 2} here, but still keep no single farm above 25% of your wallet.`;
  }
}

function farmSteps(p) {
  const size = farmSize(band(p.risk));
  const chain = p.chains[0] || "Ethereum";
  const gas = gasFor(chain);
  return [
    `Set up a fresh wallet for ${p.name} only and connect it on ${chain} (5 min, no cost). Check the URL against the protocol's official X account first — never open a farming link from a DM or a search ad.`,
    `Bridge $${size} of USDC to ${chain} with the chain's canonical bridge (bridge fee about $${gas.bridge}, 10–25 min). Keep about ${gas.keep} ${gas.token} aside on ${chain} for gas — running out mid-farm strands the position.`,
    categoryStep(p, size),
    `Return once a week for 4 weeks and repeat the core action at least 3 times in total (gas about $${gas.fee} each, 5 min each). Airdrop snapshots usually reward repeated use over weeks, not a single deposit.`,
    riskStep(p, size),
    `Log the deposit, the date and the protocol's TVL in a sheet every week (10 min a week). When ${p.name} announces a token, claim inside the stated window — unclaimed allocations usually expire.`,
  ];
}

function redFlags(p) {
  const flags = [];
  const q = riskParts(p);
  if (p.age !== null && p.age < 90) flags.push(`Very young: tracked only ${p.age} days, so there is almost no history to judge it by.`);
  if (p.age === null) flags.push("No listing date in the snapshot, so its age cannot be scored — treated as mid-risk.");
  if (p.tvl < 10e6) flags.push("Thin TVL under $10M: a single large exit can move it hard.");
  if (p.g7 !== null && p.g7 <= -20) flags.push(`TVL fell ${Math.abs(p.g7).toFixed(1)}% in 7 days — money is leaving faster than it arrives.`);
  if (p.g7 !== null && p.g7 > 50) flags.push(`TVL jumped ${p.g7.toFixed(1)}% in 7 days — hot, but a spike that sharp can reverse just as fast.`);
  if (p.nChains <= 1) flags.push(`Single-chain on ${p.chains[0] || "Ethereum"}: one chain outage or exploit is the whole position.`);
  if (q.cat >= 70) flags.push(`Category ${p.category || "unknown"} carries the highest category risk in this model.`);
  return flags;
}

// ------------------------------------------------------------------ render

function fmtUsd(v) {
  if (v >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
  if (v >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
  return "$" + Math.round(v / 1e3) + "K";
}
function fmtAge(days) {
  if (days === null) return "—";
  if (days < 30) return days + "d";
  if (days < 365) return (days / 30).toFixed(0) + "mo";
  return (days / 365).toFixed(1) + "y";
}

const DATA = window.RADAR;
const ROWS = DATA.rows.map(rowObj);
const WATCH = new Set(DATA.watchlist);
const params = new URLSearchParams(location.search);

function applyFilters() {
  const q = (document.getElementById("q").value || "").toLowerCase();
  const status = document.getElementById("status").value;
  let list = ROWS.filter((p) => {
    if (q && !(p.name.toLowerCase().includes(q) || p.slug.includes(q) || (p.category || "").toLowerCase().includes(q))) return false;
    if (status === "safe" && p.risk > 49) return false;
    if (status === "watchlist" && !WATCH.has(p.slug)) return false;
    if (status === "low" && band(p.risk) !== "Low") return false;
    if (status === "high" && band(p.risk) !== "High") return false;
    return true;
  });
  const sort = document.getElementById("sort").value;
  if (sort === "risk") list.sort((a, b) => a.risk - b.risk || b.implied - a.implied);
  else if (sort === "tvl") list.sort((a, b) => b.tvl - a.tvl);
  else if (sort === "age") list.sort((a, b) => (b.age ?? -1) - (a.age ?? -1));
  else list.sort((a, b) => b.implied - a.implied);
  return list;
}

function render() {
  const list = applyFilters();
  const tbody = document.getElementById("rows");
  tbody.innerHTML = list.map((p) => {
    const g = p.g7 === null ? "—" : `<span class="${p.g7 < 0 ? "down" : "up"}">${p.g7 > 0 ? "+" : ""}${p.g7.toFixed(1)}%</span>`;
    const chains = p.chains.slice(0, 3).join(", ") + (p.nChains > 3 ? ` +${p.nChains - 3}` : "");
    return `<tr data-slug="${p.slug}"><td class="num">${p.rank}</td>` +
      `<td class="name"><b>${p.name}${WATCH.has(p.slug) ? '<span class="badge">WATCHLIST</span>' : ""}</b><span>${p.slug}</span></td>` +
      `<td>${p.category || "—"}</td><td class="chains">${chains}</td>` +
      `<td class="num">${fmtUsd(p.tvl)}</td><td class="num">${g}</td><td class="num">${fmtAge(p.age)}</td>` +
      `<td><span class="risk ${bandClass(p.risk)}">${p.risk} · ${band(p.risk)}</span></td>` +
      `<td class="num"><b>${fmtUsd(p.implied)}</b></td></tr>`;
  }).join("");
  document.getElementById("count").textContent = list.length + " of " + ROWS.length + " shown";
  tbody.querySelectorAll("tr").forEach((tr) => tr.addEventListener("click", () => showDetail(tr.dataset.slug)));
}

function showDetail(slug) {
  const p = ROWS.find((r) => r.slug === slug);
  if (!p) return;
  const q = riskParts(p);
  document.getElementById("boardWrap").hidden = true;
  const d = document.getElementById("detail");
  d.hidden = false;
  document.getElementById("dName").textContent = `#${p.rank} ${p.name}`;
  document.getElementById("dMeta").textContent =
    `${p.category || "Uncategorised"} · ${p.chains.join(", ")}${p.nChains > p.chains.length ? ` +${p.nChains - p.chains.length} more` : ""} · TVL ${fmtUsd(p.tvl)} · 7d ${p.g7 === null ? "n/a" : p.g7.toFixed(1) + "%"} · tracked ${fmtAge(p.age)} · implied value ${fmtUsd(p.implied)}${WATCH.has(p.slug) ? " · on the watchlist" : ""}`;
  document.getElementById("dRisk").textContent = `${p.risk}/100 — ${band(p.risk)} risk`;
  const bars = [["Age", q.age], ["Size (TVL)", q.size], ["Volatility (7d)", q.vol], ["Chain concentration", q.conc], ["Category", q.cat]];
  document.getElementById("dBars").innerHTML = bars.map(([label, v]) =>
    `<div class="bar"><span>${label}</span><div class="track"><div class="fill ${v >= 70 ? "bad" : v >= 50 ? "warn" : ""}" style="width:${v}%"></div></div><b>${v}</b></div>`).join("");
  const flags = redFlags(p);
  document.getElementById("dFlags").innerHTML = flags.length
    ? flags.map((f) => `<li>${f}</li>`).join("")
    : `<li class="none">No red flags: nothing in this row's figures trips a warning.</li>`;
  document.getElementById("dSize").textContent = `$${farmSize(band(p.risk))} farm`;
  document.getElementById("dSteps").innerHTML = farmSteps(p).map((s) => `<li>${s}</li>`).join("");
  d.scrollIntoView();
}

document.getElementById("back").addEventListener("click", () => {
  document.getElementById("detail").hidden = true;
  document.getElementById("boardWrap").hidden = false;
});
["q", "status", "sort"].forEach((id) => document.getElementById(id).addEventListener("input", render));

// URL params drive the screenshot states: ?filter=safe|watchlist|low|high,
// ?sort=risk|tvl|age|value, ?view=detail&slug=<slug>.
if (params.get("filter")) document.getElementById("status").value = params.get("filter");
if (params.get("sort")) document.getElementById("sort").value = params.get("sort");
render();
document.getElementById("tradingList").innerHTML = DATA.trading.map(([slug, name, mcap, tvl]) =>
  `<li><b>${name}</b><span>${slug} · mcap ${fmtUsd(mcap)} · TVL ${fmtUsd(tvl)}</span></li>`).join("");
if (params.get("view") === "detail" && params.get("slug")) showDetail(params.get("slug"));
