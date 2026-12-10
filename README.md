# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/jajal-byte/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/jajal-byte/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar built for make.fun from the sealed DefiLlama snapshot. It scores 198 pre-token board rows, covers all 40/40 watchlist protocols, and ranks by implied value using tokened-peer category multiples blended with a size curve and prior-centered growth/age adjustments.

On this snapshot, leave-one-out cross-conformal 80% ranges covered 82.81% of the 128 already-tokened peers. Median absolute log10 error was 0.593 (typical miss ×3.92), median prediction/actual was 1.024, and 28.13% of predictions landed within 2×. The flat global-multiple baseline had 0.705 median error; the fitted model reduced that error by 15.91%. The conformal median range width is ×130.45, reflecting the wide dispersion in peer token values. A 200-shuffle placebo gave p=0.010 (median shuffled error 0.787).

The independently refitted LOO adjustment ablation had median error / within-2× share: base only 0.620 / 25.78%; growth only 0.615 / 27.34%; age only 0.624 / 26.56%; both 0.593 / 28.13%.

Leakage-audited, stratified five-fold odds scored AUC 0.777, Brier 0.1903, and 0.038 calibration error using pre-token features. Adding mcap-positive yielded 0.840 / 0.1634; adding gecko_id yielded 0.859 / 0.1539; adding symbol yielded 1.000 / 0.0130, a tautology because symbol is part of the recorded-token label. Those post-token fields are excluded from production odds. The snapshot-derived age-cohort hazard anchor has a board mean of 23.95%; it approximates cross-sectional prevalence and is not observed launch timing. Odds are ranking aids, not launch forecasts.

Farm EV assumes a $5,000 reference wallet, a 5% airdrop pool, and a TVL-diluted share capped at 0.05% of that pool; estimated gas is subtracted, and active hours are 1.6 plus 10 minutes per cadence week. At $5,000, median estimated net return was $1.59/hour and 123 of 198 rows were positive. Capital at risk is excluded, ranges can be wide, and no reward is assured.
## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
