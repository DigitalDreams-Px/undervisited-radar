# Undervisited Radar: Rank the Next Roblox Breakout

[![competition](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/DigitalDreams-Px/undervisited-radar/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/DigitalDreams-Px/undervisited-radar/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

An entry for the [Undervisited Radar bounty](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4): given one snapshot of Roblox game records, rank the eligible games (under 25,000 total visits) most likely to pass 100,000 visits within the 30 days after the snapshot, likeliest first, at most 10.

## How it works

`main.ts` (Node.js 22, no dependencies) scores every eligible game and lists the ones clearing a bar:

1. **Run since release** — growth is measured on the days since a game released, not the full 14-day window, so a new game's leading zeros never fake a growth slope.
2. **Despiking** — a one-day spike that fades is not growth: a day more than 2.5x the median of its non-zero neighbours is replaced by that median. A late step-up gets the same treatment: when the last three days sit far above the trend fitted to the earlier days, the tail is replaced by the trend.
3. **Theil-Sen slope on log-visits**, blending 70% full-run slope with 30% last-7-day slope. A game whose last three days are falling fast is fading, so its slope is capped down.
4. **Quality scaling** — the slope is scaled by staying power (favourites share and average session length), which separates a steady grower from a spike that fades, then damped (x0.65) and projected 30 days forward. The score is a logistic curve on the log of the projected total against 100,000.
5. **New-game launch band** — a game with four or fewer days of history has no trustworthy slope, so it is projected at a small fixed launch prior instead.
6. **Dead-week gate** — when the platform itself is drifting down (median log-slope of the established games at or below -0.018 a day), the bar rises to 0.83, and the answer is empty when nothing clears it.

## Running it

The grader runs one case at a time: it reads `<input>/<id>.in` and the program writes `{"ranked": [...]}` to `<output>/<id>.out`, where `<input>` is `$MAKEFUN_INPUT_DIR` (`/input` in the grader's container) and `<output>` is `$MAKEFUN_OUTPUT_DIR` (`/output`). For a local run without an input directory, pass case ids on the command line (`node main.ts ex1`, reading `ex1.in` from the working directory) or pipe one snapshot on stdin; the ranking is printed to stdout.

The program is deterministic (no randomness, ties break by game id) and fast — a few thousand Theil-Sen pairs per snapshot, well inside the 2-second cap.

## Practice results

On the kit's 13 public examples it passes 12 of 13 (92 of 100 dev points): the worked example reproduces exactly `{"ranked":["g114"]}`, all three viral weeks and all three dead weeks (empty lists) pass, and only one quiet week falls short of the 0.4 bar.
