// Feature engine + point models, walk-forward in time across 2025 and 2026.
import fs from 'node:fs';
const S = (process.env.BT_DIR ?? 'data/backtest');
export const POS = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'];
export const MIN = { QB: 10, RB: 5, WR: 5, TE: 4, K: 5, DEF: 4 };
export const rows = [...JSON.parse(fs.readFileSync(`${S}/m2/rows_2025.json`)), ...JSON.parse(fs.readFileSync(`${S}/m2/rows_2026.json`))];
const t = (r) => r.season * 100 + r.w; // time index
rows.forEach(r => (r.t = t(r)));
const played = rows.filter(r => r.played);
// player history (played games), by season (form resets each season; team changes ignored like the live tool)
const hist = new Map();
for (const r of played) { const k = `${r.season}:${r.id}`; if (!hist.has(k)) hist.set(k, []); hist.get(k).push(r); }
for (const a of hist.values()) a.sort((x, y) => x.w - y.w);
// defense allowed per position per week
const allowed = {}; for (const r of played) { const k = `${r.season}:${r.opp}:${r.pos}`; (allowed[k] ??= {})[r.w] = (allowed[k][r.w] ?? 0) + r.act; }
const dvpCache = new Map();
function dvp(season, def, pos, W) { const key = `${season}:${def}:${pos}:${W}`; if (dvpCache.has(key)) return dvpCache.get(key); const m = allowed[`${season}:${def}:${pos}`]; let v = null; if (m) { const x = Object.entries(m).filter(([w]) => +w < W).map(([, y]) => y); if (x.length >= 2) v = x.reduce((a, b) => a + b, 0) / x.length; } dvpCache.set(key, v); return v; }
const laCache = new Map();
function leagueAvg(season, pos, W) { const k = `${season}:${pos}:${W}`; if (!laCache.has(k)) { const defs = [...new Set(played.filter(r => r.season === season).map(r => r.opp))]; const v = defs.map(d => dvp(season, d, pos, W)).filter(x => x != null); laCache.set(k, v.length ? v.reduce((a, b) => a + b, 0) / v.length : null); } return laCache.get(k); }

// OLS with ridge on all but the first `free` columns
export function ridge(X, y, lam = 5, free = 2) { const k = X[0].length; const A = Array.from({ length: k }, () => new Array(k).fill(0)), b = new Array(k).fill(0);
  for (let i = 0; i < X.length; i++) for (let a = 0; a < k; a++) { b[a] += X[i][a] * y[i]; for (let c = 0; c < k; c++) A[a][c] += X[i][a] * X[i][c]; }
  for (let a = 0; a < k; a++) A[a][a] += a < free ? 1e-6 : lam;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < k; i++) { let p = i; for (let r = i + 1; r < k; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r; [M[i], M[p]] = [M[p], M[i]]; for (let r = 0; r < k; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let c = i; c <= k; c++) M[r][c] -= f * M[i][c]; } }
  return M.map((r, i) => r[k] / r[i]); }

// usage -> points ("expected points from opportunity"), fit per position on everything before time T
const xfpCoef = new Map();
const OPP = { QB: r => [1, r.patt, r.att, r.rz], RB: r => [1, r.att, r.tgt, r.rz], WR: r => [1, r.tgt, r.rz], TE: r => [1, r.tgt, r.rz] };
function xfpFor(pos, T) { const k = `${pos}:${T}`; if (!xfpCoef.has(k)) { const tr = played.filter(r => r.pos === pos && r.t < T && r.snap != null && r.snap > 0.2); xfpCoef.set(k, tr.length > 100 ? ridge(tr.map(OPP[pos]), tr.map(r => r.act), 1e-3, 99) : null); } return xfpCoef.get(k); }

// features for every row, using only earlier data
for (const r of rows) {
  const h = (hist.get(`${r.season}:${r.id}`) ?? []).filter(g => g.w < r.w);
  const shares = h.map(g => g.snap).filter(x => x != null).sort((a, b) => a - b); const usual = shares.length ? shares[Math.floor(shares.length / 2)] : null;
  const floor = r.pos === 'QB' ? 0.5 : usual != null ? usual * 0.5 : 0;
  const role = h.filter(g => g.snap == null || g.snap >= floor || r.pos === 'K' || r.pos === 'DEF');
  r.n = role.length;
  const proj = r.proj ?? 0;
  if (role.length) {
    let ws = 0, fsum = 0, as = 0, aw = 0, xs = 0; const last = role[role.length - 1].w; const c = OPP[r.pos] ? xfpFor(r.pos, r.t) : null;
    for (const g of role) { const wt = 0.85 ** (last - g.w); ws += wt; fsum += wt * g.act; const al = dvp(r.season, g.opp, r.pos, r.w); if (al) { as += wt * al; aw += wt; } if (c) xs += wt * OPP[r.pos](g).reduce((a, x, i) => a + x * c[i], 0); }
    r.ewma = fsum / ws; r.l3 = role.slice(-3).reduce((a, g) => a + g.act, 0) / Math.min(3, role.length);
    r.xfp = c ? xs / ws : null;
    const oppA = dvp(r.season, r.opp, r.pos, r.w), la = leagueAvg(r.season, r.pos, r.w);
    r.matchRatio = oppA && la ? oppA / la : 1;
    r.faced = aw ? as / aw : null;
    r.formOpp = oppA && r.faced ? r.ewma * (1 + 0.6 * (oppA / r.faced - 1)) : r.ewma;
  } else { r.matchRatio = 1; }
  r.projOpp = proj * (1 + 0.6 * (r.matchRatio - 1));
  const wf = r.n ? Math.min(0.5, r.n / (r.n + 4)) : 0; r.est = proj <= 0 ? 0 : (1 - wf) * proj + wf * (r.formOpp ?? proj);
}

// feature vectors (deltas vs projection so the projection stays the anchor)
const F = {
  proj: r => [1, r.proj],
  vegas: r => [1, r.proj, r.proj * ((r.itt ?? 22.5) / 22.5 - 1)],
  xfp: r => [1, r.proj, (r.xfp ?? r.proj) - r.proj],
  form: r => [1, r.proj, (r.ewma ?? r.proj) - r.proj],
  match: r => [1, r.proj, r.projOpp - r.proj],
  vegas_xfp: r => [1, r.proj, r.proj * ((r.itt ?? 22.5) / 22.5 - 1), (r.xfp ?? r.proj) - r.proj],
  full: r => [1, r.proj, r.proj * ((r.itt ?? 22.5) / 22.5 - 1), (r.xfp ?? r.proj) - r.proj, (r.ewma ?? r.proj) - r.proj, r.projOpp - r.proj, r.home ?? 0, r.indoor ?? 0, (r.rest ?? 7) <= 5 ? 1 : 0, r.proj * (r.spread ?? 0) / 10],
};
export const FEATURES = Object.keys(F);
const coefCache = new Map();
export function coefs(name, pos, T, lam = 25) {
  const k = `${name}:${pos}:${T}:${lam}`; if (coefCache.has(k)) return coefCache.get(k);
  const tr = played.filter(r => r.pos === pos && r.t < T && r.proj >= MIN[pos] * 0.6 && r.n >= 2);
  const c = tr.length >= 80 ? ridge(tr.map(F[name]), tr.map(r => r.act), lam) : null; coefCache.set(k, c); return c;
}
export function predict(name, r, lam = 25) {
  if (name === 'raw_proj') return r.proj ?? 0;
  if (name === 'raw_projOpp') return r.proj > 0 ? r.projOpp : 0;
  if (name === 'raw_est') return r.est;
  if (name === 'raw_ewma') return r.proj > 0 ? (r.ewma ?? r.proj) : 0;
  if (name === 'raw_xfp') return r.proj > 0 ? (r.xfp ?? r.proj) : 0;
  if (!(r.proj > 0)) return 0;
  if (name.startsWith('ens:')) { const parts = name.slice(4).split('+'); return parts.reduce((a, p) => a + predict(p, r, lam), 0) / parts.length; }
  const c = coefs(name, r.pos, r.t, lam); if (!c) return r.proj;
  return F[name](r).reduce((a, x, i) => a + x * c[i], 0);
}
