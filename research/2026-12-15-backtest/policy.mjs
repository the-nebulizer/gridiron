// Lineup-level backtest on real head-to-head games, 2025 + 2026, weeks 5-14.
import fs from 'node:fs';
import { rows, predict } from './engine.mjs';
import { bestLineup } from '../../scripts/value-core.mjs';
const S = (process.env.BT_DIR ?? 'data/backtest');
const VP = JSON.parse(fs.readFileSync(`${S}/m2/varparams.json`));
const Phi = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
function erf(x) { const s = Math.sign(x); x = Math.abs(x); const t = 1 / (1 + 0.3275911 * x); return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)); }
const rowAt = new Map(rows.map(r => [`${r.season}:${r.w}:${r.id}`, r]));
const slotsOf = { 2025: JSON.parse(fs.readFileSync(`${S}/bt25/league.json`)).roster_positions, 2026: JSON.parse(fs.readFileSync('../../data/league/snapshot.json', 'utf8')).league.roster_positions };
const sdOf = (pos, mu) => { const m = VP.sd[pos]; return Math.max(1, m.a + m.b * mu); };
const rho = (a, b) => { if (!a.gid || a.gid !== b.gid) return 0; const [p1, p2] = [a.position, b.position].sort(); return VP.corr[`${a.team === b.team ? 'same' : 'opp'}:${p1}-${p2}`]?.r ?? 0; };
function lineupStats(L) { let mu = 0, v = 0; for (let i = 0; i < L.length; i++) { mu += L[i].mu; v += L[i].sd ** 2; for (let j = i + 1; j < L.length; j++) v += 2 * rho(L[i], L[j]) * L[i].sd * L[j].sd; } return { mu, v }; }
const cross = (A, B) => { let c = 0; for (const a of A) for (const b of B) c += rho(a, b) * a.sd * b.sd; return c; };
function players(season, w, m, model) {
  return m.players.filter(id => !(m.reserve ?? []).includes(id)).map(id => {
    const r = rowAt.get(`${season}:${w}:${id}`); if (!r || !VP.sd[r.pos]) return null;
    const mu = Math.max(0, predict(model, r));
    return { id, position: r.pos, team: r.team, gid: r.gid, mu, sd: mu > 0 ? sdOf(r.pos, mu) : 0.01, act: m.players_points[id] ?? 0 };
  }).filter(Boolean);
}
const LAMS = [-1, -0.6, -0.3, 0, 0.3, 0.6, 1, 1.5];
function pick(ps, slots, lam) { const lu = bestLineup(slots, ps, p => p.mu + lam * p.sd); return lu.lineup.map(l => l.player).filter(Boolean); }
const POINT_MODELS = ['raw_proj', 'raw_est', 'vegas_xfp', 'full'];
const per = {}; const res = {}; const add = (k, f) => { res[k] ??= { n: 0, win: 0, pts: 0, med: 0, medN: 0, pw: 0 }; f(res[k]); };
const buckets = {};
for (const [season, dir] of [[2025, `${S}/bt25`], [2026, `${S}/bt/data`]]) {
  const slots = slotsOf[season].filter(s => !['BN', 'IR', 'TAXI'].includes(s));
  for (let w = 5; w <= 14; w++) {
    const ms = JSON.parse(fs.readFileSync(`${dir}/m${w}.json`));
    const actualAll = ms.map(m => m.points);
    for (const m of ms) {
      const opp = ms.find(x => x.matchup_id === m.matchup_id && x.roster_id !== m.roster_id); if (!opp) continue;
      const others = actualAll.filter((_, i) => ms[i].roster_id !== m.roster_id);
      const beatsMedian = (score) => others.filter(x => x > score).length <= 5; // top 6 of 12
      // point models at lineup level (lambda 0)
      for (const model of POINT_MODELS) {
        const L = pick(players(season, w, m, model), slots, 0); const s = L.reduce((a, p) => a + p.act, 0);
        (per[`points:${model}`] ??= []).push(s); add(`points:${model}`, x => { x.n++; x.pts += s; x.win += s > opp.points; if (season === 2026) { x.medN++; x.med += beatsMedian(s); } });
      }
      // risk policies on the chosen point model
      const model = 'vegas_xfp';
      const mine = players(season, w, m, model), theirs = pick(players(season, w, opp, model), slots, 0);
      const T = lineupStats(theirs);
      const others11 = ms.filter(x => x.roster_id !== m.roster_id).map(x => lineupStats(pick(players(season, w, x, model), slots, 0)).mu).sort((a, b) => a - b);
      const medLine = (others11[5] + others11[6]) / 2 - (others11[6] - others11[5]) * 0; 
      const cands = LAMS.map(lam => { const L = pick(mine, slots, lam); const st = lineupStats(L); const c = cross(L, theirs); const sdD = Math.sqrt(st.v + T.v - 2 * c);
        return { lam, L, mu: st.mu, sd: Math.sqrt(st.v), pWin: Phi((st.mu - T.mu) / sdD), pMed: Phi((st.mu - medLine) / Math.sqrt(st.v + 64)) }; });
      const base = cands.find(c => c.lam === 0);
      const policies = {
        MEAN: base,
        WINPROB: cands.reduce((a, b) => (b.pWin > a.pWin + 1e-9 ? b : a), base),
        WINPROB_MED: cands.reduce((a, b) => (b.pWin + (season === 2026 ? b.pMed : 0) > a.pWin + (season === 2026 ? a.pMed : 0) + 1e-9 ? b : a), base),
        SAFE: cands.find(c => c.lam === -0.6), BOOM: cands.find(c => c.lam === 0.6),
      };
      const fav = base.pWin >= 0.5 ? 'favored' : 'underdog';
      for (const [name, c] of Object.entries(policies)) {
        const s = c.L.reduce((a, p) => a + p.act, 0);
        (per[`policy:${name}`] ??= []).push(s); (per[`lam:${name}`] ??= []).push(c.lam);
        for (const k of [`policy:${name}`, `policy:${name}:${fav}`]) add(k, x => { x.n++; x.pts += s; x.win += s > opp.points; x.pw += c.pWin; if (season === 2026) { x.medN++; x.med += beatsMedian(s); } });
      }
      (per.cal ??= []).push([(base.mu - T.mu), Math.sqrt(base.sd ** 2 + T.v), base.L.reduce((a, p) => a + p.act, 0) > opp.points ? 1 : 0]);
      const bk = Math.min(9, Math.floor(base.pWin * 10)); (buckets[bk] ??= [0, 0]); buckets[bk][0]++; buckets[bk][1] += base.L.reduce((a, p) => a + p.act, 0) > opp.points;
    }
  }
}
console.log('key                              games  wins  win%   pts/gm  pred-win%  median-wins(2026)');
for (const [k, x] of Object.entries(res)) console.log(`${k.padEnd(32)} ${String(x.n).padStart(5)} ${String(x.win).padStart(5)} ${(100 * x.win / x.n).toFixed(1).padStart(5)}  ${(x.pts / x.n).toFixed(2).padStart(6)}   ${x.pw ? (100 * x.pw / x.n).toFixed(1).padStart(5) : '   - '}   ${x.medN ? `${x.med}/${x.medN}` : ''}`);
console.log('\nCalibration of the win probability (MEAN lineup): bucket -> games, actual win%');
for (const [b, [n, wn]] of Object.entries(buckets).sort()) console.log(`  ${b * 10}-${b * 10 + 10}%: ${n} games, won ${(100 * wn / n).toFixed(0)}%`);

const paired = (a, b) => { const d = per[a].map((x, i) => x - per[b][i]); const m = d.reduce((x, y) => x + y, 0) / d.length; const sd = Math.sqrt(d.reduce((x, y) => x + (y - m) ** 2, 0) / (d.length - 1)); return `${a} minus ${b}: ${m.toFixed(2)} pts/game (se ${(sd / Math.sqrt(d.length)).toFixed(2)}), lineups differ in ${d.filter(x => Math.abs(x) > 1e-9).length}/${d.length} games`; };
console.log('\n' + ['points:vegas_xfp', 'points:full', 'points:raw_est'].map(k => paired(k, 'points:raw_proj')).join('\n'));
console.log(['policy:WINPROB', 'policy:SAFE', 'policy:BOOM', 'policy:WINPROB_MED'].map(k => paired(k, 'policy:MEAN')).join('\n'));
const lamCount = {}; for (const l of per['lam:WINPROB']) lamCount[l] = (lamCount[l] ?? 0) + 1; console.log('WINPROB chose lambda:', JSON.stringify(lamCount));

for (const k of [1, 1.25, 1.5, 1.75, 2, 2.5]) { let brier = 0, ll = 0; for (const [d, sd, y] of per.cal) { const p = Math.min(0.99, Math.max(0.01, Phi(d / (sd * k)))); brier += (p - y) ** 2; ll += y ? Math.log(p) : Math.log(1 - p); } console.log(`spread x${k}: Brier ${(brier / per.cal.length).toFixed(4)}  log-loss ${(-ll / per.cal.length).toFixed(4)}`); }
