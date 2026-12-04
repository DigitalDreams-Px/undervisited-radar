# Undervisited Radar

[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/DigitalDreams-Px/undervisited-radar/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/DigitalDreams-Px/undervisited-radar/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

Entry for the [Undervisited Radar: Rank the Next Roblox Breakout](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4) bounty on make.fun.

## What it does

`main.ts` (Node 22, standard library only, no network) reads one snapshot of
Roblox game records from `/input/<id>.in` — or from stdin when `/input` is
absent — and writes a ranked shortlist of at most 10 game ids to
`/output/<id>.out` as `{"ranked": [...]}`: the games under 25,000 total visits
most likely to pass 100,000 visits within the following 30 days.

## Approach

- **Despike first.** A one-day spike that fades the next day (or a huge last
  day) is replaced by the median of the other days, so a viral afternoon
  cannot masquerade as growth. A mild 3x-median cap remains as a safety net.
- **Robust trend.** A Theil–Sen fit of `log(daily + 1)` over the 14 days gives
  each game's growth rate, resistant to noisy days. The fit is blended 70/30
  with the last-7-days slope, so a trend that already turned is trusted less.
- **Forward projection.** Daily visits are projected 30 days out with the
  slope damped to 65% (observed growth decays in the future) and compared
  with the visits still needed to reach 100,000. A logistic turns that ratio
  into a breakout probability.
- **Quality as staying power.** Favourites share and average session length
  scale the effective slope: sticky games keep growing, forgettable ones
  stall. Games older than 60 days never broke out in any practice week, so
  they are excluded; brand-new games (at most 2 days of history) are judged
  on launch level, with a first day around 600–1,600 visits the promising
  band.
- **Week-type gate.** The median slope of the big established games measures
  platform drift. In a dead week (drift at or below −0.018) the bar rises to
  0.83, so the program usually answers with an empty list instead of
  guessing — an empty list is the only passing answer when nothing breaks out.
- **Short, selective lists.** Only games at probability 0.38 or higher are
  listed, likeliest first. Under the nDCG-style score, a wrong pick costs
  points, so a short list beats ranking everything high.

## Practice results

On the kit's 13 public examples (12 practice snapshots + the brief's
example), checked with the kit's own checker: **13/13 pass, total score
10.28 / 13**. Quiet weeks 0.47–1.00, normal weeks 0.60–0.64, viral weeks
0.63–0.80, dead weeks 1.00 (empty list). Deterministic (byte-identical
output across runs) and ~0.2 s per case, well inside the 2 s cap.
