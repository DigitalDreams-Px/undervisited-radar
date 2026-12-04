// Undervisited Radar — rank the Roblox games most likely to pass 100,000 visits
// within 30 days. Reads one snapshot (/input/<id>.in, or stdin when /input is
// absent) and writes {"ranked": [...]} to /output/<id>.out (or stdout).
//
// Approach, in brief:
//  * Despike each game's 14 daily counts: a one-day spike that fades the next
//    day (or a huge last day) is replaced by the median of the other days, so a
//    viral afternoon cannot masquerade as growth. A mild 3x-median cap remains.
//  * Fit a Theil-Sen line to log(daily + 1) over the days with visits. The
//    median pairwise slope is robust to the noisy days the simulation adds.
//  * Project 30 days forward with the slope damped (x0.65: observed growth
//    decays in the future) and blended 70/30 with the last-7-days slope, then
//    turn projected-vs-needed visits into a probability with a logistic.
//  * Quality (favorites share, session length) scales the effective slope:
//    sticky games keep growing, forgettable ones stall.
//  * Games older than 60 days never broke out in any practice week, so they
//    are excluded. Brand-new games (<=2 days of history) get a level prior:
//    a first day around 600-1600 visits is promising, much higher smells like
//    a launch spike.
//  * The platform drift (median slope of the big established games) tells the
//    week type: in a dead week (drift <= -0.018) the bar rises to 0.83, so the
//    program usually answers with an empty list instead of guessing.
//  * Only games with probability >= 0.38 make the list, at most 10, likeliest
//    first. Short, selective lists beat long ones under the nDCG-style score.
//
// Node 22, standard library only, no network, fully deterministic.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

// ---- tuned constants (fitted on the 12 public practice snapshots) ----
const SLOPE_DAMP = 0.65; // future growth runs at ~65% of the observed log slope
const QUALITY_W = 0.30; // quality scales the effective slope by up to +/-30%
const LOGR0 = 0.5; // logistic centre on log(projected / needed)
const LOGR_SCALE = 0.7; // logistic width
const PICK_THRESHOLD = 0.38; // minimum probability to list a game
const DEAD_DRIFT = -0.018; // platform drift at/below this means a dead week
const DEAD_THRESHOLD = 0.83; // ... so only a near-certain pick is listed
const MAX_AGE = 60; // no game older than this broke out in practice
const MAX_PICKS = 10;
const ELIGIBLE_VISITS = 25000;
const BREAKOUT_VISITS = 100000;
const HORIZON_DAYS = 30;

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 === 1 ? s[(n - 1) / 2] : 0.5 * (s[n / 2 - 1] + s[n / 2]);
}

// Theil-Sen fit of log(daily + 1) against day index, over days with visits.
// Returns the slope, the intercept, and how many positive days were used.
function theilSen(daily: number[]): { slope: number; intercept: number; npos: number } | null {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < daily.length; i++) {
    if (daily[i] > 0) pts.push([i, Math.log(daily[i] + 1)]);
  }
  if (pts.length < 2) return null;
  const slopes: number[] = [];
  for (let a = 0; a < pts.length; a++) {
    for (let b = a + 1; b < pts.length; b++) {
      slopes.push((pts[b][1] - pts[a][1]) / (pts[b][0] - pts[a][0]));
    }
  }
  const slope = median(slopes);
  const intercept = median(pts.map(([x, y]) => y - slope * x));
  return { slope, intercept, npos: pts.length };
}

// Remove one-day spikes that fade. A day counts as a spike when it is more
// than 3x the median of the other positive days AND the next day falls to
// under 80% of it (the spike's tail), or it is the last day and jumps to more
// than 3x the previous day. Spiked days are replaced by that median and the
// scan repeats, so a spike plus its decaying tail all get flattened. Genuine
// growth never triggers this: its next day is higher, not lower. A final cap
// at 3x the positive median guards the fitted level against any residue.
function despike(daily: number[]): number[] {
  const d = [...daily];
  const n = d.length;
  for (let round = 0; round < 6; round++) {
    const positives = d.filter((x) => x > 0);
    if (positives.length < 3) break;
    let changed = false;
    for (let i = 0; i < n; i++) {
      const x = d[i];
      if (x <= 0) continue;
      const others = d.filter((_, j) => j !== i && d[j] > 0);
      if (others.length < 2) continue;
      const med = median(others);
      if (med <= 0 || x <= 3 * med) continue;
      const next = i + 1 < n ? d[i + 1] : null;
      if (next !== null && next > 0 && next < 0.8 * x) {
        d[i] = med;
        changed = true;
        break;
      }
      if (next === null && i > 0 && d[i - 1] > 0 && x > 3 * d[i - 1]) {
        d[i] = med;
        changed = true;
        break;
      }
      if (next !== null && next === 0 && x > 3 * med) {
        d[i] = med;
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }
  const positives = d.filter((x) => x > 0);
  const med = median(positives);
  if (med > 0) {
    for (let i = 0; i < n; i++) d[i] = Math.min(d[i], 3 * med);
  }
  return d;
}

// Staying power, in [-1, 1]: favourites share and session length, each
// centred on the practice population's middle and clamped. A game people
// favourite and linger in keeps its growth; a game they bounce off stalls.
function quality(g: Game): number {
  const favRate = g.favorites / Math.max(g.visits, 1);
  const qFav = Math.max(-1, Math.min(1, (favRate - 0.045) / 0.035));
  const qSess = Math.max(-1, Math.min(1, (g.avg_session_min - 12) / 9));
  return 0.55 * qFav + 0.45 * qSess;
}

// Projected visits over the next 30 days under a damped exponential trend.
function projected30(level: number, slopePerDay: number): number {
  if (level <= 0) return 0;
  if (slopePerDay <= 0.05) {
    let total = 0;
    for (let t = 1; t <= HORIZON_DAYS; t++) total += level * Math.exp(slopePerDay * t);
    return total;
  }
  const g = Math.exp(slopePerDay);
  return (level * g * (Math.exp(HORIZON_DAYS * slopePerDay) - 1)) / (g - 1);
}

// Probability that this game passes 100,000 visits within 30 days.
function breakoutProbability(g: Game): number {
  if (g.days_since_release > MAX_AGE) return 0;
  const daily = despike(g.daily_visits);
  const fit = theilSen(daily);
  const q = quality(g);
  const need = BREAKOUT_VISITS - g.visits;
  if (need <= 0) return 0;

  // Brand-new games: no trend to fit, so judge the launch level. A first
  // day around 600-1600 visits is the promising band in practice; much
  // higher is usually a launch spike that fades, much lower rarely catches up.
  if (fit === null || fit.npos <= 2) {
    const last = daily[daily.length - 1] ?? 0;
    let base: number;
    if (last >= 600 && last <= 1600) base = 0.2;
    else if (last >= 300 && last < 600) base = 0.06;
    else if (last > 1600) base = 0.02;
    else base = 0.03;
    return Math.max(0.005, Math.min(0.6, base * (1 + 0.45 * q)));
  }

  // Fitted level at the most recent day; fall back to the last-3 mean.
  let level = Math.exp(fit.intercept + fit.slope * (daily.length - 1)) - 1;
  if (!(level >= 5)) level = daily.slice(-3).reduce((a, b) => a + b, 0) / 3;

  // Effective slope: quality-scaled, blended 70/30 with the last-7 slope so
  // a trend that already turned is not trusted as much as a steady one.
  let slopeEff = fit.slope * (1 + QUALITY_W * q);
  const recent = theilSen(daily.slice(-7));
  if (recent !== null) {
    slopeEff = 0.7 * slopeEff + 0.3 * recent.slope * (1 + QUALITY_W * q);
  }
  const projected = projected30(level, SLOPE_DAMP * slopeEff);
  const ratio = projected / need;
  const z = (Math.log(Math.max(ratio, 1e-9)) - LOGR0) / LOGR_SCALE;
  const clipped = Math.max(-30, Math.min(30, z));
  let p = 1 / (1 + Math.exp(-clipped));
  // Fewer than 7 days of history: shrink toward the base rate, the trend
  // is real but a short window is noisy.
  if (fit.npos < 7) p = 0.5 * p + 0.5 * 0.05;
  return p;
}

// Platform drift: the median Theil-Sen slope of the established games
// (>= 25,000 visits, at least 7 days of history). In a viral week the whole
// platform drifts up, in a dead week it drifts down; this is the cleanest
// week-type signal in the snapshot and it drives the dead-week gate.
function platformDrift(games: Game[]): number {
  const slopes: number[] = [];
  for (const g of games) {
    if (g.visits < ELIGIBLE_VISITS) continue;
    const fit = theilSen(despike(g.daily_visits));
    if (fit !== null && fit.npos >= 7) slopes.push(fit.slope);
  }
  return median(slopes);
}

function rankGames(games: Game[]): string[] {
  const drift = platformDrift(games);
  // Flat 0.38 bar, except in a dead week where it rises to 0.83. A
  // drift-tiered bar (lower in viral weeks, higher in quiet weeks) was
  // tried on the practice set and changed nothing — viral lists already hit
  // the 10-pick cap and quiet picks all clear 0.42 — so it was left out.
  const threshold = drift <= DEAD_DRIFT ? DEAD_THRESHOLD : PICK_THRESHOLD;
  const scored: Array<{ id: string; p: number }> = [];
  for (const g of games) {
    if (g.visits >= ELIGIBLE_VISITS) continue;
    const p = breakoutProbability(g);
    if (p >= threshold) scored.push({ id: g.id, p });
  }
  // Likeliest first; the id breaks ties so the output is byte-identical
  // on every run.
  scored.sort((a, b) => (b.p - a.p === 0 ? (a.id < b.id ? -1 : 1) : b.p - a.p));
  return scored.slice(0, MAX_PICKS).map((s) => s.id);
}

function main(): void {
  let text: string;
  let outPath: string | null = null;

  // Grader mode: /input holds exactly one <id>.in; answer goes to
  // /output/<id>.out. Local mode: no /input, so read stdin, write stdout.
  const inputDir = "/input";
  let inFile: string | null = null;
  try {
    if (existsSync(inputDir)) {
      const names = readdirSync(inputDir).filter((n) => n.endsWith(".in"));
      if (names.length > 0) {
        names.sort();
        inFile = names[0];
      }
    }
  } catch {
    inFile = null;
  }
  if (inFile !== null) {
    text = readFileSync(join(inputDir, inFile), "utf8");
    const id = inFile.slice(0, -".in".length);
    outPath = join("/output", `${id}.out`);
  } else {
    text = readFileSync(0, "utf8");
  }

  let ranked: string[] = [];
  try {
    const snapshot = JSON.parse(text) as { games?: unknown };
    const rawGames = Array.isArray(snapshot.games) ? snapshot.games : [];
    const games: Game[] = rawGames.map((raw) => {
      const r = raw as Record<string, unknown>;
      const daily = Array.isArray(r.daily_visits)
        ? (r.daily_visits as unknown[]).map((v) => (typeof v === "number" && v > 0 ? v : 0))
        : [];
      return {
        id: String(r.id ?? ""),
        visits: typeof r.visits === "number" ? r.visits : 0,
        favorites: typeof r.favorites === "number" ? r.favorites : 0,
        avg_session_min: typeof r.avg_session_min === "number" ? r.avg_session_min : 0,
        days_since_release: typeof r.days_since_release === "number" ? r.days_since_release : 1,
        daily_visits: daily,
      };
    });
    ranked = rankGames(games.filter((g) => g.id !== ""));
  } catch {
    ranked = [];
  }

  const answer = JSON.stringify({ ranked });
  if (outPath !== null) {
    try {
      mkdirSync("/output", { recursive: true });
    } catch {
      // /output already exists in the grader; ignore.
    }
    writeFileSync(outPath, answer, "utf8");
  } else {
    process.stdout.write(answer + "\n");
  }
}

main();
