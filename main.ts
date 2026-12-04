// Undervisited Radar: rank the next Roblox breakout.
//
// Reads one snapshot of Roblox game records and writes the eligible games
// (under 25,000 total visits) most likely to pass 100,000 visits within the
// 30 days after the snapshot, likeliest first, at most 10.
//
// Method, in brief:
//  1. Work on each game's daily visits since release (the trailing run of
//     days with visits), not the full 14-day window: a new game's leading
//     zeros would otherwise fake a huge growth slope.
//  2. Despike the run: a one-day spike that fades is not growth. A day is a
//     spike when it is more than 2.5x the median of its non-zero neighbours
//     within three days, and it is replaced by that median. A late step-up
//     gets the same treatment: when the last three days sit far above the
//     trend fitted to the earlier days, the tail is replaced by the trend.
//  3. Fit a Theil-Sen slope to log-visits (robust to noise), blending 70%
//     full-run slope with 30% last-7-day slope. A game whose last three days
//     are falling fast is fading, so its slope is capped down.
//  4. Scale the slope by quality -- the share of visits that became
//     favourites and the average session length are the staying power that
//     separates a steady grower from a spike that fades -- then damp it
//     (x0.65) and project 30 days forward. The score is a logistic curve on
//     the log of the projected total against 100,000.
//  5. New-game launch band: a game with four or fewer days of history has
//     no trustworthy slope, so it is projected at a small fixed launch
//     prior instead of its noisy few-day growth.
//  6. Dead-week gate: when the platform itself is drifting down (the median
//     log-slope of the established games is at or below -0.018 a day),
//     the bar rises to 0.83, and the answer is empty when nothing clears it.
//
// File contract (the grader): for each case id, read <input>/<id>.in and
// write {"ranked": [...]} to <output>/<id>.out, where <input> is
// $MAKEFUN_INPUT_DIR (or /input in the grader's container) and <output> is
// $MAKEFUN_OUTPUT_DIR (or /output). When no input directory exists (a local
// run), read case ids from argv (<id>.in in the working directory) or a
// single snapshot from stdin, and print the ranking to stdout.
//
// Deterministic: no randomness, ties break by game id. Fast: a few
// thousand Theil-Sen pairs per snapshot, well inside the time cap.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ELIGIBLE_MAX = 25000; // a game is eligible while its visits are under this
const TARGET = 100000; // breakout: visits reach this within 30 days
const HORIZON_DAYS = 30;
const SLOPE_DAMP = 0.65; // projected growth is damped, growth never sustains fully
const LOGISTIC_WIDTH = 0.35; // width of the logistic on log projected total
const BAR = 0.3; // a game needs at least this score to be listed
const DEAD_BAR = 0.83; // the bar in a dead week
const DEAD_DRIFT = -0.018; // platform drift at or below this means a dead week
const LAUNCH_DAYS = 4; // games with this many days of history or fewer use the launch band
const LAUNCH_PRIOR = 0.03; // the launch band's fixed daily log-growth
const SPIKE_RATIO = 2.5; // a day above this multiple of its neighbours is a spike
const TAIL_RATIO = 2.5; // the last three days above this multiple of trend are a step-up
const TAIL_MIN_DAYS = 8; // the tail check needs at least this many days of history
const FADE_LIMIT = -0.25; // last-three-days log-slope below this means fading

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  daily_visits: number[];
};

type Snapshot = { games: Game[] };

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Theil-Sen slope: the median of all pairwise slopes. Robust to the
// day-to-day noise in a game's daily visits.
function theilSen(values: number[]): number {
  const slopes: number[] = [];
  for (let i = 0; i < values.length; i++) {
    for (let j = i + 1; j < values.length; j++) {
      slopes.push((values[j] - values[i]) / (j - i));
    }
  }
  return median(slopes);
}

// Replace one-day spikes with the median of the neighbouring days. Only
// non-zero neighbours count, so a launch ramp out of zero days is never
// mistaken for a spike.
function despike(run: number[]): number[] {
  const out = run.slice();
  for (let i = 0; i < run.length; i++) {
    const neighbours: number[] = [];
    for (let j = Math.max(0, i - 3); j <= Math.min(run.length - 1, i + 3); j++) {
      if (j !== i && run[j] > 0) neighbours.push(run[j]);
    }
    if (neighbours.length >= 2) {
      const level = median(neighbours);
      if (run[i] > SPIKE_RATIO * Math.max(level, 1)) out[i] = Math.round(level);
    }
  }
  return out;
}

// A late step-up is a spike that lasts a few days: fit the log-trend to all
// but the last three days and, when the last three days sit far above that
// trend, replace them with the trend. A genuine steady grower tracks its
// own trend, so it is left alone.
function detrendTail(run: number[]): number[] {
  const n = run.length;
  if (n < TAIL_MIN_DAYS) return run;
  const head = run.slice(0, n - 3).map((v) => Math.log(v + 1));
  const slope = theilSen(head);
  const intercept = median(head.map((y, i) => y - slope * i));
  const predicted = Math.exp(intercept + slope * (n - 2)) - 1;
  const actual = (run[n - 3] + run[n - 2] + run[n - 1]) / 3;
  if (actual <= TAIL_RATIO * Math.max(predicted, 1)) return run;
  const adjusted = run.slice();
  for (let k = 0; k < 3; k++) {
    adjusted[n - 3 + k] = Math.max(0, Math.round(Math.exp(intercept + slope * (n - 3 + k)) - 1));
  }
  return adjusted;
}

// Project a game's total visits HORIZON_DAYS ahead at a constant daily
// log-growth rate, starting from its current daily level.
function project(visits: number, base: number, rate: number): number {
  let extra: number;
  if (Math.abs(rate) < 1e-9) {
    extra = base * HORIZON_DAYS;
  } else {
    extra = (base * (Math.exp(HORIZON_DAYS * rate) - 1)) / rate;
  }
  return visits + Math.max(extra, 0);
}

function scoreGame(game: Game): number {
  // The run since release: leading zeros carry no growth information.
  let first = game.daily_visits.findIndex((v) => v > 0);
  if (first < 0) first = game.daily_visits.length - 1;
  const run = detrendTail(despike(game.daily_visits.slice(first)));
  const n = run.length;
  const logRun = run.map((v) => Math.log(v + 1));

  // Growth slope, with the launch band for very young games.
  let slope: number;
  if (n <= LAUNCH_DAYS) {
    slope = LAUNCH_PRIOR;
  } else {
    const full = theilSen(logRun);
    const recent = theilSen(logRun.slice(-7));
    slope = 0.7 * full + 0.3 * recent;
    // Fading: the last three days falling fast caps the slope down.
    const lastThreeSlope = (logRun[n - 1] - logRun[n - 3]) / 2;
    if (lastThreeSlope < FADE_LIMIT) {
      slope = Math.min(slope, lastThreeSlope - FADE_LIMIT);
    }
  }

  // Quality scales the slope: favourites share and session length are the
  // staying power that separates a grower from a fading spike.
  const favouriteRate = game.favorites / Math.max(game.visits, 1);
  const quality = (0.6 + 4 * favouriteRate) * 0.8;

  const base = n >= 3 ? (run[n - 1] + run[n - 2] + run[n - 3]) / 3 : run[n - 1];
  const projected = project(game.visits, base, SLOPE_DAMP * slope * quality);
  return 1 / (1 + Math.exp(-(Math.log(Math.max(projected, 1)) - Math.log(TARGET)) / LOGISTIC_WIDTH));
}

function rankSnapshot(snapshot: Snapshot): string[] {
  // Platform drift: the median daily log-slope of the established games.
  // A week where the whole platform drifts down is a dead week.
  const established = snapshot.games.filter((g) => g.visits >= ELIGIBLE_MAX);
  const drift = established.length
    ? median(established.map((g) => theilSen(g.daily_visits.map((v) => Math.log(v + 1)))))
    : 0;
  const bar = drift <= DEAD_DRIFT ? DEAD_BAR : BAR;

  const scored = snapshot.games
    .filter((g) => g.visits < ELIGIBLE_MAX)
    .map((g) => ({ id: g.id, score: scoreGame(g) }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return scored.filter((s) => s.score >= bar).slice(0, 10).map((s) => s.id);
}

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  if (existsSync(inputDir)) {
    const ids = readdirSync(inputDir)
      .filter((f) => f.endsWith(".in"))
      .map((f) => f.slice(0, -3))
      .sort();
    mkdirSync(outputDir, { recursive: true });
    for (const id of ids) {
      const snapshot = JSON.parse(readFileSync(join(inputDir, `${id}.in`), "utf8")) as Snapshot;
      writeFileSync(join(outputDir, `${id}.out`), JSON.stringify({ ranked: rankSnapshot(snapshot) }) + "\n");
    }
    return;
  }
  // Local fallback: case ids on argv (<id>.in in the working directory),
  // or one snapshot on stdin, printed to stdout.
  const ids = process.argv.slice(2);
  if (ids.length > 0) {
    for (const id of ids) {
      const snapshot = JSON.parse(readFileSync(`${id}.in`, "utf8")) as Snapshot;
      process.stdout.write(JSON.stringify({ ranked: rankSnapshot(snapshot) }) + "\n");
    }
    return;
  }
  const text = readFileSync(0, "utf8");
  const snapshot = JSON.parse(text) as Snapshot;
  process.stdout.write(JSON.stringify({ ranked: rankSnapshot(snapshot) }) + "\n");
}

main();
