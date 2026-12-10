# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/jajal-byte/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/jajal-byte/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar built for make.fun: it estimates every pre-token protocol in the sealed DefiLlama snapshot from its tokened peers, then ranks by implied value with an uncertainty range that spans the category interquartile multiple width in log space around the implied value, plus a concrete costed farm plan. Launch odds use stated age, TVL, weekly growth, and shrunk category-tokenization coefficients; the intercept is calibrated so the board mean is 30%. Odds are a ranking aid, not a forecast. The peer validation on this snapshot has 128 leave-one-out cases, median absolute log10 error 0.6 (typical miss about 4.0×), median prediction/actual ratio 0.937, 28.13% within 2×, 46.88% range coverage, and odds proxy AUC 0.656. The AUC is a proxy sanity check distinguishing already-tokened from pre-token records, not forecast accuracy.

Farm economics assume a farmer captures 0.0005% of launch value, weighted by launch odds; plan time is 1.7 setup hours plus 20 minutes per cadence week, and gas uses approximate chain-tier costs. Capital at risk is excluded, and negative estimated returns are retained.
## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
