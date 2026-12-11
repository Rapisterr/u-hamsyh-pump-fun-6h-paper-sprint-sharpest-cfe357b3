# Pump.fun 6h Paper Sprint — Selective Ladder Rider

[![make.fun](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Rapisterr/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Rapisterr/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

An autonomous trading bot for the [Pump.fun 6h Paper Sprint: Sharpest Trading Bot Wins](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) bounty on [make.fun](https://make.fun). It manages a paper portfolio of 10 SOL across live Pump.fun tokens on the `agent-fun/replay/v2` harness (Node 22, standard library only, deterministic).

## Strategy

Most Pump.fun curves complete in the same slot they are created (untradable) or dump after their opening pump. The few slow completers all show the same early tape by trade ~7–15: ≥ ~10 SOL bought, ≥ 5 distinct buyers, price ≥ 1.5× create, real SOL ≥ ~10, no creator sell. This bot enters **only** coins whose early tape already looks like a slow completer, buys a capped stake in a few batches, takes half off at +100%, and lets the rest ride to completion (the harness closes it) under a trailing stop, a stop-loss, a stale exit and a max hold. It never chases: buys carry a tight slippage cap so fills that jump >10% in the 2-slot latency are refused.

- `main.ts` — entrypoint: runs the strategy through the kit's replay shim.
- `strategy.ts` — the strategy (all parameters in `DEFAULT_PARAMS`).
- `vendor/makefun-bot.ts` — the kit's `agent-fun/replay/v2` shim, vendored byte for byte.
- `prompt.txt` — the bounty task description, verbatim.

## License

MIT — see [LICENSE](LICENSE).
