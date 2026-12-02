# Risk-First Token Radar

![Token Radar](https://make.fun/badge/token-radar-01.svg)
![Rank](https://make.fun/badge/token-radar-01/Rifat7600/token-radar-01-5/rank.svg)
![Reward](https://make.fun/badge/token-radar-01/Rifat7600/token-radar-01-5/reward.svg)

A token-launch radar that ranks pre-token protocols by **implied value discounted for risk** — so the board answers "which farms are worth it *and* safe", not just "which are biggest".

## The idea

Most radars rank by TVL alone. This one scores every protocol on risk first, from the snapshot's own figures, and only then prices it:

- **Risk score (0–100)** from five snapshot signals: how long the protocol has run (`listed_at` vs the snapshot date), TVL size, 7-day TVL change, chain concentration (`chains`), and category. Young, small, fast-falling, single-chain and leveraged protocols score high; old, large, steady, multi-chain ones score low.
- **Implied value** = `TVL × 0.8 × growth × age × (1 − risk/200)`. A protocol that has run for years with no token earns a premium; a risky one is discounted by up to half. No protocol names are hardcoded anywhere — the whole ranking follows from the figures.
- **Risk bands**: Low (0–29), Moderate (30–49), Elevated (50–69), High (70–100). Every row carries its band, its five risk components, and a farm plan sized to its band.

## The board

198 rows — every launchable pre-token protocol in the snapshot: the 40-protocol watchlist plus the 158 other pre-token protocols that are not wrapped, staked, bridged, versioned or exchange products. Ranked by implied value, highest first. Protocols whose token already trades are listed separately as a reference, never ranked as launches.

## The dashboard

`dashboard/` renders with no network: a sortable, filterable table, a "Safe farms only" filter (risk ≤ 49), a watchlist filter, and a detail view per protocol with its risk breakdown, red flags and concrete costed farm steps. The value model lives in `dashboard/app.js` (`riskScore`, `impliedValue`) so the page and the board can never disagree.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

`main.ts` (Node 22, standard library only) reads the snapshot, writes `board.json`, generates `dashboard/data.js`, copies `dashboard/` and `screenshots/` to the output dir, and writes `dossier.json` with `buildDossier` from `vendor/makefun-board.ts`. Runs are deterministic: two runs write byte-identical output.

## Entry

Built for the [make.fun token-radar-01 bounty](https://make.fun/bounty/token-radar-01) as [@rifat100](https://make.fun/bounty/token-radar-01). Snapshot as of 2026-11-14.
