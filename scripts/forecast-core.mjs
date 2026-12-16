// The forecast model: what each player is likely to score this week, how far
// either way, which players move together, and the lineup with the best chance
// of winning. Pure — no network, no files. Data comes from forecast-data.mjs.
//
// Chosen by a walk-forward backtest over 2025 and 2026 (Ben, 2026-12-15; full
// write-up in docs/MODEL.md). Everything for week W is fitted only on games
// before W. What the backtest found:
//   - Sleeper's own projection beat every alternative on its own: season average,
//     last three games, recency-weighted form, opponent-allowed adjustments, and
//     the blend scripts/estimate.mjs used to make.
//   - Two things improved on it, modestly but at nearly every position: the
//     betting line's implied team total, and usage (targets, carries, red-zone
//     looks, pass attempts) turned into expected points. EXPECTED below is the
//     projection corrected by those two, refitted every week.
//   - Recent form and "what this defense allows" added nothing once those were
//     known, so they are left out. Kicker scoring is close to unpredictable.
//   - Spread grows with the expected score (sd = a + b·mean per position).
//   - Same-game correlations are real: QB with his own receivers (+0.30), the two
//     quarterbacks in a game (+0.23), a defense against the offense it faces
//     (−0.41 against that QB).
//   - Choosing for win probability rather than expected points changed 1 lineup
//     in 240 real games: because the players who score more also swing more,
//     "play safe" and "swing big" almost never pick a different player. The
//     win-probability lineup is used anyway because it is right by construction
//     and settles the near-ties. The raw win probability was overconfident;
//     WIN_SPREAD_FACTOR widens it to the level that matched real results.
import { bestLineup } from './value-core.mjs';

export const POS = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'];
const MIN = { QB: 10, RB: 5, WR: 5, TE: 4, K: 5, DEF: 4 };
export const WIN_SPREAD_FACTOR = 1.6;
const RIDGE = 25;

export function ridge(X, y, lam = RIDGE, free = 2) {
  const k = X[0].length;
  const A = Array.from({ length: k }, () => new Array(k + 1).fill(0));
  for (let i = 0; i < X.length; i++) for (let a = 0; a < k; a++) { A[a][k] += X[i][a] * y[i]; for (let c = 0; c < k; c++) A[a][c] += X[i][a] * X[i][c]; }
  for (let a = 0; a < k; a++) A[a][a] += a < free ? 1e-6 : lam;
  for (let i = 0; i < k; i++) {
    let p = i; for (let r = i + 1; r < k; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]];
    for (let r = 0; r < k; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let c = i; c <= k; c++) A[r][c] -= f * A[i][c]; }
  }
  return A.map((r, i) => r[k] / r[i]);
}

const USAGE = { QB: (r) => [1, r.patt, r.att, r.rz], RB: (r) => [1, r.att, r.tgt, r.rz], WR: (r) => [1, r.tgt, r.rz], TE: (r) => [1, r.tgt, r.rz] };
const FEATURES = (r) => [1, r.proj, r.proj * ((r.itt ?? 22.5) / 22.5 - 1), (r.xfp ?? r.proj) - r.proj];

const erf = (x) => { const s = Math.sign(x); x = Math.abs(x); const t = 1 / (1 + 0.3275911 * x); return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)); };
export const Phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2));

// Build the model as of (season, week): fitted only on games before it.
export function buildModel(rows, season, week) {
  const T = season * 100 + week;
  for (const r of rows) r.t = r.season * 100 + r.w;
  const before = rows.filter((r) => r.played && r.t < T && POS.includes(r.pos));
  const hist = new Map();
  for (const r of rows.filter((r) => r.played)) { const k = `${r.season}:${r.id}`; if (!hist.has(k)) hist.set(k, []); hist.get(k).push(r); }
  for (const a of hist.values()) a.sort((x, y) => x.w - y.w);

  // usage -> points, per position, fitted on everything before T
  const usageCoef = {};
  for (const pos of Object.keys(USAGE)) {
    const tr = before.filter((r) => r.pos === pos && r.snap != null && r.snap > 0.2);
    usageCoef[pos] = tr.length > 100 ? ridge(tr.map(USAGE[pos]), tr.map((r) => r.act), 1e-3, 99) : null;
  }
  // a player's expected points from usage: recency-weighted over his games in his usual role this season
  const xfpOf = (r) => {
    const c = usageCoef[r.pos]; if (!c) return null;
    const h = (hist.get(`${r.season}:${r.id}`) ?? []).filter((g) => g.w < r.w);
    const shares = h.map((g) => g.snap).filter((x) => x != null).sort((a, b) => a - b);
    const usual = shares.length ? shares[Math.floor(shares.length / 2)] : null;
    const floor = r.pos === 'QB' ? 0.5 : usual != null ? usual * 0.5 : 0;
    const role = h.filter((g) => g.snap == null || g.snap >= floor);
    if (!role.length) return null;
    const last = role[role.length - 1].w; let ws = 0, xs = 0;
    for (const g of role) { const wt = 0.85 ** (last - g.w); ws += wt; xs += wt * USAGE[r.pos](g).reduce((a, x, i) => a + x * c[i], 0); }
    return xs / ws;
  };
  const games = (r) => (hist.get(`${r.season}:${r.id}`) ?? []).filter((g) => g.w < r.w).length;
  for (const r of rows) if (r.xfp === undefined) r.xfp = xfpOf(r);

  const coef = {};
  for (const pos of POS) {
    const tr = before.filter((r) => r.pos === pos && r.proj >= MIN[pos] * 0.6 && games(r) >= 2);
    coef[pos] = tr.length >= 80 ? ridge(tr.map(FEATURES), tr.map((r) => r.act)) : null;
  }
  const expected = (r) => {
    if (!(r.proj > 0)) return 0;
    const c = coef[r.pos]; if (!c) return r.proj;
    return Math.max(0, FEATURES(r).reduce((a, x, i) => a + x * c[i], 0));
  };

  // spread: sd = a + b * expected, per position, from misses before T
  const spread = {};
  for (const pos of POS) {
    const tr = before.filter((r) => r.pos === pos && r.proj >= MIN[pos] * 0.6);
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const r of tr) { const x = expected(r), y = Math.abs(r.act - x) * Math.sqrt(Math.PI / 2); n++; sx += x; sy += y; sxx += x * x; sxy += x * y; }
    const b = n > 50 ? (n * sxy - sx * sy) / (n * sxx - sx * sx) : 0;
    spread[pos] = { a: n ? (sy - b * sx) / n : 6, b };
  }
  const sdOf = (pos, mu) => Math.max(1, spread[pos].a + spread[pos].b * mu);

  // same-game correlation of misses, by pairing (same/opposing team, positions)
  const byGame = {};
  for (const r of before) if (r.gid && r.proj >= MIN[r.pos] * 0.6) (byGame[`${r.season}:${r.gid}`] ??= []).push({ r, res: r.act - expected(r) });
  const acc = {};
  for (const L of Object.values(byGame)) for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
    const a = L[i], b = L[j]; const [p1, p2] = [a.r.pos, b.r.pos].sort();
    (acc[`${a.r.team === b.r.team ? 'same' : 'opp'}:${p1}-${p2}`] ??= []).push([a.res, b.res]);
  }
  const corr = {};
  for (const [k, v] of Object.entries(acc)) {
    if (v.length < 60) continue;
    const n = v.length, mx = v.reduce((s, x) => s + x[0], 0) / n, my = v.reduce((s, x) => s + x[1], 0) / n;
    let sxy = 0, sxx = 0, syy = 0; for (const [x, y] of v) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
    const r = sxy / Math.sqrt(sxx * syy), t = r * Math.sqrt((n - 2) / (1 - r * r));
    if (Math.abs(t) >= 2) corr[k] = r; // only pairings that are clearly real
  }
  const rho = (a, b) => { if (!a.gid || a.gid !== b.gid) return 0; const [p1, p2] = [a.position, b.position].sort(); return corr[`${a.team === b.team ? 'same' : 'opp'}:${p1}-${p2}`] ?? 0; };

  return { season, week, expected, sdOf, rho, coef, spread, corr };
}

// A player as the lineup code sees him.
export function forecastPlayer(model, row, extra = {}) {
  const mu = row ? model.expected(row) : 0;
  return { ...extra, id: row?.id ?? extra.id, name: row?.name ?? extra.name, position: row?.pos ?? extra.position, team: row?.team, opp: row?.opp, gid: row?.gid, itt: row?.itt ?? null, proj: row?.proj ?? 0, mu, sd: mu > 0 ? model.sdOf(row.pos, mu) : 0.01 };
}

export function lineupStats(model, L) {
  let mu = 0, v = 0;
  for (let i = 0; i < L.length; i++) { mu += L[i].mu; v += L[i].sd ** 2; for (let j = i + 1; j < L.length; j++) v += 2 * model.rho(L[i], L[j]) * L[i].sd * L[j].sd; }
  return { mu, v };
}
const cross = (model, A, B) => A.reduce((c, a) => c + B.reduce((d, b) => d + model.rho(a, b) * a.sd * b.sd, 0), 0);

export function winProbability(model, mine, theirs) {
  const a = lineupStats(model, mine), b = lineupStats(model, theirs);
  const sd = Math.sqrt(Math.max(1, a.v + b.v - 2 * cross(model, mine, theirs))) * WIN_SPREAD_FACTOR;
  return { p: Phi((a.mu - b.mu) / sd), mine: a.mu, theirs: b.mu, sd };
}

// The lineup with the best chance to beat `theirs` (their own best-expected lineup when
// unknown). Candidates lean safer or bolder by a fraction of each player's spread; the
// one with the highest win probability is chosen. Ties go to the most expected points.
const LEANS = [-1, -0.6, -0.3, 0, 0.3, 0.6, 1, 1.5];
export function bestLineupToWin(model, slots, players, theirPlayers) {
  const pick = (ps, lean) => bestLineup(slots, ps, (p) => p.mu + lean * p.sd);
  const opp = theirPlayers?.length ? pick(theirPlayers, 0).lineup.map((l) => l.player).filter(Boolean) : null;
  let best = null;
  for (const lean of LEANS) {
    const lu = pick(players, lean);
    const L = lu.lineup.map((l) => l.player).filter(Boolean);
    const st = lineupStats(model, L);
    const wp = opp ? winProbability(model, L, opp) : null;
    const c = { lean, lineup: lu.lineup, mu: st.mu, sd: Math.sqrt(st.v), p: wp?.p ?? null };
    if (!best || (c.p ?? 0) > (best.p ?? 0) + 1e-6 || (Math.abs((c.p ?? 0) - (best.p ?? 0)) <= 1e-6 && c.mu > best.mu)) best = c;
  }
  return { ...best, opponent: opp };
}

// ---------------------------------------------------------------------------
// Whole-season view: what a roster's chances are, week by week, and the one
// number every roster move is judged on.
//
// plan: [{ week, kind: 'regular' | 'playoff', opponents: [[players]...], medianMu? }]
//   opponents — every roster I could face that week, each equally likely (one in a
//   known matchup; the teams still alive in a playoff round whose pairing isn't set)
//   medianMu  — the league median's expected score, for a regular week with a median game
// myPlayersFor(week) -> my players as forecast for that week
//
// Returns per-week win chances and:
//   titleOdds    — the chance of winning every remaining playoff game (single elimination)
//   expectedWins — head-to-head plus median wins expected over the remaining regular weeks
//   objective    — what a move is judged on: expected wins while regular weeks remain,
//                  title odds once only playoff weeks are left
export function seasonOutlook(model, slots, plan, myPlayersFor) {
  const weeks = [];
  let title = 1, wins = 0, anyPlayoff = false, anyRegular = false;
  for (const wk of plan) {
    const mine = myPlayersFor(wk.week);
    const opps = (wk.opponents ?? []).filter((o) => o?.length);
    let p = null, pMedian = null, mu = null;
    if (opps.length === 1) {
      const b = bestLineupToWin(model, slots, mine, opps[0]);
      p = b.p; mu = b.mu;
      var L = b.lineup.map((l) => l.player).filter(Boolean);
    } else {
      const lu = bestLineup(slots, mine, (x) => x.mu);
      L = lu.lineup.map((l) => l.player).filter(Boolean);
      mu = lineupStats(model, L).mu;
      if (opps.length) {
        let s = 0;
        for (const o of opps) { const ol = bestLineup(slots, o, (x) => x.mu).lineup.map((l) => l.player).filter(Boolean); s += winProbability(model, L, ol).p; }
        p = s / opps.length;
      }
    }
    if (wk.medianMu != null) { const st = lineupStats(model, L); pMedian = Phi((st.mu - wk.medianMu) / (Math.sqrt(st.v + 64) * WIN_SPREAD_FACTOR)); }
    if (wk.kind === 'playoff') { anyPlayoff = true; if (p != null) title *= p; }
    else { anyRegular = true; wins += (p ?? 0) + (pMedian ?? 0); }
    weeks.push({ week: wk.week, kind: wk.kind, p, pMedian, mu, opponents: opps.length });
  }
  const titleOdds = anyPlayoff ? title : null;
  return { weeks, titleOdds, expectedWins: anyRegular ? wins : null, objective: anyRegular ? wins : titleOdds ?? 0 };
}
